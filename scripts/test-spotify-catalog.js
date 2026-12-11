const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const catalog = require('../spotify-labels-catalog.js');
const checkPublic = require('./lib/check-public.js');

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

test('Elevate Records strictly rejects ELEVATE - RECORDS, bare ELEVATE, and ELEVATE MUSIC', () => {
  const elevate = catalog.findCatalogEntry('Elevate Records');
  assert.equal(elevate.category, 'dnb');
  assert.equal(catalog.matchesLabelEntry(elevate, 'ELEVATE - RECORDS'), false);
  assert.equal(catalog.matchesLabelEntry(elevate, 'ELEVATE'), false);
  assert.equal(catalog.matchesLabelEntry(elevate, 'ELEVATE MUSIC'), false);
  assert.equal(catalog.matchesLabelEntry(elevate, 'Elevate Records'), true);
  assert.equal(catalog.matchesLabelEntry(elevate, 'Elevate Records (UK)'), true);
  assert.equal(catalog.matchesLabelEntry(elevate, '2026 Elevate Records'), true);
});

test('generic single-word label strictness blocks false positives while keeping valid imprints', () => {
  const scan = catalog.findCatalogEntry('Scan Records');
  assert.equal(catalog.matchesLabelEntry(scan, 'SCAN - RECORDS'), false);
  assert.equal(catalog.matchesLabelEntry(scan, 'Scan'), false);
  assert.equal(catalog.matchesLabelEntry(scan, 'Scan Records'), true);

  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Monstercat'), 'Monstercat Silk'), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('Dark Machine Recs'), '2026 Dark Machine Records'), true);
  assert.equal(catalog.matchesLabelEntry(catalog.findCatalogEntry('DeVice'), 'Hospital Records / DeVice'), true);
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
