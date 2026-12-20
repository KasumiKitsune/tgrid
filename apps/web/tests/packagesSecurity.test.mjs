import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');

function readWebFile(relPath) {
  return fs.readFileSync(path.join(WEB_DIR, relPath), 'utf8');
}

function parseCspDirectives(cspContent) {
  const directives = new Map();
  for (const part of cspContent.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    const name = tokens[0].toLowerCase();
    directives.set(name, tokens.slice(1));
  }
  return directives;
}

test('packages.html declares a strict same-origin Content-Security-Policy without remote script origins or inline scripts', () => {
  const html = readWebFile('public/packages.html');

  const cspMatch = html.match(
    /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i
  );
  assert.ok(cspMatch, 'packages.html must define a <meta http-equiv="Content-Security-Policy"> tag');

  const directives = parseCspDirectives(cspMatch[1]);
  const scriptSrc = directives.get('script-src');
  assert.ok(scriptSrc && scriptSrc.length > 0, 'CSP must specify script-src');
  assert.ok(scriptSrc.includes("'self'"), "script-src must include 'self'");

  const allowedScriptTokens = new Set(["'self'", "'wasm-unsafe-eval'"]);
  for (const token of scriptSrc) {
    assert.ok(
      allowedScriptTokens.has(token),
      `Unexpected script-src token "${token}" in packages.html CSP (no remote origins or unsafe-inline/unsafe-eval allowed)`
    );
  }

  const objectSrc = directives.get('object-src');
  assert.deepEqual(objectSrc, ["'none'"], "CSP must set object-src 'none'");

  const defaultSrc = directives.get('default-src');
  assert.deepEqual(defaultSrc, ["'self'"], "CSP must set default-src 'self'");

  // Ensure no executable inline <script> tags remain (JSON-LD data blocks are non-executable)
  const scriptTagRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptTagRegex.exec(html)) !== null) {
    const attrs = match[1];
    const body = match[2].trim();
    const isJsonLd = /type=["']application\/ld\+json["']/i.test(attrs);
    if (isJsonLd) continue;
    const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
    assert.ok(srcMatch, 'Executable <script> tags in packages.html must use external src');
    assert.equal(body, '', 'External <script> tags in packages.html must not contain inline code');
    assert.ok(
      srcMatch[1].startsWith('./'),
      `Script src "${srcMatch[1]}" must be a relative same-origin path`
    );
    const scriptPath = path.join(WEB_DIR, 'public', srcMatch[1].replace(/^\.\//, ''));
    assert.ok(fs.existsSync(scriptPath), `Referenced script ${srcMatch[1]} must exist in public/`);
  }
});

test('packages.js loads mandarin-ipa and klatt-lf-synth from local same-origin modules with zero CDN imports', () => {
  const js = readWebFile('public/packages.js');

  assert.equal(
    /https?:\/\/[^\s'"]*(?:esm\.sh|jsdelivr\.net|unpkg\.com)/i.test(js),
    false,
    'packages.js must not reference third-party CDN URLs'
  );
  assert.equal(
    /\bimport\s*\(\s*['"`]https?:\/\//i.test(js),
    false,
    'packages.js must not execute remote dynamic import() calls'
  );
  assert.match(
    js,
    /import\s*\(\s*['"`]\.\/assets\/packages-mandarin-ipa\.js['"`]\s*\)/,
    'loadMandarinIpaModule must dynamically import ./assets/packages-mandarin-ipa.js'
  );
  assert.match(
    js,
    /import\s*\(\s*['"`]\.\/assets\/packages-klatt-browser\.js['"`]\s*\)/,
    'loadKlattBrowserModule must dynamically import ./assets/packages-klatt-browser.js'
  );
});

test('packages.html speech status copy reflects local same-origin loading rather than esm.sh', () => {
  const html = readWebFile('public/packages.html');
  const statusMatch = html.match(/id="speechStatus"[^>]*>([\s\S]*?)<\/span>/);
  assert.ok(statusMatch, 'packages.html must contain #speechStatus');
  assert.equal(
    /esm\.sh|jsdelivr/i.test(statusMatch[1]),
    false,
    '#speechStatus must not claim runtime loading from third-party CDNs'
  );
});
