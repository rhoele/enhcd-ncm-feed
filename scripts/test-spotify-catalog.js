const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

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
