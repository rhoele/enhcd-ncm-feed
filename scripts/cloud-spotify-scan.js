#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const catalog = require('../spotify-labels-catalog.js');
const { beijingDayKey } = require('./lib/mobile-snapshot');

function parseArgs(argv) {
  const opts = {
    out: '.',
    api: 'http://127.0.0.1:3100',
    days: 7,
    mode: 'smart',
    concurrency: 4
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (a === '--api' && argv[i + 1]) opts.api = argv[++i];
    else if (a === '--days' && argv[i + 1]) opts.days = Math.max(1, Math.min(30, parseInt(argv[++i], 10) || 7));
    else if (a === '--mode' && argv[i + 1]) opts.mode = String(argv[++i] || 'smart');
    else if (a === '--concurrency' && argv[i + 1]) opts.concurrency = Math.max(1, Math.min(8, parseInt(argv[++i], 10) || 4));
  }
  return opts;
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function getSpotifyAccessToken({ clientId, refreshToken, clientSecret }) {
  if (clientId && refreshToken) {
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId
      }).toString()
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.access_token) {
        return { token: data.access_token, authType: 'refresh_token' };
      }
    } else {
      const txt = await res.text().catch(() => '');
      console.warn(`[Spotify-Cloud] refresh_token exchange returned HTTP ${res.status}: ${txt.slice(0, 180)}`);
    }
  }
  if (clientId && clientSecret) {
    const creds = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${creds}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials'
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Client Credentials failed HTTP ${res.status}: ${txt.slice(0, 200)}`);
    }
    const data = await res.json();
    if (data?.access_token) {
      return { token: data.access_token, authType: 'client_credentials' };
    }
  }
  throw new Error('Unable to obtain Spotify access token');
}

let globalRateLimitUntil = 0;

async function fetchSpotifyJson(url, token, maxRetries = 4) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    while (globalRateLimitUntil > Date.now()) {
      await sleep(Math.min(1000, globalRateLimitUntil - Date.now()));
    }
    const res = await fetch(url, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (res.status === 429) {
      let ra = parseInt(res.headers.get('retry-after') || '0', 10);
      if (!Number.isFinite(ra) || ra <= 0) ra = 5 + attempt * 6;
      const waitMs = Math.min(90000, ra * 1000 + Math.pow(2, attempt) * 1000);
      globalRateLimitUntil = Math.max(globalRateLimitUntil, Date.now() + waitMs);
      console.warn(`[Spotify-Cloud] 429 rate-limited, cooling ${Math.ceil(waitMs / 1000)}s...`);
      continue;
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      if (res.status >= 500 && attempt < maxRetries) {
        await sleep(1200 * (attempt + 1));
        continue;
      }
      const err = new Error(`Spotify HTTP ${res.status}: ${txt.slice(0, 180)}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }
  throw new Error('Spotify retries exhausted');
}

async function fetchNcmJson(apiBase, endpoint, params, cookie) {
  const u = new URL(endpoint, apiBase);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  }
  const headers = { 'X-Apicache-Bypass': 'true' };
  if (cookie) headers['x-ncm-cookie'] = cookie;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(u.toString(), { headers, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function matchAlbumToNcm(item, apiBase, cookie) {
  const name = String(item?.name || '').trim();
  const artistsArr = (item?.artists || []).map(a => a?.name).filter(Boolean);
  const leadArtist = artistsArr[0] || '';
  const searchFallbackLink = `https://music.163.com/#/search/m/?s=${encodeURIComponent(`${name} ${leadArtist}`.trim())}&type=10`;
  const isVaLead = /^(?:various(?:\s+artists)?|群星)$/i.test(leadArtist);
  const labelHint = String(item?.matchedLabel || item?.label || '').trim();
  const strippedName = name
    .replace(/[\(\[\{]\s*(?:feat\.?|ft\.?|with)\b[^\)\]\}]*[\)\]\}]/gi, ' ')
    .replace(/\s*[-–—]\s*(?:single|ep|album|deluxe edition|deluxe)\s*$/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cleanTitle = catalog.normalizeMusicText(name) || name;
  const queries = Array.from(new Set([
    isVaLead && labelHint ? `${name} ${labelHint}`.trim() : `${name} ${leadArtist}`.trim(),
    name,
    !isVaLead ? `${name} ${leadArtist}`.trim() : '',
    strippedName !== name ? `${strippedName} ${isVaLead ? labelHint : leadArtist}`.trim() : '',
    cleanTitle !== name ? `${cleanTitle} ${isVaLead ? labelHint : leadArtist}`.trim() : ''
  ].filter(Boolean)));

  let bestScore = 0;
  let bestAlbum = null;

  for (const kw of queries) {
    const data = await fetchNcmJson(apiBase, '/cloudsearch', { type: 10, limit: 6, keywords: kw }, cookie);
    const albums = Array.isArray(data?.result?.albums) ? data.result.albums : [];
    for (const alb of albums) {
      const sc = catalog.scoreNcmAlbumMatch(item, alb);
      if (sc > bestScore) {
        bestScore = sc;
        bestAlbum = alb;
      }
    }
    if (bestScore >= 0.85) break;
  }

  if (bestAlbum && bestAlbum.id && bestScore >= 0.78) {
    const detail = await fetchNcmJson(apiBase, '/album', { id: bestAlbum.id }, cookie);
    const albObj = detail?.album || bestAlbum;
    const rawSongs = Array.isArray(detail?.songs) ? detail.songs : [];
    const tracks = rawSongs.map(s => {
      const ar = Array.isArray(s?.ar) ? s.ar : (Array.isArray(s?.artists) ? s.artists : []);
      return {
        id: Number(s?.id || 0),
        name: String(s?.name || '').trim(),
        artists: ar.map(a => a?.name).filter(Boolean).join(' / '),
        link: s?.id ? `https://music.163.com/#/song?id=${s.id}` : ''
      };
    }).filter(t => t.id > 0);

    return {
      matched: true,
      score: bestScore,
      ncmAlbumId: Number(bestAlbum.id),
      ncmAlbumLink: `https://music.163.com/#/album?id=${bestAlbum.id}`,
      ncmArtistId: Number(albObj?.artist?.id || bestAlbum?.artist?.id || 0),
      ncmArtistName: String(albObj?.artist?.name || bestAlbum?.artist?.name || ''),
      ncmName: String(albObj?.name || bestAlbum.name || name),
      ncmPicUrl: String(albObj?.picUrl || bestAlbum.picUrl || ''),
      ncmCompany: String(albObj?.company || bestAlbum.company || ''),
      publishTime: Number(albObj?.publishTime || bestAlbum.publishTime || 0),
      tracks,
      trackCount: tracks.length,
      searchFallbackLink
    };
  }

  return {
    matched: false,
    score: bestScore,
    ncmAlbumId: 0,
    ncmAlbumLink: '',
    ncmArtistId: 0,
    tracks: [],
    trackCount: 0,
    searchFallbackLink
  };
}

async function collectNeteaseLabelFallback(outRoot, dayKeys, heatmapStore) {
  const ncmDir = path.join(outRoot, 'data', 'mobile');
  const results = [];
  for (const d of dayKeys) {
    const dayDoc = readJsonSafe(path.join(ncmDir, `${d}.json`), null);
    const rawItems = Array.isArray(dayDoc?.items) ? dayDoc.items : [];
    for (const raw of rawItems) {
      const comp = String(raw?.company || raw?.label || '').trim();
      const albId = Number(raw?.id || 0);
      const name = String(raw?.name || '').trim();
      if (!comp || !albId || !name) continue;
      let matchedEntry = null;
      for (const entry of catalog.LABEL_CATALOG) {
        if (catalog.matchesLabelEntry(entry, comp, 'label')) {
          matchedEntry = entry;
          break;
        }
      }
      if (!matchedEntry) continue;
      const artistNames = Array.isArray(raw?.actualArtistNames) && raw.actualArtistNames.length
        ? raw.actualArtistNames.map(s => String(s || '').trim()).filter(Boolean)
        : String(raw?.artistName || '').split(/\s*\/\s*/).map(s => s.trim()).filter(Boolean);
      const artists = artistNames.map(n => ({ name: n }));
      const artistStr = artistNames.join(' / ') || String(raw?.artistName || '未知艺人');
      const tracks = Array.isArray(raw?.tracks)
        ? raw.tracks.map(t => ({
            id: Number(t?.id || 0),
            name: String(t?.name || '').trim(),
            artists: String(t?.artists || artistStr).trim(),
            link: String(t?.link || (t?.id ? `https://music.163.com/#/song?id=${t.id}` : ''))
          })).filter(t => t.id > 0)
        : [];
      const pubTs = Number(raw?.publishTime || 0) || Date.parse(`${d}T00:00:00+08:00`) || Date.now();
      const itemObj = {
        id: `ncm_${albId}`,
        name,
        artists,
        artistName: artistStr,
        release_date: d,
        publishTime: pubTs,
        album_type: String(raw?.type || 'single').toLowerCase(),
        total_tracks: Number(raw?.trackCount || tracks.length || 1),
        label: comp,
        matchedLabel: matchedEntry.name,
        category: matchedEntry.category || 'indie-electronic',
        picUrl: String(raw?.picUrl || ''),
        external_urls: {
          spotify: `https://open.spotify.com/search/${encodeURIComponent(`${name} ${artistNames[0] || ''}`.trim())}`
        },
        images: raw?.picUrl ? [{ url: String(raw.picUrl), width: 640, height: 640 }] : [],
        source: 'ncm-label-radar',
        ncmMatch: {
          matched: true,
          score: 1,
          ncmAlbumId: albId,
          ncmAlbumLink: String(raw?.link || `https://music.163.com/#/album?id=${albId}`),
          ncmArtistId: Number(raw?.artistId || 0),
          ncmArtistName: artistStr,
          ncmName: name,
          ncmPicUrl: String(raw?.picUrl || ''),
          ncmCompany: comp,
          publishTime: pubTs,
          tracks,
          trackCount: tracks.length,
          searchFallbackLink: `https://music.163.com/#/album?id=${albId}`
        }
      };
      results.push(itemObj);
      if (heatmapStore) {
        catalog.recordObservedReleaseDates(heatmapStore, matchedEntry.name, [itemObj], 'ncm');
      }
    }
  }
  return results;
}

async function main() {
  const opts = parseArgs(process.argv);
  const outRoot = path.resolve(opts.out);
  const spDir = path.join(outRoot, 'data', 'mobile', 'spotify');
  const heatmapPath = path.join(spDir, 'heatmap.json');
  const indexPath = path.join(spDir, 'index.json');

  const clientId = String(process.env.SPOTIFY_CLIENT_ID || '').trim();
  const refreshToken = String(process.env.SPOTIFY_REFRESH_TOKEN || '').trim();
  const clientSecret = String(process.env.SPOTIFY_CLIENT_SECRET || '').trim();
  const ncmCookie = String(process.env.NAF_NCM_COOKIE || '').trim();
  console.log(`[Spotify-Cloud] env check: hasClientId=${Boolean(clientId)} hasRefreshToken=${Boolean(refreshToken)} hasClientSecret=${Boolean(clientSecret)}`);

  const startedAt = Date.now();
  const validDates = new Set();
  const dayKeys = [];
  for (let i = 0; i < opts.days; i++) {
    const dKey = beijingDayKey(Date.now() - i * 86400000);
    validDates.add(dKey);
    dayKeys.push(dKey);
  }
  const oldestYear = parseInt(dayKeys[dayKeys.length - 1].slice(0, 4), 10);
  const newestYear = parseInt(dayKeys[0].slice(0, 4), 10);
  const yearQ = oldestYear !== newestYear ? ` year:${oldestYear}-${newestYear}` : ` year:${newestYear}`;

  const heatmapStore = readJsonSafe(heatmapPath, { version: 1, updatedAt: 0, labels: {} });
  if (!heatmapStore.seen) heatmapStore.seen = {};

  let allItems = [];
  let okLabels = 0;
  let failLabels = 0;
  let matchedNcm = 0;

  if (!clientId || (!refreshToken && !clientSecret)) {
    console.log(`[Spotify-Cloud] 未配置 Spotify Secrets，启用云端 ${catalog.LABEL_CATALOG.length} 厂牌网易云雷达零门槛自动聚合模式。`);
    allItems = await collectNeteaseLabelFallback(outRoot, dayKeys, heatmapStore);
    matchedNcm = allItems.length;
    console.log(`[Spotify-Cloud] NetEase label fallback collected ${allItems.length} releases across ${dayKeys.length} days.`);
  } else {
    const { token, authType } = await getSpotifyAccessToken({ clientId, refreshToken, clientSecret });
    const market = String(process.env.SPOTIFY_MARKET || 'NZ').trim().toUpperCase() || 'NZ';
    console.log(`[Spotify-Cloud] Authenticated via ${authType}, mode=${opts.mode}, days=${opts.days}, market=${market}`);

  const todayDow = catalog.beijingWeekday(Date.now());
  let planList = catalog.planLabelScanOrder(catalog.LABEL_CATALOG, todayDow, heatmapStore, 'all');
  if (opts.mode === 'hot') {
    const onlyHot = planList.filter(p => p.heat.tier === 'hot');
    if (onlyHot.length) planList = onlyHot;
  }

  const albumMetaCache = new Map();
  const discoveredById = new Map();
  let cursor = 0;
  let fatalError = null;
  let okLabels = 0;
  let failLabels = 0;

  async function scanWorker() {
    while (!fatalError) {
      const idx = cursor++;
      if (idx >= planList.length) break;
      const { entry, heat } = planList[idx];
      try {
        const queries = catalog.buildLabelQueries(entry, {
          rangeDays: opts.days,
          yearQuery: yearQ,
          mode: opts.mode,
          heatTier: heat.tier
        });

        const candMap = new Map();
        const observed = [];
        const ranQueries = [];
        async function runCloudSearchSpec(qSpec, allowDynamicPage = true) {
          ranQueries.push(qSpec.q);
          let maxPages = qSpec.maxPages;
          for (let page = 0; page < maxPages; page++) {
            const u = `https://api.spotify.com/v1/search?q=${encodeURIComponent(qSpec.q)}&type=album&limit=10&offset=${page * 10}&market=${encodeURIComponent(market)}`;
            const data = await fetchSpotifyJson(u, token);
            const items = data?.albums?.items || [];
            for (const it of items) {
              if (!it?.id || !it.release_date) continue;
              observed.push(it);
              if (it.release_date_precision !== 'day') continue;
              if (validDates.has(it.release_date) && !candMap.has(it.id)) {
                candMap.set(it.id, { item: it, queryKind: qSpec.kind });
              }
            }
            if (allowDynamicPage && items.length === 10 && page + 1 >= maxPages && maxPages < 3 && /\btag:new\b/i.test(qSpec.q)) {
              maxPages = Math.min(3, maxPages + 1);
            }
            if (items.length < 10) break;
            await sleep(70);
          }
        }

        for (const qSpec of queries) {
          await runCloudSearchSpec(qSpec, true);
        }

        if (typeof catalog.buildCompilationFallbackQueries === 'function') {
          const fallbackSpecs = catalog.buildCompilationFallbackQueries(entry, {
            rangeDays: opts.days,
            yearQuery: yearQ,
            mode: opts.mode,
            heatTier: heat.tier,
            candidates: Array.from(candMap.values()),
            ranQueries
          });
          for (const fbSpec of fallbackSpecs) {
            await runCloudSearchSpec(fbSpec, false);
          }
        }

        if (observed.length) {
          catalog.recordObservedReleaseDates(heatmapStore, entry.name, observed);
        }

        const isStrict = typeof catalog.isStrictLabelEntry === 'function' ? catalog.isStrictLabelEntry(entry) : false;
        for (const { item, queryKind } of candMap.values()) {
          let meta = albumMetaCache.get(item.id);
          if (meta === undefined) {
            const fetchMetaOnce = async () => {
              const det = await fetchSpotifyJson(`https://api.spotify.com/v1/albums/${encodeURIComponent(item.id)}?market=${encodeURIComponent(market)}`, token, 2);
              return det ? {
                label: String(det.label || '').trim(),
                album_type: det.album_type || '',
                total_tracks: Number(det.total_tracks || 0)
              } : null;
            };
            try {
              meta = await fetchMetaOnce();
              if (!meta && isStrict && queryKind !== 'artist') {
                await sleep(250);
                meta = await fetchMetaOnce();
              }
            } catch (e) {
              if (e.status === 401 || e.status === 403) throw e;
              meta = null;
            }
            if (meta) {
              albumMetaCache.set(item.id, meta);
            }
          }
          const resolvedLabel = meta?.label || '';
          if (!catalog.matchesLabelEntry(entry, resolvedLabel, queryKind)) continue;

          if (!discoveredById.has(item.id)) {
            discoveredById.set(item.id, {
              id: item.id,
              name: item.name,
              artists: (item.artists || []).map(a => ({ name: a.name })),
              album_type: meta?.album_type || item.album_type || 'single',
              total_tracks: Number(meta?.total_tracks || item.total_tracks || 1),
              release_date: item.release_date,
              release_date_precision: item.release_date_precision,
              publishTime: Date.parse(item.release_date + 'T00:00:00+08:00') || Date.now(),
              images: Array.isArray(item.images) ? item.images.slice(0, 1) : [],
              external_urls: item.external_urls || {},
              label: resolvedLabel || entry.name,
              matchedLabel: entry.name,
              category: entry.category
            });
          }
        }
        okLabels++;
      } catch (err) {
        failLabels++;
        console.warn(`[Spotify-Cloud] Label ${entry.name} failed:`, err.message);
        if (err.status === 401 || err.status === 403) {
          fatalError = err;
          break;
        }
      }
      await sleep(50);
    }
  }

    await Promise.all(Array.from({ length: opts.concurrency }, scanWorker));
    if (fatalError && discoveredById.size === 0) {
      throw fatalError;
    }

    const spoItems = Array.from(discoveredById.values());
    console.log(`[Spotify-Cloud] Found ${spoItems.length} releases across ${okLabels} labels (failed=${failLabels}). Matching NetEase...`);

    // Match discovered albums against Actions NetEase sidecar
    let mIdx = 0;
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, spoItems.length)) }, async () => {
      while (mIdx < spoItems.length) {
        const it = spoItems[mIdx++];
        try {
          it.ncmMatch = await matchAlbumToNcm(it, opts.api, ncmCookie);
          if (it.ncmMatch?.matched) matchedNcm++;
        } catch {
          it.ncmMatch = { matched: false, tracks: [], trackCount: 0 };
        }
      }
    }));

    const fallbackItems = await collectNeteaseLabelFallback(outRoot, dayKeys, heatmapStore);
    allItems = [...spoItems, ...fallbackItems];
  }

  // Group by release_date within rolling window & merge cleanly with existing snapshots
  const byDay = new Map();
  for (const d of dayKeys) byDay.set(d, new Map());
  for (const d of dayKeys) {
    const existing = readJsonSafe(path.join(spDir, `${d}.json`), null);
    const arr = Array.isArray(existing) ? existing : (Array.isArray(existing?.items) ? existing.items : []);
    for (const oldItem of arr) {
      if (oldItem?.id) byDay.get(d).set(String(oldItem.id), oldItem);
    }
  }

  const buildReleaseDedupeKey = (it) => {
    const title = catalog.normalizeMusicText(it?.name || '');
    const artist = catalog.normalizeMusicText(it?.artists?.[0]?.name || it?.artistName || '');
    if (!title && !artist) return '';
    const t = String(it?.album_type || '').toLowerCase();
    const kindBucket = (t === 'compilation' || t === 'album' || Number(it?.total_tracks || 0) >= 4) ? 'release' : 'single';
    return `${title}::${artist}::${kindBucket}`;
  };

  const seenNcmByDay = new Map();
  const seenTitleArtistByDay = new Map();
  for (const d of dayKeys) {
    const ncmSet = new Set();
    const taSet = new Set();
    for (const existingItem of byDay.get(d).values()) {
      const aid = Number(existingItem?.ncmMatch?.ncmAlbumId || 0);
      if (aid > 0) ncmSet.add(aid);
      const tKey = buildReleaseDedupeKey(existingItem);
      if (tKey) taSet.add(tKey);
    }
    seenNcmByDay.set(d, ncmSet);
    seenTitleArtistByDay.set(d, taSet);
  }

  for (const it of allItems) {
    const bucket = byDay.get(it.release_date);
    if (!bucket) continue;
    const isFallback = it.source === 'ncm-label-radar';
    const aid = Number(it?.ncmMatch?.ncmAlbumId || 0);
    const tKey = buildReleaseDedupeKey(it);
    if (isFallback) {
      if (bucket.has(String(it.id))) continue;
      if (aid > 0 && seenNcmByDay.get(it.release_date).has(aid)) continue;
      if (tKey && seenTitleArtistByDay.get(it.release_date).has(tKey)) continue;
    }
    bucket.set(String(it.id), it);
    if (aid > 0) seenNcmByDay.get(it.release_date).add(aid);
    if (tKey) seenTitleArtistByDay.get(it.release_date).add(tKey);
  }

  for (const d of dayKeys) {
    const list = Array.from(byDay.get(d).values()).sort(catalog.compareReleasePriority);
    writeJsonAtomic(path.join(spDir, `${d}.json`), {
      schema_version: 1,
      date: d,
      timezone: 'Asia/Shanghai',
      updated_at: new Date().toISOString(),
      count: list.length,
      items: list
    });
  }

  // Keep up to 14 newest rolling days in index.json
  const allDayFiles = fs.existsSync(spDir)
    ? fs.readdirSync(spDir).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map(f => f.replace('.json', '')).sort().reverse()
    : [];
  const keepDays = allDayFiles.slice(0, 14);
  const keepSet = new Set(keepDays);
  for (const d of allDayFiles) {
    if (!keepSet.has(d)) {
      try { fs.unlinkSync(path.join(spDir, `${d}.json`)); } catch {}
    }
  }

  const indexDates = [];
  let totalMatchedNcm = 0;
  for (const d of keepDays) {
    const doc = readJsonSafe(path.join(spDir, `${d}.json`), null);
    const arr = Array.isArray(doc?.items) ? doc.items : [];
    totalMatchedNcm += arr.filter(x => x?.ncmMatch?.matched).length;
    indexDates.push({ date: d, count: arr.length });
  }

  // Persist sanitized heatmap (strip in-memory seen keys)
  const cleanHeatmap = catalog.mergeHeatmapSources(heatmapStore, { labels: {} });
  writeJsonAtomic(heatmapPath, cleanHeatmap);

  writeJsonAtomic(indexPath, {
    schema_version: 1,
    timezone: 'Asia/Shanghai',
    updated_at: new Date().toISOString(),
    latest_date: indexDates[0]?.date || null,
    label_count: catalog.LABEL_CATALOG.length,
    elapsed_ms: Date.now() - startedAt,
    matched_ncm_count: totalMatchedNcm,
    dates: indexDates
  });

  console.log(`[Spotify-Cloud] Snapshot saved: ${allItems.length} candidate releases across ${keepDays.length} days (${totalMatchedNcm} NCM matches total), elapsed=${Math.round((Date.now() - startedAt) / 1000)}s`);
}

main().catch(err => {
  console.error('[Spotify-Cloud] Fatal error:', err);
  process.exit(1);
});
