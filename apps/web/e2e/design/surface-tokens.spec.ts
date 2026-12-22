import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';

// Design rule (DESIGN.md 3.6): depth comes from the shared tokens of styles.css. A box-shadow never carries its own
// colour literal nor its own blur, and it is never animated (it repaints every frame). The areas below already follow
// the rule; add a folder here when it adopts the tokens. Gradients follow DESIGN.md 3.2 in the whole app: the shared
// tokens, blended in `--in-space`. Text only: no browser, runs in milliseconds.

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

/** The only files that write a gradient of their own: they still blend in `--in-space` and take colours from variables. */
const OWN_GRADIENTS = [
  'styles.css', // the tokens, the waiting shimmer and the border sweep
  'app/modules/tv/ui/pill-light.css', // the light of a half pill follows its direction and its focus strength
  'app/modules/landing/', // the drawn scenes keep one night palette (`--land-*`) in both themes
];

/** Gradients that are data or drawing, not decoration: file, rule (or function) that holds them, and why they stay. */
const NOT_DECORATION: [file: string, rule: string, why: string][] = [
  ['app/modules/tv/livre/data/livre-config.ts', '', 'the wallpaper colours the person chooses'],
  [
    'app/modules/settings/appearance.page.css',
    '.preview.auto',
    'theme sample, half light half dark',
  ],
  ['app/modules/tv/ui/tv-add-flow.css', '.ring', 'countdown: the angle is the time left'],
  ['app/modules/tv/ui/directional-ring.css', '.disk::before', 'hairlines between the four keys'],
  // Drawn pictures: Chromium loses the hue of a hard edge that comes after `transparent` in oklch.
  ['app/modules/landing/pc-scene.css', '.photos i', 'drawn photo, hard edges'],
  ['app/modules/landing/tv-scene.css', '.hue-0', 'drawn cover, hard edges'],
  ['app/modules/landing/tv-scene.css', '.hue-1', 'drawn cover, hard edges'],
  ['app/modules/landing/tv-scene.css', '.hue-2', 'drawn cover, hard edges'],
  ['app/modules/landing/security-scene.css', '.wire-dashes', 'drawn dashed wire, hard edges'],
];

/** Every gradient call of a stylesheet, with the rule and the property that hold it. */
function gradients(source: string) {
  const text = source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/@supports[^{]*/g, (m) => m.replace(/[^\n]/g, ' '));
  return [...text.matchAll(/\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/g)].map((match) => {
    const start = match.index + match[0].length;
    let end = start;
    for (let depth = 1; depth > 0 && end < text.length; end++) {
      if (text[end] === '(') depth++;
      if (text[end] === ')') depth--;
    }
    const before = text.slice(0, match.index);
    const open = before.lastIndexOf('{');
    const rule = before.slice(0, open).split(/[{};]/).at(-1)!.trim();
    const property = /([\w-]+)\s*:[^;{}]*$/.exec(before)?.[1] ?? '';
    return {
      line: before.split('\n').length,
      rule,
      property,
      args: layers(text.slice(start, end - 1)),
    };
  });
}

function gradientViolations(rel: string, source: string): string[] {
  const listed = NOT_DECORATION.filter(([file]) => file === rel).map(([, rule]) => rule);
  const own = OWN_GRADIENTS.some((path) => rel.startsWith(path));
  return gradients(source).flatMap(({ line, rule, property, args }) => {
    if (listed.includes('') || listed.includes(rule)) return [];
    // A mask only has alpha, and `linear-gradient(colour 0 0)` is how a flat colour becomes a background layer.
    if (/^(?:-webkit-)?mask(?:-image)?$/.test(property)) return [];
    if (args.length === 1 && / 0 0$/.test(args[0])) return [];
    if (!own) return [`${rel}:${line} one-off gradient: use a token of styles.css`];
    if (!args[0].includes('var(--in-space,)'))
      return [`${rel}:${line} gradient without --in-space`];
    const raw = /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i.test(args.join());
    return raw && rel !== 'styles.css' ? [`${rel}:${line} raw colour in a gradient`] : [];
  });
}

test('every gradient of the app comes from the tokens', () => {
  const files = sources(SRC).map((file) => ({
    rel: relative(SRC, file).replaceAll('\\', '/'),
    text: readFileSync(file, 'utf8'),
  }));
  expect(files.flatMap(({ rel, text }) => gradientViolations(rel, text))).toEqual([]);
  // The list stays short and true: an entry leaves when its gradient does.
  for (const [file, rule] of NOT_DECORATION) {
    const found = gradients(files.find(({ rel }) => rel === file)?.text ?? '');
    expect(
      found.some((gradient) => !rule || gradient.rule === rule),
      `${file} ${rule}`,
    ).toBe(true);
  }
});

test('the check tells one-off gradients from tokens, masks and flat layers', () => {
  const blended =
    'a { background: linear-gradient(90deg var(--in-space,), var(--a-ink), var(--b)); }';
  const raw = 'a { background: radial-gradient(circle var(--in-space,), #fff, var(--a-ink)); }';
  const plain = 'a { background: conic-gradient(var(--a-ink), var(--a-line)); }';
  const page = 'app/modules/pc/x.css';
  const scene = 'app/modules/landing/x.css';
  for (const css of [blended, raw, plain])
    expect(gradientViolations(page, css), css).toHaveLength(1);
  for (const css of [raw, plain]) expect(gradientViolations(scene, css), css).toHaveLength(1);
  expect(gradientViolations(scene, blended)).toEqual([]);
  expect(gradientViolations('app/modules/tv/ui/tv-add-flow.css', plain)).toHaveLength(1);
  const good = [
    'a { background: var(--a-rim) border-box; }',
    'a { background: linear-gradient(var(--a-surface) 0 0) padding-box; }',
    'a { mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000, transparent); }',
    '@supports (background: linear-gradient(in oklch, red, blue)) { a { color: red; } }',
    '/* linear-gradient(red, blue) */',
  ];
  for (const css of good) expect(gradientViolations(page, css), css).toEqual([]);
});
