const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');

const catalog = require('../spotify-labels-catalog.js');
const checkPublic = require('./lib/check-public.js');

test('catalog integrity: 224 unique labels with valid categories', () => {
  assert.equal(catalog.LABEL_CATALOG.length, 224);
  const validCats = new Set(catalog.CATEGORY_META.map(c => c.id).filter(id => id !== 'all'));
  const seen = new Set();
  for (const item of catalog.LABEL_CATALOG) {
    const key = item.name.toLowerCase();
    assert.ok(!seen.has(key), `Duplicate label in catalog: ${item.name}`);
    seen.add(key);
    assert.ok(validCats.has(item.category), `Invalid category ${item.category} on ${item.name}`);
  }
});

test('Lacuna is registered under melodic-bass with anti-miss extra queries', () => {
  const lacuna = catalog.findCatalogEntry('Lacuna');
  assert.ok(lacuna);
  assert.equal(lacuna.name, 'Lacuna');
  assert.equal(lacuna.category, 'melodic-bass');
  assert.ok(lacuna.extraLabelQueries.includes('Lacuna Recordings'));
  assert.ok(lacuna.extraLabelQueries.includes('Lacuna Recs'));
  const queries = catalog.buildLabelQueries(lacuna, { rangeDays: 1, yearQuery: ' year:2026', mode: 'smart', heatTier: 'warm' });
  assert.ok(queries.some(q => q.q === 'label:"Lacuna" tag:new'));
  assert.ok(queries.some(q => q.q === 'label:"Lacuna Recordings" tag:new'));
});

test('Wobbles & Waffles and DeVice are categorized as DnB labels', () => {
  const wob = catalog.findCatalogEntry('Wobbles & Waffles');
  const dev = catalog.findCatalogEntry('DeVice');
  assert.equal(wob.category, 'dnb');
  assert.ok(wob.aliases.includes('Wobbles and Waffles'));
  assert.equal(dev.category, 'dnb');
});

test('Elevate Records strictly rejects ELEVATE - RECORDS, bare ELEVATE, ELEVATE MUSIC, and empty label', () => {
  const elevate = catalog.findCatalogEntry('Elevate Records');
  assert.equal(elevate.category, 'dnb');
  assert.equal(catalog.matchesLabelEntry(elevate, 'ELEVATE - RECORDS'), false);
  assert.equal(catalog.matchesLabelEntry(elevate, 'ELEVATE'), false);
  assert.equal(catalog.matchesLabelEntry(elevate, 'ELEVATE MUSIC'), false);
  assert.equal(catalog.matchesLabelEntry(elevate, ''), false);
  assert.equal(catalog.matchesLabelEntry(elevate, 'Elevate Records'), true);
  assert.equal(catalog.matchesLabelEntry(elevate, 'Elevate Records (UK)'), true);
  assert.equal(catalog.matchesLabelEntry(elevate, 'Elevate Records Ltd'), true);
  assert.equal(catalog.matchesLabelEntry(elevate, '2026 Elevate Records'), true);
});

test('Stardust strictly blocks Stardust Music / Records and empty meta.label while allowing legal/year variants', () => {
  const stardust = catalog.findCatalogEntry('Stardust');
  assert.equal(stardust.category, 'melodic-bass');
  assert.equal(stardust.exactOnly, true);
  assert.equal(catalog.matchesLabelEntry(stardust, 'Stardust'), true);
  assert.equal(catalog.matchesLabelEntry(stardust, '2026 Stardust'), true);
  assert.equal(catalog.matchesLabelEntry(stardust, '© 2026 Stardust (UK)'), true);
  assert.equal(catalog.matchesLabelEntry(stardust, 'Stardust Ltd'), true);
  assert.equal(catalog.matchesLabelEntry(stardust, 'Stardust Music'), false);
  assert.equal(catalog.matchesLabelEntry(stardust, 'Stardust Records'), false);
  assert.equal(catalog.matchesLabelEntry(stardust, 'Stardust Records Inc'), false);
  assert.equal(catalog.matchesLabelEntry(stardust, 'Stardust Recordings'), false);
  assert.equal(catalog.matchesLabelEntry(stardust, 'Stardust (Music)'), false);
  assert.equal(catalog.matchesLabelEntry(stardust, 'Because Music / Stardust'), false);
  assert.equal(catalog.matchesLabelEntry(stardust, ''), false);
});

test('MODUS strictly blocks unrelated MODUS Records/Music/Audio and empty meta.label', () => {
  const modus = catalog.findCatalogEntry('MODUS');
  assert.equal(modus.category, 'dnb');
  assert.equal(modus.exactOnly, true);
  assert.equal(catalog.matchesLabelEntry(modus, 'MODUS'), true);
  assert.equal(catalog.matchesLabelEntry(modus, '2026 MODUS'), true);
  assert.equal(catalog.matchesLabelEntry(modus, 'MODUS GmbH'), true);
  assert.equal(catalog.matchesLabelEntry(modus, 'MODUS Records'), false);
  assert.equal(catalog.matchesLabelEntry(modus, 'MODUS Music'), false);
  assert.equal(catalog.matchesLabelEntry(modus, 'Modus Recordings'), false);
  assert.equal(catalog.matchesLabelEntry(modus, 'Modus Audio'), false);
  assert.equal(catalog.matchesLabelEntry(modus, 'MODUS - Records'), false);
  assert.equal(catalog.matchesLabelEntry(modus, ''), false);
});

test('Manifest and Port Zero have corrected genres and strict precision', () => {
  const manifest = catalog.findCatalogEntry('Manifest');
  assert.equal(manifest.category, 'dnb');
  assert.equal(catalog.matchesLabelEntry(manifest, 'Manifest'), true);
  assert.equal(catalog.matchesLabelEntry(manifest, 'Manifest DNB'), true);
  assert.equal(catalog.matchesLabelEntry(manifest, 'Manifest Records'), false);
  assert.equal(catalog.matchesLabelEntry(manifest, 'Manifest Music'), false);
  assert.equal(catalog.matchesLabelEntry(manifest, ''), false);

  const portZero = catalog.findCatalogEntry('Port Zero');
  assert.equal(portZero.category, 'dubstep-bass');
  assert.equal(portZero.compilationLabel, true);
  assert.equal(catalog.matchesLabelEntry(portZero, 'Port Zero'), true);
  assert.equal(catalog.matchesLabelEntry(portZero, '2026 Port Zero'), true);
  assert.equal(catalog.matchesLabelEntry(portZero, 'Port Zero Music'), false);
  assert.equal(catalog.matchesLabelEntry(portZero, 'Port Zero Records'), false);
  assert.equal(catalog.matchesLabelEntry(portZero, ''), false);
});

test('all 45 scout-verified genre corrections are applied accurately', () => {
  const expectedGenres = {
    // Shard 1 (13)
    'Noiseporn': 'dubstep-bass',
    'MNTN Records': 'house-trance',
    'FeelQ Recordings': 'house-trance',
    'Legion Records': 'house-trance',
    'Frostfyre Records': 'dubstep-bass',
    'Scan Records': 'house-trance',
    'Protocol Recordings': 'house-trance',
    'Atelier Records': 'house-trance',
    'Euphonix Recordings': 'house-trance',
    'Simplify Recordings': 'dubstep-bass',
    'Lowly': 'indie-electronic',
    'Rushdown': 'dubstep-bass',
    'Welcome Records': 'dubstep-bass',
    // Shard 2 (2)
    'Tonality': 'house-trance',
    'Let Them Cook Records': 'dnb',
    // Shard 3 (2)
    'Play Me Records': 'dubstep-bass',
    'Circus Records': 'dubstep-bass',
    // Shard 4 (28)
    'Emotions Control Music': 'indie-electronic',
    'Future Classic': 'indie-electronic',
    'Port Zero': 'dubstep-bass',
    'More Bass More Good': 'house-trance',
    'Lunar Bass Records': 'dubstep-bass',
    'Ridmic': 'dnb',
    '4 Jungle Records': 'dnb',
    'Motive Hunter Audio': 'dnb',
    'YANA Music': 'dnb',
    'FRAKTVRED': 'dnb',
    'Elephant Trunk': 'dnb',
    'Salia Sounds': 'dnb',
    'Kingdom Audio': 'dnb',
    'Mugic.us Records': 'dubstep-bass',
    'West Cove Recordings': 'dnb',
    'High Resistance': 'house-trance',
    'Sky Bass Records': 'dnb',
    'LVLD Music': 'dnb',
    'Jadu Dala': 'dubstep-bass',
    'DEEPNAS': 'dnb',
    'Eons Away Label': 'house-trance',
    'HellCat Media': 'dubstep-bass',
    'Light New Fires': 'dubstep-bass',
    'Manifest': 'dnb',
    'Futurized Records': 'house-trance',
    'IX Recorders': 'dnb',
    'The QR Network': 'house-trance',
    'Drama Club Recordings': 'dubstep-bass'
  };
  assert.equal(Object.keys(expectedGenres).length, 45);
  for (const [name, expected] of Object.entries(expectedGenres)) {
    const e = catalog.findCatalogEntry(name);
    assert.ok(e, `Missing catalog entry: ${name}`);
    assert.equal(e.category, expected, `Category mismatch for ${name}: got ${e.category}, expected ${expected}`);
  }
});

test('generic single-word label strictness, legal/region stripping, 1985 Music, Dispatch LTD, and diacritics', () => {
  const scan = catalog.findCatalogEntry('Scan Records');
  assert.equal(catalog.matchesLabelEntry(scan, 'SCAN - RECORDS'), false);
  assert.equal(catalog.matchesLabelEntry(scan, 'Scan'), false);
  assert.equal(catalog.matchesLabelEntry(scan, 'Scan Music'), false);
  assert.equal(catalog.matchesLabelEntry(scan, 'Scan Records'), true);

  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Monstercat'), 'Monstercat Silk'), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Monstercat'), 'Monstercat Instinct'), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Monstercat'), 'Monstercat Uncaged'), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Monstercat'), 'Monstercat Records'), false);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Dark Machine Recs'), '2026 Dark Machine Records'), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('DeVice'), 'Hospital Records / DeVice'), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('DeVice'), 'DeVice Music'), false);

  // 1985 Music: leading year in catalog name must never be stripped to bare "music"
  const label1985 = catalog.findCatalogEntry('1985 Music');
  assert.equal(catalog.matchesLabelEntry(label1985, '1985 Music'), true);
  assert.equal(catalog.matchesLabelEntry(label1985, '2026 1985 Music'), true);
  assert.equal(catalog.matchesLabelEntry(label1985, '(P) 2026 1985 Music Ltd'), true);
  assert.equal(catalog.matchesLabelEntry(label1985, '2026 Music'), false);
  assert.equal(catalog.matchesLabelEntry(label1985, '1985 Records'), false);

  // Dispatch LTD must not strip LTD down to bare "Dispatch"
  const dispatch = catalog.findCatalogEntry('Dispatch Recordings');
  assert.equal(catalog.matchesLabelEntry(dispatch, 'Dispatch Recordings'), true);
  assert.equal(catalog.matchesLabelEntry(dispatch, 'Dispatch LTD'), true);
  assert.equal(catalog.matchesLabelEntry(dispatch, '2026 Dispatch LTD'), true);
  assert.equal(catalog.matchesLabelEntry(dispatch, 'Dispatch'), false);

  // Diacritics folding
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Serenadé Music'), 'Serenade Music'), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Serenadé Music'), 'Serenadé Music'), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Jadu Dala'), 'Jadū Dala'), true);

  // Empty meta.label handling: strict rejects, non-strict multi-word allows, artist query allows
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('broke'), ''), false);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('A Records'), ''), false);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Melodic Bassment Records'), ''), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Melodic Bassment Records'), 'Melodic Bassment Recordings'), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Melodic Bassment Records'), 'Melodic Bassment Music'), false);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('DnB Allstars Records'), '', 'artist'), true);
});

test('compilation-vs-loose-singles anti-miss fallback queries and priority sorting', () => {
  const hospital = catalog.findCatalogEntry('Hospital Records');
  assert.equal(hospital.compilationLabel, true);

  // 1 loose single found with 0 compilations -> triggers year fallback + VA compilation query
  const fb1 = catalog.buildCompilationFallbackQueries(hospital, {
    rangeDays: 1,
    yearQuery: ' year:2026',
    mode: 'smart',
    heatTier: 'warm',
    candidates: [{ item: { id: 's1', album_type: 'single' }, queryKind: 'label' }],
    ranQueries: ['label:"Hospital Records" tag:new']
  });
  assert.ok(fb1.some(q => q.q === 'label:"Hospital Records" year:2026' && q.kind === 'label'));
  assert.ok(fb1.some(q => q.q === 'artist:"Various Artists" label:"Hospital Records" tag:new' && q.kind === 'label'));

  // 2 loose singles -> also triggers VA year compilation query
  const fb2 = catalog.buildCompilationFallbackQueries(hospital, {
    rangeDays: 1,
    yearQuery: ' year:2026',
    mode: 'smart',
    heatTier: 'hot',
    candidates: [
      { item: { id: 's1', album_type: 'single' }, queryKind: 'label' },
      { item: { id: 's2', album_type: 'single' }, queryKind: 'label' }
    ],
    ranQueries: ['label:"Hospital Records" tag:new', 'label:"Hospital Records" year:2026']
  });
  assert.ok(fb2.some(q => q.q === 'artist:"Various Artists" label:"Hospital Records" tag:new'));
  assert.ok(fb2.some(q => q.q === 'artist:"Various Artists" label:"Hospital Records" year:2026'));

  // Already has a compilation -> no redundant VA fallback query
  const fb3 = catalog.buildCompilationFallbackQueries(hospital, {
    rangeDays: 1,
    yearQuery: ' year:2026',
    mode: 'smart',
    heatTier: 'hot',
    candidates: [{ item: { id: 'c1', album_type: 'compilation' }, queryKind: 'label' }],
    ranQueries: ['label:"Hospital Records" tag:new', 'label:"Hospital Records" year:2026']
  });
  assert.equal(fb3.length, 0);

  // Priority sorting places compilation prominently above album and teaser singles on same day
  const sorted = [
    { id: 's1', release_date: '2026-12-11', album_type: 'single', total_tracks: 1, publishTime: 2000 },
    { id: 'a1', release_date: '2026-12-11', album_type: 'album', total_tracks: 10, publishTime: 1000 },
    { id: 'c1', release_date: '2026-12-11', album_type: 'compilation', total_tracks: 18, publishTime: 500 }
  ].sort(catalog.compareReleasePriority);
  assert.deepEqual(sorted.map(x => x.id), ['c1', 'a1', 's1']);
});

test('scoreNcmAlbumMatch blocks short-artist substring false positives and false label boosts', () => {
  const ts = Date.parse('2026-12-11T00:00:00Z');
  // 3-char artist "Ace" must NOT match "Space"
  const falseArtistScore = catalog.scoreNcmAlbumMatch(
    { name: 'Horizon', artists: [{ name: 'Ace' }], release_date: '2026-12-11', matchedLabel: 'Stardust', label: 'Stardust' },
    { name: 'Horizon', artist: { name: 'Space' }, publishTime: ts, company: 'Stardust Music' }
  );
  assert.equal(falseArtistScore, 0);

  // "Sub" must NOT match "Sub Focus"
  const falseSubScore = catalog.scoreNcmAlbumMatch(
    { name: 'Solar System', artists: [{ name: 'Sub' }], release_date: '2026-12-11', matchedLabel: 'RAM Records' },
    { name: 'Solar System', artist: { name: 'Sub Focus' }, publishTime: ts, company: 'RAM Records' }
  );
  assert.equal(falseSubScore, 0);

  // Valid VA compilation matched to label-as-artist on NetEase
  const vaCompScore = catalog.scoreNcmAlbumMatch(
    { name: 'Size Up Vol.3', artists: [{ name: 'Various Artists' }], release_date: '2026-12-11', matchedLabel: 'DnB Allstars Records', label: 'DnB Allstars Records' },
    { name: 'Size Up Vol.3', artist: { name: 'DnB Allstars' }, publishTime: ts, company: 'DnB Allstars Records' }
  );
  assert.ok(vaCompScore >= 0.85, `Expected high VA compilation score, got ${vaCompScore}`);

  // Unrelated Stardust Music VA compilation must NOT get labelScore boost for Stardust
  const falseVaLabelScore = catalog.scoreNcmAlbumMatch(
    { name: 'Glow', artists: [{ name: 'Alice' }], release_date: '2026-12-11', matchedLabel: 'Stardust', label: 'Stardust' },
    { name: 'Glow', artist: { name: 'Various Artists' }, publishTime: ts, company: 'Stardust Music' }
  );
  assert.ok(falseVaLabelScore <= 0.45, `Expected capped score on mismatched VA label, got ${falseVaLabelScore}`);
});

test('check-public rejects hardcoded Spotify client IDs or leaked tokens', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naf-sec-'));
  try {
    fs.writeFileSync(path.join(root, 'seed-settings.js'), "window.NAF_SEED_SETTINGS = { publicMode: true, staticMode: true, staticSnapshotBase: 'data/mobile' };");
    fs.writeFileSync(path.join(root, 'index.html'), '<script src="public-session.js?v=3" data-public="true"></script>');
    fs.writeFileSync(path.join(root, 'index-enhanced.html'), '<script src="public-session.js?v=3" data-public="true"></script>');
    const leakedId = ['09493e2c', '711c441db057b130d75c7b1e'].join('');
    fs.writeFileSync(path.join(root, 'leak.js'), `const spClientId = '${leakedId}';`);
    assert.throws(() => checkPublic(root), /Credential detected/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('app.js declares __lastNcmLabelsInput and label state before any renderLabelsFeed call (no TDZ)', () => {
  const appPaths = [path.join(__dirname, '../app.js')];
  const localAppPath = 'C:\\netease-artist-feed\\app.js';
  if (fs.existsSync(localAppPath)) appPaths.push(localAppPath);

  for (const appPath of appPaths) {
    const src = fs.readFileSync(appPath, 'utf8');
    // Verify valid JS syntax via vm.Script
    assert.doesNotThrow(() => new vm.Script(src, { filename: appPath }));

    const firstCallIdx = src.indexOf('renderLabelsFeed(');
    assert.ok(firstCallIdx > 0, `Expected renderLabelsFeed() call in ${appPath}`);

    for (const varName of ['__lastNcmLabelsInput', '__labelsFilterState', '__LABEL_DOW_ORDER', '__LABEL_DOW_SHORT']) {
      const declMatch = src.match(new RegExp(`\\b(?:let|const|var)\\s+${varName}\\b`));
      assert.ok(declMatch, `Expected declaration for ${varName} in ${appPath}`);
      assert.ok(
        declMatch.index < firstCallIdx,
        `TDZ risk in ${appPath}: ${varName} declared at offset ${declMatch.index} after first renderLabelsFeed() call at ${firstCallIdx}`
      );
    }
  }
});

test('spotify-module.js: slimSpotifyItem strips bloat, prunes cache buckets, recovers from QuotaExceededError, and restores cache', () => {
  const modPath = path.join(__dirname, '../spotify-module.js');
  const modSrc = fs.readFileSync(modPath, 'utf8');

  // Verify AbortController timeout + finally clearTimeout + incremental/stop/finally flush + change listeners
  assert.match(modSrc, /SP_FETCH_TIMEOUT_MS\s*=\s*15000/);
  assert.match(modSrc, /new AbortController\(\)/);
  assert.match(modSrc, /finally\s*\{[\s\S]*?clearTimeout\(timer\)/);
  assert.match(modSrc, /processed\s*%\s*6\s*===\s*0/);
  assert.match(modSrc, /stopSpBatchSearch\s*=\s*function[\s\S]*?spActiveCacheFlush/);
  assert.match(modSrc, /\['spBatchDate',\s*'spBatchDays',\s*'spScanMarket'\]/);

  // Load spotify-module.js in an isolated VM sandbox to exercise slimSpotifyItem, QuotaExceededError recovery, and cache restoration
  const backing = new Map();
  let quotaLimitBytes = Infinity;
  const mockStore = {
    getItem(k) { return backing.has(k) ? backing.get(k) : null; },
    setItem(k, v) {
      const str = String(v);
      let total = str.length;
      for (const [ek, ev] of backing.entries()) {
        if (ek !== k) total += String(ev).length;
      }
      if (total > quotaLimitBytes) {
        const err = new Error('Storage quota exceeded');
        err.name = 'QuotaExceededError';
        err.code = 22;
        throw err;
      }
      backing.set(k, str);
    },
    removeItem(k) { backing.delete(k); }
  };

  const elements = {
    spBatchDate: { value: '2026-12-11', addEventListener() {} },
    spBatchDays: { value: '1', addEventListener() {} },
    spScanMarket: { value: 'NZ', addEventListener() {} },
    spBatchStatus: { textContent: '' },
    btnSpBatchExport: { disabled: true },
    btnSpExportSnapshot: { disabled: true },
    spotifyAutoFeed: { innerHTML: '', className: '', querySelector() { return null; }, querySelectorAll() { return []; }, appendChild() {} },
    spGenrePills: { innerHTML: '', addEventListener() {} }
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {}, debug() {} },
    Date, Math, JSON, Set, Map, Array, Object, Number, String, Boolean, RegExp, Error, Promise, URLSearchParams,
    setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent,
    CSS: { escape: s => String(s) },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    location: { hostname: '127.0.0.1', pathname: '/index-enhanced.html', port: '8000', origin: 'http://127.0.0.1:8000' },
    localStorage: mockStore,
    sessionStorage: mockStore,
    document: {
      getElementById: id => elements[id] || null,
      querySelector: () => null,
      createElement: () => ({ setAttribute() {}, className: '', innerHTML: '' })
    },
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => '' }),
    window: null
  };
  sandbox.window = sandbox;
  sandbox.NAFSpotifyCatalog = catalog;
  sandbox.NAF_STORAGE = mockStore;
  sandbox.NAF_PUBLIC_MODE = false;
  sandbox.addEventListener = () => {};
  sandbox.dispatchEvent = () => {};

  vm.runInNewContext(modSrc, sandbox, { filename: modPath });
  const internal = sandbox.__NAF_SPOTIFY_INTERNAL__;
  assert.ok(internal, 'Expected __NAF_SPOTIFY_INTERNAL__ test hooks');

  // 1. slimSpotifyItem strips available_markets, copyrights, redundant images, and trims tracks
  const bloatedAlbum = {
    id: 'sp_alb_1',
    name: 'Lacuna Horizon',
    artists: [{ id: 'a1', name: 'Aether', href: 'https://api.spotify.com/v1/artists/a1', uri: 'spotify:artist:a1' }],
    release_date: '2026-12-11',
    release_date_precision: 'day',
    album_type: 'album',
    total_tracks: 12,
    available_markets: Array.from({ length: 180 }, (_, i) => `M${i}`),
    copyrights: [{ text: '(C) 2026 Lacuna Recordings', type: 'C' }, { text: '(P) 2026 Lacuna Recordings', type: 'P' }],
    images: [
      { url: 'https://i.scdn.co/image/cover640', width: 640, height: 640 },
      { url: 'https://i.scdn.co/image/cover300', width: 300, height: 300 },
      { url: 'https://i.scdn.co/image/cover64', width: 64, height: 64 }
    ],
    external_urls: { spotify: 'https://open.spotify.com/album/sp_alb_1' },
    href: 'https://api.spotify.com/v1/albums/sp_alb_1',
    uri: 'spotify:album:sp_alb_1',
    label: 'Lacuna Recordings',
    matchedLabel: 'Lacuna',
    category: 'melodic-bass',
    ncmMatch: {
      matched: true,
      ncmAlbumId: 999001,
      ncmAlbumLink: 'https://music.163.com/#/album?id=999001',
      ncmArtistId: 12345,
      ncmPicUrl: 'https://p1.music.126.net/cover.jpg',
      trackCount: 1,
      extraBlob: 'x'.repeat(400),
      tracks: [{ id: 777, name: 'Track 1', artists: 'Aether', link: 'https://music.163.com/#/song?id=777', rawMeta: 'z'.repeat(200) }]
    }
  };

  const slim = internal.slimSpotifyItem(bloatedAlbum);
  assert.equal(slim.id, 'sp_alb_1');
  assert.equal('available_markets' in slim, false);
  assert.equal('copyrights' in slim, false);
  assert.equal('href' in slim, false);
  assert.equal(slim.images.length, 1);
  assert.equal(slim.picUrl, 'https://i.scdn.co/image/cover640');
  assert.deepEqual(JSON.parse(JSON.stringify(slim.artists)), [{ name: 'Aether' }]);
  assert.equal(slim.ncmMatch.matched, true);
  assert.equal(slim.ncmMatch.tracks.length, 1);
  assert.equal('rawMeta' in slim.ncmMatch.tracks[0], false);
  assert.ok(JSON.stringify(slim).length < JSON.stringify(bloatedAlbum).length * 0.45);

  // 2. saveJsonStore prunes scanCacheAll to 3 newest buckets
  const multiBuckets = {
    '2026-12-01_r1_NZ': { Lacuna: { ts: 1000, mode: 'smart', items: [bloatedAlbum] } },
    '2026-12-05_r1_NZ': { Lacuna: { ts: 2000, mode: 'smart', items: [bloatedAlbum] } },
    '2026-12-08_r1_NZ': { Lacuna: { ts: 3000, mode: 'smart', items: [bloatedAlbum] } },
    '2026-12-10_r1_NZ': { Lacuna: { ts: 4000, mode: 'smart', items: [bloatedAlbum] } },
    '2026-12-11_r2_NZ': { Lacuna: { ts: 5000, mode: 'smart', items: [bloatedAlbum] } }
  };
  assert.equal(internal.saveJsonStore(internal.SP_LABEL_SCAN_CACHE_KEY, multiBuckets), true);
  const storedAfterPrune = JSON.parse(mockStore.getItem(internal.SP_LABEL_SCAN_CACHE_KEY));
  assert.deepEqual(Object.keys(storedAfterPrune).sort(), ['2026-12-08_r1_NZ', '2026-12-10_r1_NZ', '2026-12-11_r2_NZ']);
  assert.equal('available_markets' in storedAfterPrune['2026-12-11_r2_NZ'].Lacuna.items[0], false);

  // 3. QuotaExceededError recovery evicts older buckets / albumMetaCache and still persists newest bucket
  mockStore.setItem(internal.SP_ALBUM_META_CACHE_KEY, JSON.stringify({ big: 'a'.repeat(1800) }));
  const newestSize = JSON.stringify({ '2026-12-11_r2_NZ': storedAfterPrune['2026-12-11_r2_NZ'] }).length;
  quotaLimitBytes = newestSize + 200; // Too tight for 3 buckets + albumMetaCache, fits after eviction
  const savedAfterRecovery = internal.saveJsonStore(internal.SP_LABEL_SCAN_CACHE_KEY, {
    '2026-12-08_r1_NZ': { Lacuna: { ts: 3000, mode: 'smart', items: [bloatedAlbum] } },
    '2026-12-10_r1_NZ': { Lacuna: { ts: 4000, mode: 'smart', items: [bloatedAlbum] } },
    '2026-12-11_r2_NZ': { Lacuna: { ts: 5000, mode: 'smart', items: [bloatedAlbum] } }
  });
  assert.equal(savedAfterRecovery, true);
  const recovered = JSON.parse(mockStore.getItem(internal.SP_LABEL_SCAN_CACHE_KEY));
  assert.deepEqual(Object.keys(recovered), ['2026-12-11_r2_NZ']);
  quotaLimitBytes = Infinity;

  // 4. restoreCachedLocalDayResults restores fallback dateStr_r*_market bucket with cover art & NCM match and enables export buttons
  internal.restoreCachedLocalDayResults();
  const radarItems = sandbox.getSpotifyRadarItems();
  assert.equal(radarItems.length, 1);
  assert.equal(radarItems[0].id, 'sp_alb_1');
  assert.equal(radarItems[0].picUrl, 'https://i.scdn.co/image/cover640');
  assert.equal(radarItems[0].ncmMatch.matched, true);
  assert.equal(elements.btnSpBatchExport.disabled, false);
  assert.equal(elements.btnSpExportSnapshot.disabled, false);
});
