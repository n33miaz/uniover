import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';

// Design rule (DESIGN.md 3.6): depth comes from the shared tokens of styles.css. A box-shadow never carries its own
// colour literal nor its own blur, and it is never animated (it repaints every frame). The areas below already follow
// the rule; add a folder here when it adopts the tokens. Text only: no browser, runs in milliseconds.

const SRC = join(process.cwd(), 'src');
const AREAS = [
  'styles.css',
  'boot-skeleton.css',
  'app/shared/ui',
  'app/modules/home',
  'app/modules/settings',
  'app/modules/training',
];

function sources(path: string): string[] {
  if (path.endsWith('.css')) return [path];
  return readdirSync(path, { withFileTypes: true })
    .flatMap((entry) => {
      const full = join(path, entry.name);
      if (entry.isDirectory()) return sources(full);
      return /\.(css|ts)$/.test(entry.name) && !entry.name.endsWith('.spec.ts') ? [full] : [];
    })
    .sort();
}

/** Splits a shadow list on its top-level commas (the ones inside rgb() or color-mix() stay). */
function layers(value: string): string[] {
  const out = [''];
  let depth = 0;
  for (const ch of value) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) out.push('');
    else out[out.length - 1] += ch;
  }
  return out.map((layer) => layer.trim());
}

/** The third length of a layer is its blur; functions (colours, calc) are not lengths. */
function hasBlur(layer: string): boolean {
  const lengths = layer
    .replace(/[\w-]+\((?:[^()]|\([^()]*\))*\)/g, ' ')
    .match(/(?<![\w#.-])-?[\d.]+(?:px|rem|em)?(?![\w.])/g);
  return parseFloat(lengths?.[2] ?? '0') > 0;
}

function violations(rel: string, source: string): string[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const found: string[] = [];
  const report = (index: number, why: string) =>
    found.push(`${rel}:${text.slice(0, index).split('\n').length} ${why}`);
  for (const match of text.matchAll(/(?<![\w-])box-shadow\s*:\s*([^;{}]+)/g)) {
    for (const layer of layers(match[1])) {
      if (/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?)\(|\b(?:black|white)\b/i.test(layer))
        report(match.index, `raw colour in box-shadow: ${layer}`);
      else if (hasBlur(layer)) report(match.index, `one-off blurred box-shadow: ${layer}`);
    }
  }
  for (const match of text.matchAll(/(?<![\w-])transition(?:-property)?\s*:\s*([^;{}]+)/g)) {
    if (/\bbox-shadow\b/.test(match[1])) report(match.index, 'box-shadow in a transition');
  }
  for (const match of text.matchAll(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g)) {
    if (/\bbox-shadow\b/.test(match[0])) report(match.index, 'box-shadow in keyframes');
  }
  return found;
}

test('the shared areas take every shadow from the tokens', () => {
  const files = AREAS.flatMap((area) => sources(join(SRC, area)));
  expect(files.length).toBeGreaterThan(50);
  expect(
    files.flatMap((file) =>
      violations(relative(SRC, file).replaceAll('\\', '/'), readFileSync(file, 'utf8')),
    ),
  ).toEqual([]);
});

test('the check tells one-off shadows from tokens and flat rings', () => {
  const bad = [
    'a { box-shadow: 0 1px 4px #0002; }',
    'a { box-shadow: 0 1px 3px rgb(0 0 0 / 0.3) }',
    'a { box-shadow: var(--shadow-1), 0 0 0 1px rgba(0, 0, 0, 0.1); }',
    'a { box-shadow: 0 -5px 18px color-mix(in srgb, var(--a-ink) 5%, transparent); }',
    'a { transition: transform 1s, box-shadow 1s; }',
    '@keyframes x { to { box-shadow: 0 0 0 4px transparent; } }',
  ];
  for (const css of bad) expect(violations('x.css', css), css).toHaveLength(1);
  const good = [
    'a { box-shadow: none; }',
    'a { box-shadow: var(--shadow-2), inset 0 1px 0 var(--a-highlight); }',
    'a { box-shadow: inset 0 0 0 1.5px var(--a-accent); }',
    'a { box-shadow: 0 0 0 4px color-mix(in srgb, var(--a-accent) 28%, transparent); }',
    '/* box-shadow: 0 1px 4px #000; */',
  ];
  for (const css of good) expect(violations('x.css', css), css).toEqual([]);
});
