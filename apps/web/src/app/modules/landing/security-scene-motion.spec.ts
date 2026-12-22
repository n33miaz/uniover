/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** The landing page animates only `transform` and `opacity`; the browser end-to-end suite holds that rule. */
const ALLOWED = ['opacity', 'transform'];

const CSS = readFileSync(
  resolve(process.cwd(), 'src/app/modules/landing/security-scene.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '');

/** The block that follows `start`, with its nested braces. */
function block(start: number): string {
  const open = CSS.indexOf('{', start);
  let depth = 0;
  for (let end = open; end < CSS.length; end++) {
    if (CSS[end] === '{') depth++;
    if (CSS[end] === '}' && --depth === 0) return CSS.slice(open + 1, end);
  }
  throw new Error(`unclosed block at ${start}`);
}

/** The properties a keyframes rule writes. */
function keyframeProperties(name: string): string[] {
  const at = CSS.search(new RegExp(`@keyframes\\s+${name}\\s*\\{`));
  if (at < 0) throw new Error(`no @keyframes ${name}`);
  return [...block(at).matchAll(/([\w-]+)\s*:/g)].map((match) => match[1]);
}

/** The animations named by the rules whose selector holds `part`. */
function animationsOf(part: string): string[] {
  return [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) => selector.includes(part))
    .flatMap(([, , body]) =>
      [...body.matchAll(/animation(?:-name)?\s*:\s*([\w-]+)/g)].map((match) => match[1]),
    )
    .filter((name) => name !== 'none');
}

describe('landing security scene motion', () => {
  it('moves the dashes of the wire with transform alone, across and down', () => {
    const names = [...new Set(animationsOf('.wire'))];
    for (const name of names) {
      const properties = keyframeProperties(name);
      expect(properties.length, name).toBeGreaterThan(0);
      expect(
        properties.filter((property) => !ALLOWED.includes(property)),
        name,
      ).toEqual([]);
    }
    // One motion for the wide wire and one for the upright wire of narrow screens.
    expect(names.length).toBeGreaterThanOrEqual(2);
  });

  it('moves the packet with transform and opacity alone, across and down', () => {
    const names = [...new Set(animationsOf('.packet'))];
    for (const name of names) {
      expect(
        keyframeProperties(name).filter((property) => !ALLOWED.includes(property)),
        name,
      ).toEqual([]);
    }
    expect(names.length).toBeGreaterThanOrEqual(2);
  });
});
