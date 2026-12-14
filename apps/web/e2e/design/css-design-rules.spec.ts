import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';

// Design rule F28 (DESIGN.md, "Feedback de toque e foco"): hover styles only exist for devices that really hover
// (a touchscreen keeps :hover stuck after the tap), and a visible outline belongs to keyboard focus only. This spec
// reads every stylesheet of the app as text and fails on new violations; it needs no browser and runs in seconds.

const SRC = join(process.cwd(), 'src');

/**
 * Known violations that predate the rule, keyed by `file :: selector`. They belong to modules being reworked by
 * their own changes; remove an entry when the module is fixed. Anything not listed here fails the check.
 */
const HOVER_BASELINE = new Set([
  'app/modules/tv/ui/bottom-keys.css :: .round:is(:hover, .pressed, .lit)',
  'app/modules/tv/ui/bottom-keys.css :: .pill:is(:hover, :has(.pill-btn.pressed), :has(.pill-btn.lit))',
  'app/modules/videos/video-inbox.page.css :: .btn-action:hover',
  'app/modules/videos/video-inbox.page.css :: .btn-delete:hover',
]);

function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...cssFiles(path));
    else if (entry.name.endsWith('.css')) out.push(path);
  }
  return out.sort();
}

interface Frame {
  readonly kind: 'media' | 'rule' | 'other';
  readonly header: string;
  readonly line: number;
}

/** Comments become same-length whitespace so line numbers stay real. */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

function scan(file: string): { hover: string[]; outline: string[] } {
  const rel = relative(SRC, file).replaceAll('\\', '/');
  const text = withoutComments(readFileSync(file, 'utf8'));
  const lineAt = (index: number) => 1 + (text.slice(0, index).match(/\n/g)?.length ?? 0);
  const hover: string[] = [];
  const outline: string[] = [];
  const stack: Frame[] = [];
  let buffer = '';
  for (let pos = 0; pos < text.length; pos++) {
    const ch = text[pos];
    if (ch === '{') {
      const header = buffer.replace(/\s+/g, ' ').trim();
      buffer = '';
      const kind = header.startsWith('@media')
        ? 'media'
        : header.startsWith('@')
          ? 'other'
          : 'rule';
      if (kind === 'rule' && header.includes(':hover')) {
        const guarded = stack.some((f) => f.kind === 'media' && /hover:\s*hover/.test(f.header));
        if (!guarded && !HOVER_BASELINE.has(`${rel} :: ${header}`)) {
          hover.push(`${rel}:${lineAt(pos)} :hover outside @media (hover: hover): ${header}`);
        }
      }
      stack.push({ kind, header, line: lineAt(pos) });
    } else if (ch === '}') {
      stack.pop();
      buffer = '';
    } else if (ch === ';') {
      const rule = [...stack].reverse().find((f) => f.kind === 'rule');
      const decl = buffer.replace(/\s+/g, ' ').trim();
      buffer = '';
      if (
        rule &&
        /^outline(-color|-style|-width)?:/.test(decl) &&
        !/^outline[^:]*:\s*(none|0)\b/.test(decl) &&
        rule.header.includes(':focus') &&
        !rule.header.includes(':focus-visible') &&
        !rule.header.includes(':focus-within')
      ) {
        outline.push(
          `${rel}:${lineAt(pos)} outline outside :focus-visible: ${rule.header} { ${decl} }`,
        );
      }
    } else {
      buffer += ch;
    }
  }
  return { hover, outline };
}

test.describe('CSS design rules (F28)', () => {
  test('no :hover rule outside @media (hover: hover)', () => {
    const found = cssFiles(SRC).flatMap((f) => scan(f).hover);
    expect(found, 'move each :hover rule inside @media (hover: hover)').toEqual([]);
  });

  test('no visible outline on a plain :focus selector (use :focus-visible)', () => {
    const found = cssFiles(SRC).flatMap((f) => scan(f).outline);
    expect(found, 'a visible outline belongs to :focus-visible').toEqual([]);
  });
});
