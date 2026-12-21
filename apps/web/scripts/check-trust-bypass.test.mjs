import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkAppSource, findTrustBypass } from './check-trust-bypass.mjs';

test('reports the file and line for each trust bypass call', () => {
  const text = 'const a = 1;\nreturn this.sanitizer.bypassSecurityTrustResourceUrl(url);\n';
  assert.deepEqual(findTrustBypass('x.ts', text), ['x.ts:2: bypassSecurityTrustResourceUrl']);
  assert.deepEqual(findTrustBypass('y.html', '{{ s.bypassSecurityTrustHtml (v) }}'), [
    'y.html:1: bypassSecurityTrustHtml',
  ]);
});

test('ignores mentions without calls', () => {
  assert.deepEqual(findTrustBypass('x.ts', '// bypassSecurityTrust is mentioned\nconst ok = 1;'), []);
  assert.deepEqual(findTrustBypass('x.ts', 'this.sanitizer.sanitize(SecurityContext.URL, u);'), []);
});

test('application source does not bypass Angular sanitization', () => {
  assert.deepEqual(checkAppSource(fileURLToPath(new URL('../src', import.meta.url))), []);
});
