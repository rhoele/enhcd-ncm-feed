const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const wfDir = path.join(repoRoot, '.github', 'workflows');

test('all GitHub Actions workflows omit unsupported timezone key and use exact UTC schedules', () => {
  const files = ['scan.yml', 'spotify-labels.yml', 'tick.yml', 'compilations.yml'];
  for (const f of files) {
    const content = fs.readFileSync(path.join(wfDir, f), 'utf8');
    assert.equal(/^\s*timezone\s*:/m.test(content), false, `${f} must not use timezone key in schedule`);
  }

  const scanYml = fs.readFileSync(path.join(wfDir, 'scan.yml'), 'utf8');
  assert.ok(scanYml.includes("cron: '0 16 * * *'"), 'scan.yml should run at 16:00 UTC (00:00 Asia/Shanghai)');

  const spYml = fs.readFileSync(path.join(wfDir, 'spotify-labels.yml'), 'utf8');
  assert.ok(spYml.includes("cron: '15 16 * * *'"), 'spotify-labels.yml should run at 16:15 UTC (00:15 Asia/Shanghai)');

  const tickYml = fs.readFileSync(path.join(wfDir, 'tick.yml'), 'utf8');
  assert.ok(tickYml.includes("cron: '5,15,25,35,45,55 16 * * *'"), 'tick.yml should guard 16:05-16:55 UTC');
  assert.ok(tickYml.includes('scan.yml') && tickYml.includes('spotify-labels.yml'), 'tick.yml should guard both scan.yml and spotify-labels.yml');
});

test('cloud Spotify snapshot index includes today (2026-12-11) and non-empty heatmap', () => {
  const idx = JSON.parse(fs.readFileSync(path.join(repoRoot, 'data', 'mobile', 'spotify', 'index.json'), 'utf8'));
  assert.equal(idx.timezone, 'Asia/Shanghai');
  assert.ok(Array.isArray(idx.dates) && idx.dates.length > 0);
  assert.ok(idx.dates.some(d => d.date === '2026-12-11'), 'Spotify snapshot index should include 2026-12-11');

  const hm = JSON.parse(fs.readFileSync(path.join(repoRoot, 'data', 'mobile', 'spotify', 'heatmap.json'), 'utf8'));
  assert.ok(hm && hm.labels && Object.keys(hm.labels).length > 0);
});
