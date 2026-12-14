import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';

// Design rule (DESIGN.md 6.6, "Feedback de toque e foco"): hover styles only exist for devices that really hover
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

/** Splits a selector list on top-level commas (commas inside :is(), :not() or attribute brackets stay). */
function splitSelectors(header: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < header.length; i++) {
    const c = header[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(header.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(header.slice(start).trim());
  return parts;
}

/** A selector that targets `:focus` without the `:focus-visible` or `:focus-within` refinements. */
function isPlainFocus(selector: string): boolean {
  return /:focus(?![\w-])/.test(selector);
}

function scan(file: string): { hover: string[]; outline: string[] } {
  return scanText(relative(SRC, file).replaceAll('\\', '/'), readFileSync(file, 'utf8'));
}

function scanText(rel: string, source: string): { hover: string[]; outline: string[] } {
  const text = withoutComments(source);
  const lineAt = (index: number) => 1 + (text.slice(0, index).match(/\n/g)?.length ?? 0);
  const hover: string[] = [];
  const outline: string[] = [];
  const stack: Frame[] = [];
  let buffer = '';
  const checkDeclaration = (pos: number) => {
    const rule = [...stack].reverse().find((f) => f.kind === 'rule');
    const decl = buffer.replace(/\s+/g, ' ').trim();
    buffer = '';
    if (
      rule &&
      /^outline(-color|-style|-width)?:/.test(decl) &&
      !/^outline[^:]*:\s*(none|0)\b/.test(decl) &&
      splitSelectors(rule.header).some(isPlainFocus)
    ) {
      outline.push(
        `${rel}:${lineAt(pos)} outline outside :focus-visible: ${rule.header} { ${decl} }`,
      );
    }
  };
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
        const guarded = stack.some(
          (f) => f.kind === 'media' && /(?<![\w-])\(\s*hover:\s*hover\s*\)/.test(f.header),
        );
        if (!guarded && !HOVER_BASELINE.has(`${rel} :: ${header}`)) {
          hover.push(`${rel}:${lineAt(pos)} :hover outside @media (hover: hover): ${header}`);
        }
      }
      stack.push({ kind, header, line: lineAt(pos) });
    } else if (ch === '}') {
      // The last declaration of a block may have no closing semicolon.
      checkDeclaration(pos);
      stack.pop();
      buffer = '';
    } else if (ch === ';') {
      checkDeclaration(pos);
    } else {
      buffer += ch;
    }
  }
  return { hover, outline };
}

test.describe('CSS design rules', () => {
  test('no :hover rule outside @media (hover: hover)', () => {
    const found = cssFiles(SRC).flatMap((f) => scan(f).hover);
    expect(found, 'move each :hover rule inside @media (hover: hover)').toEqual([]);
  });

  test('no visible outline on a plain :focus selector (use :focus-visible)', () => {
    const found = cssFiles(SRC).flatMap((f) => scan(f).outline);
    expect(found, 'a visible outline belongs to :focus-visible').toEqual([]);
  });

  // Regression: `.ui-input:focus-visible { box-shadow: none }` outranks `input:-webkit-autofill:focus` in styles.css, so
  // an autofilled field got the browser's blue fill back as soon as it was focused.
  test('a focus rule that clears box-shadow on an input keeps the autofill cover', () => {
    const missing = cssFiles(SRC).flatMap((file) => {
      const text = withoutComments(readFileSync(file, 'utf8'));
      const rel = relative(SRC, file).replaceAll('\\', '/');
      const clears = [...text.matchAll(/([^{}]*):focus(?:-visible)?\s*\{([^{}]*)\}/g)].filter(
        (m) => /box-shadow:\s*none/.test(m[2]) && /\binput\b|\.ui-input|textarea/.test(m[1]),
      );
      const covered = /:-webkit-autofill:focus(?:-visible)?\s*\{[^}]*box-shadow:[^;}]*inset/.test(
        text,
      );
      return clears.length > 0 && !covered
        ? [`${rel}: clears box-shadow on focus without an autofill rule`]
        : [];
    });
    expect(missing).toEqual([]);
  });

  // Regressions for the scanner itself: each of these slipped through before.
  test('scanner: any-hover is not a hover guard', () => {
    const css = '@media (any-hover: hover) { button:hover { color: red; } }';
    expect(scanText('x.css', css).hover).toHaveLength(1);
    expect(
      scanText('x.css', '@media (hover: hover) { button:hover { color: red; } }').hover,
    ).toEqual([]);
  });

  test('scanner: a plain :focus in a selector list and a last declaration without semicolon are caught', () => {
    expect(
      scanText('x.css', 'button:focus, a:focus-visible { outline: 2px solid red; }').outline,
    ).toHaveLength(1);
    expect(scanText('x.css', 'button:focus { outline: 2px solid red }').outline).toHaveLength(1);
    expect(scanText('x.css', 'a:focus-visible { outline: 2px solid red }').outline).toEqual([]);
  });
});
