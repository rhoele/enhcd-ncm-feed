#!/usr/bin/env node
/**
 * cloud-scan.js
 *
 * 云端（GitHub Actions）逐艺人扫描，产出与本地 export-mobile-snapshot.js 完全同构的
 * data/mobile/ 静态快照，供移动端只读浏览。
 *
 * 模式支持：
 *   - 默认模式：全量新作扫描 + 合辑分片 + 厂牌补齐
 *   - --no-compilations：新作主扫描 + 厂牌补齐（保留已有合辑条目与分片游标，供每日 00:00 主任务 ≤10min 完成）
 *   - --compilations-only：合辑分片独立扫描（保留已有新作与合辑条目，延迟按需校验所属专辑，供独立工作流运行）
 *
 * 优化特性：
 *   - 复用已有 7 天快照中的厂牌缓存（knownLabels），避免每轮重复请求 ~800+ 次 /album
 *   - 异步非阻塞增量发布（execFile 替代 execFileSync），不冻结扫描事件循环
 *   - 失败艺人有界低速补扫（--slow-retry-rounds），降低瞬时限流/超时导致的漏扫
 *   - 全流程耗时与延迟分位数（avg / P50 / P95）统计，支持记录计划/启动/扫描/发布时间戳
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

const { NcmReadClient } = require('./lib/ncm-read-client');
const {
  createCollector,
  writeSnapshot,
  writeProgress,
  readArtistIds,
  loadExistingInto,
  readAlbumDates,
  writeAlbumDates,
  beijingDayKey,
  ARTISTS_FILE
} = require('./lib/mobile-snapshot');

const args = process.argv.slice(2);
function pickArg(name, fallback) {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  const v = args[i + 1];
  return (v === undefined || v === '' || v.startsWith('--')) ? fallback : v;
}

const API = (pickArg('--api', process.env.NAF_CLOUD_API || 'http://127.0.0.1:3100')).replace(/\/$/, '');
const DST_DIR = path.resolve(pickArg('--out', process.env.NAF_GHPAGES_DIR || '.'));
const DST_MOBILE_DIR = path.join(DST_DIR, 'data', 'mobile');
const DAYS = Math.max(1, Math.min(60, parseInt(pickArg('--days', '7'), 10) || 7));
const CONCURRENCY = Math.max(1, Math.min(32, parseInt(pickArg('--concurrency', '16'), 10) || 16));
const ALBUM_LIMIT = Math.max(1, Math.min(200, parseInt(pickArg('--limit', '100'), 10) || 100));
const MAX_ARTISTS = Math.max(0, parseInt(pickArg('--max-artists', '0'), 10) || 0);
const TIMEOUT_MS = Math.max(3000, parseInt(pickArg('--timeout', '15000'), 10) || 15000);
const COOKIE = pickArg('--cookie', process.env.NAF_NCM_COOKIE || '');
const apiClient = new NcmReadClient({ base: API, cookie: COOKIE, timeout: TIMEOUT_MS });

const COMPILATIONS_ONLY = args.includes('--compilations-only');
const COMPILATIONS = COMPILATIONS_ONLY || !args.includes('--no-compilations');
const RUN_NEW_RELEASES = !COMPILATIONS_ONLY;
const COMPILATION_SHARDS = Math.max(1, Math.min(60, parseInt(pickArg('--compilation-shards', '8'), 10) || 8));
const SONGS_LIMIT = Math.max(1, Math.min(200, parseInt(pickArg('--songs-limit', '30'), 10) || 30));
const COMPILATION_BUDGET_MS = Math.max(60, parseInt(pickArg('--compilation-budget-sec', '1800'), 10) || 1800) * 1000;
const SLOW_RETRY_ROUNDS = Math.max(0, Math.min(3, parseInt(pickArg('--slow-retry-rounds', '1'), 10)));
const SHARD_TOTAL = Math.max(1, Math.min(32, parseInt(pickArg('--shard-total', '1'), 10) || 1));
const SHARD_INDEX = Math.max(0, Math.min(SHARD_TOTAL - 1, parseInt(pickArg('--shard-index', '0'), 10) || 0));
const EMIT_SHARD_PATH = pickArg('--emit-shard', '') ? path.resolve(pickArg('--emit-shard', '')) : '';
const MERGE_SHARDS_DIR = pickArg('--merge-shards', '') ? path.resolve(pickArg('--merge-shards', '')) : '';

const PARTIAL = MAX_ARTISTS > 0;
const MERGE = PARTIAL || COMPILATIONS_ONLY || args.includes('--merge');
const PRUNE = !PARTIAL && !COMPILATIONS_ONLY && !args.includes('--keep-old');
const ENRICH = !args.includes('--no-enrich') && !EMIT_SHARD_PATH;
const ARTISTS_FILE_PATH = path.resolve(pickArg('--artists', path.join(DST_MOBILE_DIR, ARTISTS_FILE)));
const PUSH_EVERY_MS = Math.max(0, Math.round((parseFloat(pickArg('--push-every', '0')) || 0) * 1000));
const FLUSH_EVERY_MS = 30000;

const SCHEDULED_AT = String(pickArg('--scheduled-at', process.env.NAF_SCHEDULED_AT || '')).trim();
const WORKFLOW_STARTED_AT = String(pickArg('--workflow-started-at', process.env.NAF_WORKFLOW_STARTED_AT || '')).trim();
const SCAN_STARTED_AT = new Date().toISOString();

function readPrevIndex() {
  try { return JSON.parse(fs.readFileSync(path.join(DST_MOBILE_DIR, 'index.json'), 'utf8')); } catch { return null; }
}

/** 从现有 7 天快照提取已补齐过的厂牌信息（albumId -> label），避免每轮重复查 /album */
function loadKnownLabels(dstMobileDir, wantedDays) {
  const labels = new Map();
  if (!fs.existsSync(dstMobileDir)) return labels;
  for (const day of wantedDays) {
    const file = path.join(dstMobileDir, day + '.json');
    if (!fs.existsSync(file)) continue;
    let payload = null;
    try { payload = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    const items = Array.isArray(payload) ? payload : (payload && payload.items);
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const id = Number(item && item.id) || 0;
      const lbl = String((item && (item.label || item.company)) || '').trim();
      if (id > 0 && lbl && lbl !== '未知厂牌') {
        labels.set(id, lbl);
      }
    }
  }
  return labels;
}

// ===== 异步非阻塞增量发布 =====
let pushInFlightPromise = null;
let pushCommitReady = false;
let lastPushAt = 0;
let totalPublishMs = 0;

async function gitAsync(...a) {
  const { stdout } = await execFileAsync('git', ['-C', DST_DIR, ...a], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  return stdout;
}

async function cleanupGitRebaseState() {
  try { await gitAsync('rebase', '--abort'); } catch {}
  let gitDir = '';
  try {
    const rawGitDir = (await gitAsync('rev-parse', '--git-dir') || '').trim();
    gitDir = rawGitDir ? (path.isAbsolute(rawGitDir) ? rawGitDir : path.join(DST_DIR, rawGitDir)) : '';
  } catch {}
  if (!gitDir) return;
  for (const name of ['rebase-merge', 'rebase-apply']) {
    try { fs.rmSync(path.join(gitDir, name), { recursive: true, force: true }); } catch {}
  }
}

async function syncBranchForRetry(branch) {
  await cleanupGitRebaseState();
  try { await gitAsync('fetch', 'origin', branch); } catch {}
  try {
    await gitAsync('rebase', 'origin/' + branch);
    return true;
  } catch {
    await cleanupGitRebaseState();
    return false;
  }
}

function publishProgress(message, force) {
  if (!PUSH_EVERY_MS) return Promise.resolve();
  if (pushInFlightPromise) {
    if (!force) return pushInFlightPromise;
    return pushInFlightPromise.then(() => publishProgress(message, true));
  }
  if (!force && lastPushAt && Date.now() - lastPushAt < PUSH_EVERY_MS) return Promise.resolve();
  lastPushAt = Date.now();

  const startedAt = Date.now();
  const run = (async () => {
    try {
      await cleanupGitRebaseState();
      let branch = 'gh-pages';
      try { branch = ((await gitAsync('rev-parse', '--abbrev-ref', 'HEAD')) || '').trim() || branch; } catch {}
      await gitAsync('add', '--', 'data/mobile');
      let staged = true;
      try { await gitAsync('diff', '--cached', '--quiet'); staged = false; } catch { staged = true; }
      if (staged) {
        if (pushCommitReady) await gitAsync('commit', '--amend', '--no-verify', '-m', message);
        else await gitAsync('commit', '--no-verify', '-m', message);
        pushCommitReady = true;
      }
      if (!staged && !pushCommitReady) return;
      let pushed = false;
      for (let attempt = 1; attempt <= 3 && !pushed; attempt++) {
        try {
          await gitAsync('push', '--force-with-lease', 'origin', 'HEAD:' + branch);
          pushed = true;
        } catch (e) {
          if (attempt === 3) throw e;
          await syncBranchForRetry(branch);
        }
      }
      console.log('  [增量发布] ' + message);
    } catch (e) {
      console.warn('[WARN] 增量发布失败（不影响扫描）：' + String(e.message || e).split('\n')[0]);
    } finally {
      totalPublishMs += (Date.now() - startedAt);
      pushInFlightPromise = null;
    }
  })();
  pushInFlightPromise = run;
  return run;
}

function phasePercent(phase, doneCount, totalCount) {
  const ratio = totalCount > 0 ? Math.max(0, Math.min(1, doneCount / totalCount)) : 0;
  if (COMPILATIONS_ONLY) {
    if (phase === 'compilation') return Math.round(ratio * 95);
    if (phase === 'enrich') return 97;
    return 100;
  }
  if (!COMPILATIONS) {
    if (phase === 'new') return Math.round(ratio * 92);
    if (phase === 'retry') return 94;
    if (phase === 'enrich') return 97;
    return 100;
  }
  if (phase === 'new') return Math.round(ratio * 70);
  if (phase === 'retry') return 70;
  if (phase === 'compilation') return 70 + Math.round(ratio * 25);
  if (phase === 'enrich') return 96;
  return 100;
}

async function fetchArtistAlbums(artistId) {
  const json = await apiClient.read('/artist/album', { id: artistId, limit: ALBUM_LIMIT });
  const list = Array.isArray(json.hotAlbums) ? json.hotAlbums
    : (Array.isArray(json.albums) ? json.albums : []);
  return list.map(item => ({
    id: Number(item && item.id) || 0,
    name: String((item && item.name) || ''),
    picUrl: String((item && item.picUrl) || ''),
    publishTime: Number(item && item.publishTime) || 0,
    artists: (Array.isArray(item && item.artists) ? item.artists : [])
      .map(a => String((a && a.name) || '').trim())
      .filter(Boolean)
  })).filter(a => a.id > 0);
}

async function fetchArtistSongs(artistId) {
  const json = await apiClient.read('/artist/songs', { id: artistId, order: 'time', limit: SONGS_LIMIT });
  return Array.isArray(json.songs) ? json.songs : [];
}

async function fetchAlbumMeta(albumId) {
  try {
    return await apiClient.album(albumId);
  } catch {
    return null;
  }
}

async function fetchAlbumCompany(albumId) {
  return (await fetchAlbumMeta(albumId))?.company || '';
}

async function enrichCompanies(collector) {
  const items = [];
  for (const bucket of collector.byDay.values()) {
    for (const item of bucket.values()) {
      if (!item.label) items.push(item);
    }
  }
  if (!items.length) return { filled: 0, total: 0 };
  let cursor = 0;
  let filled = 0;
  async function worker() {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      const company = await fetchAlbumCompany(items[i].id);
      if (company) {
        items[i].company = company;
        items[i].label = company;
        filled += 1;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  return { filled, total: items.length };
}

(async () => {
  const ids = readArtistIds(ARTISTS_FILE_PATH);
  if (!ids || !ids.length) {
    console.error('[ERROR] 未找到艺人清单：' + ARTISTS_FILE_PATH);
    console.error('        先在本地跑 node scripts/export-mobile-snapshot.js 生成 data/mobile/artists.json');
    process.exit(1);
  }
  const baseTargets = MAX_ARTISTS > 0 ? ids.slice(0, MAX_ARTISTS) : ids;
  const targets = (!MERGE_SHARDS_DIR && SHARD_TOTAL > 1)
    ? baseTargets.filter((_, idx) => idx % SHARD_TOTAL === SHARD_INDEX)
    : baseTargets;
  const prevIndex = readPrevIndex();
  const prevShard = Number.isFinite(Number(prevIndex?.compilation_shard)) ? Number(prevIndex.compilation_shard) : -1;
  const prevShardsTotal = Number(prevIndex?.compilation_shards) || COMPILATION_SHARDS;
  const compilationShard = COMPILATIONS
    ? ((prevShard + 1) % COMPILATION_SHARDS)
    : prevShard;

  const modeLabel = MERGE_SHARDS_DIR
    ? 'merge-shards'
    : (EMIT_SHARD_PATH
      ? ('shard-' + SHARD_INDEX + '/' + SHARD_TOTAL)
      : (COMPILATIONS_ONLY ? 'compilations-only' : (COMPILATIONS ? 'full' : 'new-only')));
  console.log('云端扫描开始 [' + modeLabel + ']');
  console.log('  API        : ' + API);
  console.log('  输出目录   : ' + (EMIT_SHARD_PATH || DST_MOBILE_DIR));
  console.log('  艺人清单   : ' + ARTISTS_FILE_PATH + '（共 ' + ids.length + '，本轮扫 ' + targets.length + '）');
  console.log('  并发/天数  : ' + CONCURRENCY + ' / ' + DAYS + ' 天（limit=' + ALBUM_LIMIT + '）');
  console.log('  Cookie     : ' + (COOKIE ? '已提供' : '无（匿名）'));
  if (SCHEDULED_AT) console.log('  计划触发   : ' + SCHEDULED_AT);
  if (WORKFLOW_STARTED_AT) console.log('  工作流启动 : ' + WORKFLOW_STARTED_AT);
  console.log('  扫描开始   : ' + SCAN_STARTED_AT);
  if (COMPILATIONS && !EMIT_SHARD_PATH && !MERGE_SHARDS_DIR) {
    console.log('  合辑分片   : 第 ' + (compilationShard + 1) + '/' + COMPILATION_SHARDS
      + ' 片（每艺人最多取 ' + SONGS_LIMIT + ' 首单曲，预算 ' + Math.round(COMPILATION_BUDGET_MS / 60000) + ' 分钟）');
  } else if (!EMIT_SHARD_PATH) {
    console.log('  合辑分片   : 跳过（保留现有合辑条目与游标 ' + (prevShard + 1) + '/' + prevShardsTotal + '）');
  }

  const collector = createCollector(DAYS);
  const knownLabels = EMIT_SHARD_PATH ? new Map() : loadKnownLabels(DST_MOBILE_DIR, collector.wanted);
  if (!EMIT_SHARD_PATH) {
    console.log('  厂牌缓存   : 已从现有快照载入 ' + knownLabels.size + ' 条');
  }

  // 合并已有快照：
  //   - shard emit 模式不读取已有快照，只输出本分片的新作命中
  //   - 部分扫描 / --compilations-only / --merge：合并全部已有条目（新作 + 合辑）
  //   - 全量新作扫描 / --merge-shards：必须保留已有合辑条目，避免新作主扫把合辑分片结果清掉！
  let merged = 0;
  if (!EMIT_SHARD_PATH) {
    if (MERGE) {
      merged = loadExistingInto(DST_MOBILE_DIR, collector);
      console.log('  已合并现有快照条目：' + merged + ' 条');
    } else {
      merged = loadExistingInto(DST_MOBILE_DIR, collector, item => item && item.resultTab === 'compilation');
      console.log('  已保留现有合辑条目：' + merged + ' 条（新作由本轮全量重扫）');
    }
  }

  let done = 0;
  let okCount = 0;
  let failCount = 0;
  let recoveredCount = 0;
  let albumSeen = 0;
  let labelCacheHits = 0;
  let failedIds = [];
  const t0 = Date.now();
  let phase1Ms = 0;
  let phase2Ms = 0;
  let enrichMs = 0;
  const albumIdsByArtist = new Map();

  function buildIndexExtra() {
    if (COMPILATIONS) {
      return { compilation_shard: compilationShard, compilation_shards: COMPILATION_SHARDS };
    }
    if (prevShard >= 0) {
      return { compilation_shard: prevShard, compilation_shards: prevShardsTotal };
    }
    return {};
  }

  let lastFlushAt = 0;
  function flushProgress(phase, doneCount, totalCount, message, force) {
    const now = Date.now();
    if (!force && now - lastFlushAt < FLUSH_EVERY_MS) return Promise.resolve();
    lastFlushAt = now;
    const artistCount = Math.max(targets.length, Number(prevIndex?.artist_count) || 0);
    const albumCount = Math.max(albumSeen, Number(prevIndex?.album_count) || 0);
    try {
      writeSnapshot({
        dstMobileDir: DST_MOBILE_DIR,
        collector,
        days: DAYS,
        artistCount,
        albumCount,
        prune: false,
        extra: buildIndexExtra()
      });
      writeProgress(DST_MOBILE_DIR, {
        scanning: phase !== 'done',
        phase,
        done: doneCount,
        total: totalCount,
        percent: phasePercent(phase, doneCount, totalCount),
        hits: collector.hitCount,
        ok: okCount,
        fail: failCount,
        started_at: SCAN_STARTED_AT
      });
    } catch (e) {
      console.warn('[WARN] 增量落盘失败（不影响扫描）：' + String(e.message || e).split('\n')[0]);
      return Promise.resolve();
    }
    return publishProgress(message, force);
  }

  // ===== 阶段一：逐艺人新作扫描（或 --merge-shards 汇总） =====
  if (MERGE_SHARDS_DIR) {
    const p1Start = Date.now();
    const shardFiles = [];
    function collectShardFiles(dir) {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collectShardFiles(full);
        else if (/^shard-\d+\.json$/i.test(entry.name)) shardFiles.push(full);
      }
    }
    collectShardFiles(MERGE_SHARDS_DIR);
    shardFiles.sort();
    if (!shardFiles.length) {
      console.error('[ERROR] 未找到任何分片结果文件：' + MERGE_SHARDS_DIR);
      process.exit(1);
    }
    console.log('  汇总分片   : 发现 ' + shardFiles.length + ' 个分片文件');
    let mergedShardTargets = 0;
    for (const file of shardFiles) {
      const shard = JSON.parse(fs.readFileSync(file, 'utf8'));
      mergedShardTargets += Number(shard.targetCount || 0);
      okCount += Number(shard.ok || 0);
      failCount += Number(shard.fail || 0);
      recoveredCount += Number(shard.recovered || 0);
      albumSeen += Number(shard.albumSeen || 0);
      if (Array.isArray(shard.failedIds)) failedIds.push(...shard.failedIds);
      const shardItems = Array.isArray(shard.items) ? shard.items : [];
      for (const item of shardItems) {
        const album = {
          id: item.id,
          name: item.name,
          picUrl: item.picUrl,
          publishTime: item.publishTime,
          artists: Array.isArray(item.actualArtistNames) ? item.actualArtistNames : []
        };
        const cachedLabel = knownLabels.get(Number(item.id)) || item.label || '';
        if (cachedLabel) labelCacheHits += 1;
        const aids = Array.isArray(item.artistIds) && item.artistIds.length ? item.artistIds : [item.artistId || 0];
        for (const aid of aids) {
          collector.add(album, aid, cachedLabel);
        }
      }
      console.log('    已汇总 ' + path.basename(file) + '（ok=' + (shard.ok || 0) + ', fail=' + (shard.fail || 0) + ', items=' + shardItems.length + '）');
    }
    done = mergedShardTargets || targets.length;
    phase1Ms = Date.now() - p1Start;
  } else if (RUN_NEW_RELEASES) {
    const p1Start = Date.now();
    let cursor = 0;
    async function worker() {
      for (;;) {
        const i = cursor++;
        if (i >= targets.length) return;
        const artistId = targets[i];
        try {
          const albums = await fetchArtistAlbums(artistId);
          okCount += 1;
          albumSeen += albums.length;
          if (COMPILATIONS) {
            albumIdsByArtist.set(artistId, new Set(albums.map(a => a.id)));
          }
          for (const album of albums) {
            const cachedLabel = knownLabels.get(album.id) || '';
            if (cachedLabel) labelCacheHits += 1;
            collector.add(album, artistId, cachedLabel);
          }
        } catch (e) {
          failCount += 1;
          failedIds.push(artistId);
        }
        done += 1;
        if (done % 400 === 0 || done === targets.length) {
          const secs = (Date.now() - p1Start) / 1000;
          const rate = done / (secs || 1);
          const eta = rate > 0 ? Math.round((targets.length - done) / rate) : 0;
          console.log('  进度 ' + done + '/' + targets.length
            + '（成功 ' + okCount + '，失败 ' + failCount + '，命中 ' + collector.hitCount + '）'
            + ' 用时 ' + secs.toFixed(0) + 's，速率 ' + rate.toFixed(1) + '/s，预计剩余 ' + eta + 's');
          if (!EMIT_SHARD_PATH) {
            flushProgress('new', done, targets.length,
              'chore(snapshot): 云端扫描中 ' + done + '/' + targets.length, false);
          }
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));

    // 有界低速补扫失败艺人（最多 SLOW_RETRY_ROUNDS 轮，防止瞬时限流导致漏扫）
    if (SLOW_RETRY_ROUNDS > 0 && failedIds.length > 0 && failedIds.length <= 500) {
      for (let round = 1; round <= SLOW_RETRY_ROUNDS && failedIds.length > 0; round++) {
        console.log('\n  失败艺人低速补扫 第 ' + round + '/' + SLOW_RETRY_ROUNDS + ' 轮：待重试 ' + failedIds.length + ' 位…');
        await new Promise(r => setTimeout(r, 3000 * round));
        const pending = failedIds.slice();
        failedIds = [];
        let retryCursor = 0;
        const retryConcurrency = Math.min(4, CONCURRENCY, pending.length);
        async function retryWorker() {
          for (;;) {
            const idx = retryCursor++;
            if (idx >= pending.length) return;
            const artistId = pending[idx];
            try {
              const albums = await fetchArtistAlbums(artistId);
              okCount += 1;
              failCount = Math.max(0, failCount - 1);
              recoveredCount += 1;
              albumSeen += albums.length;
              if (COMPILATIONS) {
                albumIdsByArtist.set(artistId, new Set(albums.map(a => a.id)));
              }
              for (const album of albums) {
                const cachedLabel = knownLabels.get(album.id) || '';
                if (cachedLabel) labelCacheHits += 1;
                collector.add(album, artistId, cachedLabel);
              }
            } catch {
              failedIds.push(artistId);
            }
          }
        }
        await Promise.all(Array.from({ length: retryConcurrency }, retryWorker));
        console.log('  低速补扫第 ' + round + ' 轮结束：累计恢复 ' + recoveredCount + ' 位，剩余失败 ' + failedIds.length + ' 位');
      }
    }

    phase1Ms = Date.now() - p1Start;
    console.log('\n逐艺人新作扫描完成，用时 ' + (phase1Ms / 1000).toFixed(1) + 's'
      + '（成功 ' + okCount + ' / 失败 ' + failCount + ' / 补扫恢复 ' + recoveredCount + '，抓取专辑 ' + albumSeen + ' 张）');

    if (COMPILATIONS && !EMIT_SHARD_PATH) {
      await flushProgress('new', targets.length, targets.length,
        'chore(snapshot): 云端扫描中 阶段一完成', true);
    }

    if (EMIT_SHARD_PATH) {
      const items = [];
      for (const bucket of collector.byDay.values()) {
        for (const item of bucket.values()) items.push(item);
      }
      fs.mkdirSync(path.dirname(EMIT_SHARD_PATH), { recursive: true });
      const latency = apiClient.getLatencySummary();
      const payload = {
        shardIndex: SHARD_INDEX,
        shardTotal: SHARD_TOTAL,
        targetCount: targets.length,
        ok: okCount,
        fail: failCount,
        recovered: recoveredCount,
        albumSeen,
        failedIds,
        elapsedSec: Number((phase1Ms / 1000).toFixed(1)),
        stats: apiClient.stats,
        latency,
        items
      };
      fs.writeFileSync(EMIT_SHARD_PATH, JSON.stringify(payload), 'utf8');
      console.log('  分片已写出 : ' + EMIT_SHARD_PATH + '（' + items.length + ' 条命中，耗时 ' + payload.elapsedSec + 's）');
      console.log('  API 统计   : ' + JSON.stringify({ ...apiClient.stats, ...latency }));
      if (okCount === 0) process.exit(2);
      if (failCount > okCount) process.exit(3);
      return;
    }
  }

  /**
   * 扫描单个艺人的「合辑参与」：
   *   /artist/songs(order=time) 取近期单曲 → 归并其所属专辑 → 用专辑日期缓存过滤窗口外旧专辑
   *   → 未命中或在窗口内的请求 /album（由 apiClient 全局合并去重）→ 仅当存在窗口内候选时，
   *   按需校验是否本人所属专辑（compilations-only 模式下可省去 ~95% 的 /artist/album 请求）。
   */
  async function scanArtistCompilations(artistId) {
    let owned = albumIdsByArtist.get(artistId);
    if (RUN_NEW_RELEASES && !owned) return 0;

    const songs = await fetchArtistSongs(artistId);
    if (!songs.length) return 0;

    const seen = new Set();
    const inWindowCandidates = [];

    for (const song of songs) {
      const albumId = Number(song && song.al && song.al.id) || 0;
      if (!albumId || seen.has(albumId)) continue;
      if (owned && owned.has(albumId)) continue;
      seen.add(albumId);

      const cachedTs = albumDateCache.get(albumId) || 0;
      if (cachedTs && !collector.wanted.has(beijingDayKey(cachedTs))) continue;

      const meta = await fetchAlbumMeta(albumId);
      if (!meta || !meta.publishTime) continue;
      albumDateCache.set(albumId, meta.publishTime);
      if (!collector.wanted.has(beijingDayKey(meta.publishTime))) continue;

      inWindowCandidates.push({ albumId, song, meta });
    }

    if (!inWindowCandidates.length) return 0;

    // compilations-only 模式下：只在真正命中 7 天窗口内候选专辑时，才按需拉取本人所属专辑列表做精确排除
    if (!owned) {
      try {
        const ownedAlbums = await fetchArtistAlbums(artistId);
        owned = new Set(ownedAlbums.map(a => a.id));
        albumIdsByArtist.set(artistId, owned);
      } catch {
        return 0;
      }
    }

    let added = 0;
    for (const { albumId, song, meta } of inWindowCandidates) {
      if (owned.has(albumId)) continue;
      for (const matchedSong of songs.filter(s => Number(s?.al?.id) === albumId)) {
        const ar = Array.isArray(matchedSong.ar) ? matchedSong.ar
          : (Array.isArray(matchedSong.artists) ? matchedSong.artists : []);
        const matched = ar.find(a => Number(a && a.id) === artistId);
        const songId = Number(matchedSong.id) || 0;

        if (collector.addCompilation({
          id: albumId,
          name: String((song.al && song.al.name) || '未知专辑'),
          picUrl: String((song.al && song.al.picUrl) || ''),
          publishTime: meta.publishTime,
          artistId,
          artistName: matched ? String(matched.name || '').trim() : '',
          albumArtists: meta.artists,
          company: meta.company,
          track: {
            id: songId,
            name: String(matchedSong.name || '未命名单曲'),
            artists: ar.map(a => String((a && a.name) || '').trim()).filter(Boolean).join(' / '),
            link: songId ? ('https://music.163.com/#/song?id=' + songId) : ''
          }
        })) added += 1;
      }
    }
    return added;
  }

  // ===== 阶段二：合辑参与（分片轮转） =====
  let compilationHits = 0;
  let compilationArtists = 0;
  let albumDateCache = readAlbumDates(DST_MOBILE_DIR);
  const albumDateCacheLoaded = albumDateCache.size;
  if (COMPILATIONS && !MERGE_SHARDS_DIR) {
    const shardTargets = targets.filter((_, i) => i % COMPILATION_SHARDS === compilationShard);
    console.log('\n合辑阶段：第 ' + (compilationShard + 1) + '/' + COMPILATION_SHARDS
      + ' 片，共 ' + shardTargets.length + ' 位艺人（已载入专辑日期缓存 ' + albumDateCacheLoaded + ' 条）');

    let compDone = 0;
    let compCursor = 0;
    const compStartedAt = Date.now();

    async function compilationWorker() {
      for (;;) {
        if (Date.now() - compStartedAt > COMPILATION_BUDGET_MS) return;
        const i = compCursor++;
        if (i >= shardTargets.length) return;
        const artistId = shardTargets[i];
        try {
          const hits = await scanArtistCompilations(artistId);
          compilationHits += hits;
          compilationArtists += 1;
          if (COMPILATIONS_ONLY) okCount += 1;
        } catch (e) {
          if (COMPILATIONS_ONLY) failCount += 1;
        }
        compDone += 1;
        if (compDone % 200 === 0 || compDone === shardTargets.length) {
          const secs = ((Date.now() - compStartedAt) / 1000).toFixed(0);
          console.log('  合辑进度 ' + compDone + '/' + shardTargets.length
            + '（新增合辑 ' + compilationHits + ' 条）用时 ' + secs + 's');
          flushProgress('compilation', compDone, shardTargets.length,
            'chore(snapshot): 云端合辑扫描中 ' + compDone + '/' + shardTargets.length, false);
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, shardTargets.length) }, compilationWorker));
    phase2Ms = Date.now() - compStartedAt;
    const overBudget = phase2Ms > COMPILATION_BUDGET_MS;
    console.log('  合辑阶段完成：扫描 ' + compilationArtists + '/' + shardTargets.length + ' 位艺人，'
      + '新增/更新合辑 ' + compilationHits + ' 条，用时 ' + (phase2Ms / 1000).toFixed(1) + 's'
      + (overBudget ? '（已达预算上限，剩余艺人交给下次运行）' : ''));
  }

  // ===== 阶段三：补齐缺失厂牌信息 =====
  let companyFilled = 0;
  let companyTotal = 0;
  if (ENRICH && collector.hitCount > 0) {
    const enrichStart = Date.now();
    const pendingTotal = Array.from(collector.byDay.values()).reduce((n, b) => n + b.size, 0);
    console.log('\n  补齐厂牌信息（共 ' + pendingTotal + ' 张专辑，已复用缓存厂牌 ' + labelCacheHits + ' 次，仅查缺失项）…');
    const enrichResult = await enrichCompanies(collector);
    companyFilled = enrichResult.filled;
    companyTotal = enrichResult.total;
    enrichMs = Date.now() - enrichStart;
    console.log('  厂牌补齐：' + companyFilled + ' / ' + companyTotal + '（耗时 ' + (enrichMs / 1000).toFixed(1) + 's）');
  }

  // 失败率过高保护：不把大面积失败的结果当作完整快照覆盖线上
  if (RUN_NEW_RELEASES && okCount === 0) {
    console.error('[ERROR] 全部请求失败，请检查 API 是否可用：' + API);
    process.exit(2);
  }
  if (RUN_NEW_RELEASES && failCount > okCount) {
    console.error('[ERROR] 失败数超过成功数（ok=' + okCount + ', fail=' + failCount + '），拒绝覆盖线上快照');
    process.exit(3);
  }
  const highFailureRate = RUN_NEW_RELEASES && targets.length > 0 && (failCount / targets.length) > 0.15;
  if (highFailureRate) {
    console.warn('[WARN] 失败率超过 15%（fail=' + failCount + '/' + targets.length + '），保留已有旧快照不执行 prune');
  }

  const scanFinishedAt = new Date().toISOString();
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  const { indexDates, indexPayload, pruned } = writeSnapshot({
    dstMobileDir: DST_MOBILE_DIR,
    collector,
    days: DAYS,
    artistCount: Math.max(targets.length, Number(prevIndex?.artist_count) || 0),
    albumCount: Math.max(albumSeen, Number(prevIndex?.album_count) || 0),
    prune: PRUNE && !highFailureRate,
    extra: buildIndexExtra()
  });
  if (albumDateCache.size) {
    writeAlbumDates(DST_MOBILE_DIR, albumDateCache);
  }

  const latency = apiClient.getLatencySummary();
  writeProgress(DST_MOBILE_DIR, {
    scanning: false,
    phase: 'done',
    done: COMPILATIONS_ONLY ? compilationArtists : targets.length,
    total: COMPILATIONS_ONLY ? Math.ceil(targets.length / COMPILATION_SHARDS) : targets.length,
    percent: 100,
    hits: collector.hitCount,
    ok: okCount,
    fail: failCount,
    started_at: SCAN_STARTED_AT
  });

  const commitPrefix = COMPILATIONS_ONLY ? 'chore(snapshot): 云端合辑分片 ' : 'chore(snapshot): 云端扫描 ';
  await publishProgress(commitPrefix + new Date(Date.now() + 8 * 3600 * 1000)
    .toISOString().slice(0, 16).replace('T', ' '), true);
  const publishedAt = new Date().toISOString();

  const compilationCount = Array.from(collector.byDay.values())
    .reduce((n, b) => n + Array.from(b.values()).filter(i => i.resultTab === 'compilation').length, 0);

  console.log('\n云端扫描完成 [' + modeLabel + ']，总用时 ' + elapsed + 's');
  console.log('  时间节点   : started=' + SCAN_STARTED_AT + ' | scan_done=' + scanFinishedAt + ' | published=' + publishedAt);
  console.log('  分阶段耗时 : 新作=' + (phase1Ms / 1000).toFixed(1) + 's | 合辑=' + (phase2Ms / 1000).toFixed(1)
    + 's | 厂牌=' + (enrichMs / 1000).toFixed(1) + 's | 发布=' + (totalPublishMs / 1000).toFixed(1) + 's');
  if (MERGE) console.log('  合并已有条目 ' + merged + ' 条' + (PARTIAL ? '（部分扫描模式，不清理旧快照）' : ''));
  console.log('  成功 ' + okCount + ' / 失败 ' + failCount + '（补扫恢复 ' + recoveredCount + '），抓取专辑 ' + albumSeen + ' 张');
  console.log('  快照条目   : 共 ' + collector.hitCount + ' 条（其中合辑 ' + compilationCount + ' 条）');
  console.log('  专辑日期缓存: ' + albumDateCache.size + ' 条（本次由 ' + albumDateCacheLoaded + ' 增长而来）');
  console.log('  API 统计   : ' + JSON.stringify({ ...apiClient.stats, ...latency, labelCacheHits }));
  for (const d of indexDates) console.log('    ' + d.date + ' → ' + d.count + ' 条');
  if (pruned) console.log('  已清理过期快照：' + pruned + ' 个文件');
  console.log('  索引：' + path.join(DST_MOBILE_DIR, 'index.json')
    + '（latest_date=' + indexPayload.latest_date + '）');
  if (failedIds.length) console.log('  最终失败样例（' + failedIds.length + ' 位）：' + failedIds.slice(0, 20).join(','));
})();
