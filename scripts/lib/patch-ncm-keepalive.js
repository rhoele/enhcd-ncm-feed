#!/usr/bin/env node
/**
 * patch-ncm-keepalive.js
 *
 * Idempotent patcher for NeteaseCloudMusicApi/util/request.js so HTTP/HTTPS
 * Keep-Alive agents are shared singletons instead of creating a new Agent
 * (and new TCP+TLS handshake) on every single upstream request.
 *
 * Safety guarantees:
 * - Idempotent (checks NETEASE_KEEPALIVE_PATCHED marker)
 * - Validates patched JS with `node --check` on a temporary file before replacing
 * - Never throws/crashes the workflow if target file format is unrecognized
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const MARKER = '/* NETEASE_KEEPALIVE_PATCHED */';

const SHARED_AGENTS = [
  MARKER,
  'const _sharedHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 32, keepAliveMsecs: 15000 })',
  'const _sharedHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 32, keepAliveMsecs: 15000 })'
].join('\n');

const FACTORY_RE = /^[ \t]*const[ \t]+createHttpAgent[ \t]*=[ \t]*\(\)[ \t]*=>[ \t]*new[ \t]+http\.Agent\([^;\r\n]+\);?\r?\n[ \t]*const[ \t]+createHttpsAgent[ \t]*=[ \t]*\(\)[ \t]*=>[ \t]*new[ \t]+https\.Agent\([^;\r\n]+\);?/m;
const HTTPS_REQ_RE = /^[ \t]*const[ \t]+https[ \t]*=[ \t]*require\(['"]https['"]\);?/m;

function nodeSyntaxOk(jsPath) {
  const res = spawnSync(process.execPath, ['--check', jsPath], { encoding: 'utf8' });
  return res.status === 0;
}

function patchRequestJs(targetPath) {
  const target = path.resolve(targetPath);
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    return 'skipped:not-found';
  }
  const raw = fs.readFileSync(target, 'utf8');
  if (raw.includes(MARKER)) {
    return 'already-patched';
  }
  const newline = raw.includes('\r\n') ? '\r\n' : '\n';
  const text = raw.replace(/\r\n/g, '\n');
  let patched = null;

  if (FACTORY_RE.test(text)) {
    const replacement = [
      SHARED_AGENTS,
      'const createHttpAgent = () => _sharedHttpAgent',
      'const createHttpsAgent = () => _sharedHttpsAgent'
    ].join('\n');
    patched = text.replace(FACTORY_RE, replacement);
  } else if (HTTPS_REQ_RE.test(text) && text.includes('new http.Agent') && text.includes('new https.Agent')) {
    let updated = text.replace(HTTPS_REQ_RE, (m) => `${m}\n${SHARED_AGENTS}`);
    updated = updated.replace(/new[ \t]+http\.Agent\([^)]*\)/g, '_sharedHttpAgent');
    updated = updated.replace(/new[ \t]+https\.Agent\([^)]*\)/g, '_sharedHttpsAgent');
    if (updated !== text) {
      patched = updated;
    }
  }

  if (!patched || patched === text) {
    return 'skipped:pattern-mismatch';
  }

  const outText = patched.replace(/\n/g, newline);
  const tmpPath = path.join(path.dirname(target), `.${path.basename(target)}.keepalive.tmp.js`);
  try {
    fs.writeFileSync(tmpPath, outText, 'utf8');
    if (!nodeSyntaxOk(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch {}
      return 'skipped:syntax-check-failed';
    }
    fs.renameSync(tmpPath, target);
    return 'patched';
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

module.exports = { patchRequestJs, MARKER };

if (require.main === module) {
  const targetArg = process.argv[2];
  if (!targetArg) {
    console.log('[keepalive] usage: node patch-ncm-keepalive.js <path-to-request.js>');
    process.exit(0);
  }
  try {
    const status = patchRequestJs(targetArg);
    console.log(`[keepalive] ${status}: ${targetArg}`);
  } catch (err) {
    console.warn(`[keepalive] warning (${err.name}): ${err.message}`);
  }
}
