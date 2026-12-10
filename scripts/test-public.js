const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { NcmReadClient } = require('./lib/ncm-read-client');
const { createCollector, writeSnapshot, writeProgress, beijingDayKey } = require('./lib/mobile-snapshot');
const { patchRequestJs, MARKER } = require('./lib/patch-ncm-keepalive');

const album = { code: 200, album: { publishTime: Date.now(), company: 'Test', artists: [{ name: 'Artist' }] } };
test('parallel album consumers and later enrichment share one request', async () => {
  let count = 0;
  const client = new NcmReadClient({ base: 'https://api.example.org', fetchImpl: async () => {
    count++;
    return new Response(JSON.stringify(album));
  } });
  const results = await Promise.all(Array.from({ length: 16 }, () => client.album(1)));
  assert.equal(count, 1);
  assert.equal(results.length, 16);
  await client.album(1);
  assert.equal(count, 1);
  assert.equal(client.stats.coalesced, 15);
});
test('cookie is body-only and bare MUSIC_U values are normalized', async () => {
  const client = new NcmReadClient({ base: 'https://api.example.org', cookie: 'test-only-value',
    fetchImpl: async (url, options) => {
      assert.equal(url.search, '');
      assert.equal(options.method, 'POST');
      assert.equal(new URLSearchParams(options.body).get('cookie'), 'MUSIC_U=test-only-value');
      assert.equal(options.redirect, 'error');
      return new Response(JSON.stringify(album));
    } });
  await client.album(1);
});
test('rate limit retries respect Retry-After and failures are not cached', async () => {
  let count = 0;
  const waits = [];
  const client = new NcmReadClient({ base: 'https://api.example.org', sleep: async ms => waits.push(ms),
    fetchImpl: async () => ++count === 1
      ? new Response('{"code":429}', { status: 429, headers: { 'Retry-After': '2' } })
      : new Response(JSON.stringify(album))
  });
  await client.album(1);
  assert.equal(count, 2);
  assert.equal(waits[0], 2000);
  const rejected = new NcmReadClient({ base: 'https://api.example.org', fetchImpl: async () => new Response('{"code":401}', { status: 401 }) });
  await assert.rejects(rejected.album(1));
  await assert.rejects(rejected.album(1));
  assert.equal(rejected.stats.requests, 2);
});
test('snapshot contract keeps notification identity stable', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naf-contract-'));
  try {
    const collector = createCollector(7);
    collector.add({ id: 42, name: 'Test', publishTime: Date.now(), artists: ['A'] }, 1, '');
    const result = writeSnapshot({ dstMobileDir: root, collector, days: 7 });
    const json = JSON.parse(fs.readFileSync(path.join(root, result.indexDates[0].date + '.json')));
    assert.equal(json.schema_version, 1);
    assert.equal(json.timezone, 'Asia/Shanghai');
    assert.equal(json.items[0].releaseKey, 'netease:album:42:' + json.items[0].publishTime);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// 扫描过程中的增量落盘：prune 必须为 false（否则窗口外的旧日期文件会被误删），
// 收尾那次 prune 必须保住 progress.json，否则页面读不到「扫描已结束」。
test('incremental flush keeps out-of-window files and progress.json', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naf-progress-'));
  try {
    const staleDay = path.join(root, '2000-01-01.json');
    fs.writeFileSync(staleDay, JSON.stringify({ schema_version: 1, items: [] }));
    const collector = createCollector(7);
    collector.add({ id: 7, name: 'A', publishTime: Date.now(), artists: ['X'] }, 3, '');

    const index = writeSnapshot({ dstMobileDir: root, collector, days: 7, prune: false }).indexPayload;
    assert.equal(index.latest_date, beijingDayKey(Date.now()));
    assert.ok(fs.existsSync(staleDay), 'prune:false 不该删除窗口外的日期文件');

    const progress = writeProgress(root, {
      scanning: true, phase: 'new', done: 200, total: 9000, percent: 2, hits: 1,
      started_at: '2026-10-17T00:05:00.000Z'
    });
    assert.equal(progress.scanning, true);
    assert.equal(progress.timezone, 'Asia/Shanghai');
    assert.equal(progress.phase, 'new');
    assert.equal(progress.percent, 2);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'progress.json'), 'utf8')).done, 200);

    writeSnapshot({ dstMobileDir: root, collector, days: 7, prune: true });
    assert.ok(fs.existsSync(path.join(root, 'progress.json')), 'prune 时必须保留 progress.json');
    assert.ok(!fs.existsSync(staleDay), 'prune 必须清掉窗口外的日期文件');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
function memoryStorage() {
  const data = {};
  return new Proxy(data, { get(target, key) {
    if (key === 'getItem') return k => target[k] ?? null;
    if (key === 'setItem') return (k, v) => { target[k] = String(v); };
    if (key === 'removeItem') return k => { delete target[k]; };
    if (key === 'key') return i => Object.keys(target)[i] || null;
    if (key === 'length') return Object.keys(target).length;
    return target[key];
  } });
}
test('public session removes legacy private defaults and blocks unknown destinations', async () => {
  const local = memoryStorage();
  local.setItem('netease-feed-settings-v1', '{"cookie":"test-legacy"}');
  local.setItem('unrelated-app', 'keep');
  const sent = [];
  const context = {
    URL, URLSearchParams, Headers, Request,
    location: { href: 'https://example.github.io/feed/', hostname: 'example.github.io', origin: 'https://example.github.io' },
    localStorage: local, sessionStorage: memoryStorage(),
    document: { currentScript: { dataset: { public: 'true' } }, documentElement: { classList: { add() {}, toggle() {} } }, addEventListener() {} },
    window: { fetch: async (url, options) => { sent.push({ url, options }); return new Response('{}'); } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public-session.js'), 'utf8'), context);
  assert.equal(local.getItem('netease-feed-settings-v1'), null);
  assert.equal(local.getItem('unrelated-app'), 'keep');
  await assert.rejects(context.window.fetch('https://unknown.example/api'));
  await context.window.fetch('data/mobile/index.json');
  context.window.NAF_STORAGE.setItem('netease-feed-settings-v1', JSON.stringify({
    personalMode: true, apiBase: 'https://own.example/ncm', scanBackendBase: 'https://scan.example'
  }));
  await context.window.fetch('https://own.example/ncm/artist/album?id=1&cookie=test');
  assert.equal(new URL(sent[1].url).searchParams.has('cookie'), false);
  assert.equal(sent[1].options.headers.get('x-ncm-cookie'), 'test');
  await assert.rejects(context.window.fetch('https://own.example/not-ncm'));
  assert.equal(sent[1].options.credentials, 'omit');
});

test('keep-alive patcher is idempotent and preserves valid JS syntax', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naf-ka-'));
  try {
    const file = path.join(dir, 'request.js');
    fs.writeFileSync(file, [
      "const http = require('http')",
      "const https = require('https')",
      'const createHttpAgent = () => new http.Agent({ keepAlive: true })',
      'const createHttpsAgent = () => new https.Agent({ keepAlive: true })',
      'module.exports = { createHttpAgent, createHttpsAgent }'
    ].join('\n'), 'utf8');
    assert.equal(patchRequestJs(file), 'patched');
    const patched = fs.readFileSync(file, 'utf8');
    assert.ok(patched.includes(MARKER));
    assert.ok(patched.includes('const _sharedHttpsAgent = new https.Agent'));
    assert.equal(patchRequestJs(file), 'already-patched');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('NcmReadClient sets X-Apicache-Bypass and records latency stats', async () => {
  let seenBypass = '';
  const client = new NcmReadClient({
    base: 'https://api.example.org',
    fetchImpl: async (_url, options) => {
      seenBypass = options?.headers?.['X-Apicache-Bypass'] || '';
      return new Response(JSON.stringify(album));
    }
  });
  await client.album(99);
  assert.equal(seenBypass, 'true');
  const summary = client.getLatencySummary();
  assert.equal(typeof summary.avgMs, 'number');
  assert.equal(typeof summary.p95Ms, 'number');
});

const spotifyCatalog = require('../spotify-labels-catalog.js');
test('spotify catalog covers requested bass/dnb labels and DnB Allstars anti-miss queries', () => {
  const required = [
    'Dark Machine Recs', 'Disciple', 'Killed It!', 'TELEFUZZ', 'Darkshire Sound',
    'V Recordings', 'Fokuz Recordings', 'DeVice', 'YosH', 'Crucast',
    'Sofa Sound', 'Mugic.us', 'Elevate Records', 'Galacy Records',
    'Wobbles & Waffles', 'Soulvent Records', 'DnB Allstars Records'
  ];
  for (const name of required) {
    const entry = spotifyCatalog.findCatalogEntry(name);
    assert.ok(entry && entry.aliases.length >= 1, `missing catalog entry for ${name}`);
  }
  const dnbEntry = spotifyCatalog.findCatalogEntry('DnB Allstars Records');
  const queries = spotifyCatalog.buildLabelQueries(dnbEntry, { rangeDays: 1, yearQuery: ' year:2026', mode: 'smart', heatTier: 'hot' });
  assert.ok(queries.some(q => q.q.includes('label:"DnB Allstars Records" tag:new')));
  assert.ok(queries.some(q => q.kind === 'artist' && q.q.includes('artist:"DnB Allstars"')));
});

test('spotify weekday heatmap ranks high-probability labels first', () => {
  const hm = {
    labels: {
      'Sofa Sound': { ncm: [0, 0, 0, 0, 15, 2, 0], spo: [0, 0, 0, 0, 5, 0, 0] },
      'V Recordings': { ncm: [0, 0, 0, 0, 0, 20, 0], spo: [0, 0, 0, 0, 0, 5, 0] }
    }
  };
  const thuSofa = spotifyCatalog.computeDayHeat('Sofa Sound', 4, hm);
  const thuV = spotifyCatalog.computeDayHeat('V Recordings', 4, hm);
  assert.equal(thuSofa.tier, 'hot');
  assert.equal(thuV.tier, 'cold');
  const ordered = spotifyCatalog.planLabelScanOrder(['V Recordings', 'Sofa Sound'], 4, hm);
  assert.equal(ordered[0].entry.name, 'Sofa Sound');
});

test('spotify to NetEase album fuzzy matcher scores exact & feat variants accurately', () => {
  const sp = {
    name: 'Size Up Vol.3',
    artists: [{ name: 'DnB Allstars' }],
    release_date: '2026-12-10',
    label: 'DnB Allstars Records'
  };
  const hit = {
    name: 'Size Up Vol.3',
    artists: [{ name: 'DnB Allstars' }],
    publishTime: Date.parse('2026-12-10T00:00:00+08:00'),
    company: '华纳音乐'
  };
  const miss = {
    name: 'Totally Unrelated Album',
    artists: [{ name: 'Other Artist' }],
    publishTime: Date.parse('2024-01-01T00:00:00Z'),
    company: 'Other'
  };
  assert.ok(spotifyCatalog.scoreNcmAlbumMatch(sp, hit) >= 0.85);
  assert.ok(spotifyCatalog.scoreNcmAlbumMatch(sp, miss) < 0.35);
});

test('spotify label boundary matcher rejects false substrings while allowing valid imprints', () => {
  assert.equal(spotifyCatalog.matchesLabelEntry(spotifyCatalog.findCatalogEntry('Confession'), 'Medieval Confessions'), false);
  assert.equal(spotifyCatalog.matchesLabelEntry(spotifyCatalog.findCatalogEntry('GLITCH.'), 'GlitchMode Radio'), false);
  assert.equal(spotifyCatalog.matchesLabelEntry(spotifyCatalog.findCatalogEntry('Dark Machine Recs'), '2026 Dark Machine Records'), true);
  assert.equal(spotifyCatalog.matchesLabelEntry(spotifyCatalog.findCatalogEntry('Monstercat'), 'Monstercat Silk'), true);
});

test('spotify to NetEase matcher rejects mismatched artists and artistless hits even on identical title/date', () => {
  assert.equal(
    spotifyCatalog.scoreNcmAlbumMatch(
      { name: 'Demons', artists: [{ name: 'Anas Sameer' }], release_date: '2026-12-10' },
      { name: 'Demons', artist: { name: 'KAEL VORTEX' }, publishTime: Date.parse('2026-12-10T00:00:00Z') }
    ),
    0
  );
  assert.equal(
    spotifyCatalog.scoreNcmAlbumMatch(
      { name: 'Only You', artists: [{ name: 'PRVAIL' }], release_date: '2026-12-06' },
      { name: 'Only You', artist: { name: 'EL PVBLITO' }, publishTime: Date.parse('2026-12-06T00:00:00Z') }
    ),
    0
  );
  assert.ok(
    spotifyCatalog.scoreNcmAlbumMatch(
      { name: 'Show Me', artists: [{ name: 'Some Artist' }], release_date: '2026-12-10' },
      { name: 'Show Me', artists: [], publishTime: Date.parse('2026-12-10T00:00:00Z') }
    ) <= 0.45
  );
});

test('spotify Various Artists compilation matches NetEase album credited to label artist', () => {
  const score = spotifyCatalog.scoreNcmAlbumMatch(
    {
      name: 'Size Up Vol.3',
      artists: [{ name: 'Various Artists' }],
      release_date: '2026-12-10',
      label: 'DnB Allstars Records'
    },
    {
      name: 'Size Up Vol.3',
      artist: { name: 'DnB Allstars' },
      artists: [{ name: 'DnB Allstars' }],
      publishTime: Date.parse('2026-12-09T16:00:00Z'),
      company: '华纳音乐'
    }
  );
  assert.ok(score >= 0.9, `expected score >= 0.90, got ${score}`);
});
