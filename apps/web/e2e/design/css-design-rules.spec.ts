import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';

// Design rule (DESIGN.md 6.6, "Feedback de toque e foco"): hover styles only exist for devices that really hover
// (a touchscreen keeps :hover stuck after the tap), and a visible outline belongs to keyboard focus only. This spec
// reads every stylesheet of the app as text and fails on new violations; it needs no browser and runs in seconds.

const SRC = join(process.cwd(), 'src');

/**
 * Known violations that predate the rule, keyed by `file :: selector`. They belong to modules being reworked by
 * their own changes. Anything not listed here fails the check, and so does an entry that matches no violation.
 */
const HOVER_BASELINE = new Set<string>();

/** `:focus-within` outlines of modules still to be fixed (issue #1142), keyed by `file :: selector`. */
const FOCUS_WITHIN_BASELINE = new Set<string>();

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

/**
 * A selector that targets `:focus` or `:focus-within` (both show on mouse and touch focus too). It is allowed when a
 * `:focus-visible` outside any parentheses narrows it to keyboard focus, as in `.a:focus-within .b:focus-visible`.
 */
function isPlainFocus(selector: string): boolean {
  let top = selector;
  while (/\([^()]*\)/.test(top)) top = top.replace(/\([^()]*\)/g, '');
  if (/:focus-visible/i.test(top)) return false;
  return /:focus(?![\w-])|:focus-within/i.test(selector);
}

interface Scan {
  readonly hover: string[];
  readonly outline: string[];
  /** Baseline keys that excused a violation. */
  readonly excusedHover: string[];
  readonly excusedOutline: string[];
}

function scan(file: string): Scan {
  return scanText(relative(SRC, file).replaceAll('\\', '/'), readFileSync(file, 'utf8'));
}

function scanText(
  rel: string,
  source: string,
  hoverBaseline: ReadonlySet<string> = HOVER_BASELINE,
  focusBaseline: ReadonlySet<string> = FOCUS_WITHIN_BASELINE,
): Scan {
  const text = withoutComments(source);
  const lineAt = (index: number) => 1 + (text.slice(0, index).match(/\n/g)?.length ?? 0);
  const hover: string[] = [];
  const outline: string[] = [];
  const excusedHover: string[] = [];
  const excusedOutline: string[] = [];
  const stack: Frame[] = [];
  let buffer = '';
  const checkDeclaration = (pos: number) => {
    const rule = [...stack].reverse().find((f) => f.kind === 'rule');
    const decl = buffer.replace(/\s+/g, ' ').trim();
    buffer = '';
    if (
      rule &&
      ((/^outline(-color|-style|-width)?:/i.test(decl) &&
        !/^outline[^:]*:\s*(none|0)\b/i.test(decl)) ||
        /^box-shadow:.*var\(--a-ring\)/i.test(decl)) &&
      splitSelectors(rule.header).some(isPlainFocus)
    ) {
      const key = `${rel} :: ${rule.header}`;
      if (focusBaseline.has(key)) excusedOutline.push(key);
      else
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
      const kind = /^@media/i.test(header) ? 'media' : header.startsWith('@') ? 'other' : 'rule';
      if (kind === 'rule' && /:hover/i.test(header)) {
        const guarded = stack.some(
          (f) => f.kind === 'media' && /(?<![\w-])\(\s*hover:\s*hover\s*\)/i.test(f.header),
        );
        if (!guarded) {
          const key = `${rel} :: ${header}`;
          if (hoverBaseline.has(key)) excusedHover.push(key);
          else hover.push(`${rel}:${lineAt(pos)} :hover outside @media (hover: hover): ${header}`);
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
  return { hover, outline, excusedHover, excusedOutline };
}

/** Baseline entries that excused nothing: the violation is gone, so the entry must go too. */
function deadEntries(baseline: ReadonlySet<string>, excused: readonly string[]): string[] {
  return [...baseline].filter((key) => !excused.includes(key));
}

/**
 * Focus rules that clear box-shadow on a field without an inset autofill cover on that same subject. A cover on a
 * different subject does not count: `input:-webkit-autofill:focus` is outranked by `.ui-input:focus-visible`.
 */
function missingAutofillCover(source: string): string[] {
  const text = withoutComments(source);
  const covers = [...text.matchAll(/([^{}]*)\{([^{}]*)\}/g)]
    .filter((m) => /box-shadow:[^;}]*inset/.test(m[2]))
    .flatMap((m) => splitSelectors(m[1]))
    .map((sel) => sel.replace(/\s+/g, ' ').trim());
  const out: string[] = [];
  for (const m of text.matchAll(/([^{}]*):focus(?:-visible)?\s*\{([^{}]*)\}/g)) {
    if (!/box-shadow:\s*none/.test(m[2])) continue;
    for (const part of splitSelectors(m[1])) {
      const subject = part.replace(/\s+/g, ' ').trim();
      if (!targetsField(subject)) continue;
      const covered = covers.some((c) =>
        new RegExp(`^${escapeRegExp(subject)}:-webkit-autofill:focus(?:-visible)?$`).test(c),
      );
      if (!covered)
        out.push(`"${subject}" clears box-shadow on focus without its own autofill cover`);
    }
  }
  return out;
}

/** The tag `input` or `textarea`, or the class `.ui-input`; a longer name that contains the word is something else. */
function targetsField(selector: string): boolean {
  // Attribute values are text, not names.
  const names = selector.replace(/\[[^\]]*\]/g, '[]');
  return (
    /(?<![\w.#:-])(?:input|textarea)(?![\w-])/i.test(names) || /\.ui-input(?![\w-])/.test(names)
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

  test('every baseline entry still matches a violation', () => {
    const scans = cssFiles(SRC).map((f) => scan(f));
    const dead = [
      ...deadEntries(
        HOVER_BASELINE,
        scans.flatMap((s) => s.excusedHover),
      ),
      ...deadEntries(
        FOCUS_WITHIN_BASELINE,
        scans.flatMap((s) => s.excusedOutline),
      ),
    ];
    expect(dead, 'remove the baseline entries that match nothing').toEqual([]);
  });

  test('scanner: a baseline entry counts as used only when it excuses a violation', () => {
    const baseline = new Set(['x.css :: .a:hover', 'x.css :: .b:focus', 'x.css :: .gone:hover']);
    const css =
      '.a:hover { color: red; } .b:focus { outline: 2px solid red; } ' +
      '@media (hover: hover) { .gone:hover { color: red; } }';
    const found = scanText('x.css', css, baseline, baseline);
    expect(found.hover).toEqual([]);
    expect(found.outline).toEqual([]);
    expect(deadEntries(baseline, [...found.excusedHover, ...found.excusedOutline])).toEqual([
      'x.css :: .gone:hover',
    ]);
  });

  // Regression: `.ui-input:focus-visible { box-shadow: none }` outranks `input:-webkit-autofill:focus` in styles.css, so
  // an autofilled field got the browser's blue fill back as soon as it was focused.
  test('a focus rule that clears box-shadow on an input keeps the autofill cover', () => {
    const missing = cssFiles(SRC).flatMap((file) => {
      const rel = relative(SRC, file).replaceAll('\\', '/');
      return missingAutofillCover(readFileSync(file, 'utf8')).map((m) => `${rel}: ${m}`);
    });
    expect(missing).toEqual([]);
  });

  test('autofill cover: each cleared control needs its own cover, not any autofill rule', () => {
    const clearTextarea = 'textarea:focus { box-shadow: none; }';
    const coverInput = 'input:-webkit-autofill:focus { box-shadow: 0 0 0 9rem red inset; }';
    const coverTextarea = 'textarea:-webkit-autofill:focus { box-shadow: 0 0 0 9rem red inset; }';
    expect(missingAutofillCover(`${clearTextarea} ${coverInput}`)).toHaveLength(1);
    expect(missingAutofillCover(`${clearTextarea} ${coverTextarea}`)).toEqual([]);
    const clearClass = '.ui-input:focus-visible { box-shadow: none; }';
    const coverClass =
      '.ui-input:-webkit-autofill:focus-visible { box-shadow: 0 0 0 9rem red inset; }';
    // A tag-level cover is outranked by the class rule, so it does not count for `.ui-input`.
    expect(missingAutofillCover(`${clearClass} ${coverInput}`)).toHaveLength(1);
    expect(missingAutofillCover(`${clearClass} ${coverClass}`)).toEqual([]);
    expect(missingAutofillCover('.ui-input:focus-visible { box-shadow: none; }')).toHaveLength(1);
  });

  const cleared = (selector: string) =>
    missingAutofillCover(`${selector}:focus-visible { box-shadow: none; }`);

  test('autofill cover: input and textarea tags and .ui-input are fields', () => {
    for (const selector of [
      'input',
      'INPUT',
      'textarea.big',
      "input[type='text']",
      '.form > textarea',
      '.form input + .hint',
      ':is(input, textarea)',
      '.form :is(.a, input[required])',
      '.ui-input',
      'label.ui-input[data-wide]',
    ]) {
      expect(cleared(selector), selector).toHaveLength(1);
    }
  });

  test('autofill cover: names that only contain the word are not fields', () => {
    for (const selector of [
      '.input',
      '.input-wrapper',
      '.my-textarea',
      '#input',
      '.ui-input-group',
      '.x-ui-input',
      'app-input',
      'input-group',
      "[data-for='input']",
      "[title='.ui-input']",
    ]) {
      expect(cleared(selector), selector).toEqual([]);
    }
  });

  test('autofill cover: a selector with commas inside :is() keeps its own cover', () => {
    const cover =
      ':is(input, textarea):-webkit-autofill:focus-visible { box-shadow: 0 0 0 9rem red inset; }';
    expect(
      missingAutofillCover(`:is(input, textarea):focus-visible { box-shadow: none; } ${cover}`),
    ).toEqual([]);
  });

  // Regressions for the scanner itself: each of these slipped through before.
  test('scanner: an outline on :focus-within is flagged, :has(:focus-visible) is not', () => {
    expect(scanText('x.css', '.a:focus-within { outline: 2px solid red; }').outline).toHaveLength(
      1,
    );
    expect(
      scanText('x.css', '.a:has(input:focus-visible) { outline: 2px solid red; }').outline,
    ).toEqual([]);
  });

  test('scanner: only the focus that shows is judged, under a :focus-within ancestor too', () => {
    const outline = (selector: string) =>
      scanText('x.css', `${selector} { outline: 2px solid red; }`).outline;
    expect(outline('.a:focus-within .b:focus-visible')).toEqual([]);
    expect(outline('.a:focus-within .b')).toHaveLength(1);
    expect(outline('.a:focus:not(:focus-visible)')).toHaveLength(1);
  });

  test('scanner: upper case does not hide a violation', () => {
    expect(scanText('x.css', '.a:FOCUS { OUTLINE: 2px solid red; }').outline).toHaveLength(1);
    expect(scanText('x.css', '.a:Focus-Within { Outline: 2px solid red; }').outline).toHaveLength(
      1,
    );
    expect(scanText('x.css', '.a:focus { OUTLINE: NONE; }').outline).toEqual([]);
    expect(scanText('x.css', '.a:HOVER { color: red; }').hover).toHaveLength(1);
    expect(scanText('x.css', '@MEDIA (HOVER: HOVER) { .a:hover { color: red; } }').hover).toEqual(
      [],
    );
  });

  test('scanner: the focus ring token on a plain :focus selector is flagged', () => {
    expect(scanText('x.css', '.a:focus { box-shadow: var(--a-ring); }').outline).toHaveLength(1);
    expect(scanText('x.css', '.a:focus-visible { box-shadow: var(--a-ring); }').outline).toEqual(
      [],
    );
  });

  test('add-photo keeps a keyboard focus ring where :has() is unsupported', () => {
    const css = readFileSync(
      join(SRC, 'app/modules/training/body/photo-panel.css'),
      'utf8',
    ).replace(/\s+/g, ' ');
    expect(css).toMatch(
      /@supports not selector\(:has\(\*\)\) \{ \.add-photo input:focus-visible \{[^}]*opacity: 1;[^}]*outline: (?!none\b|0\b)[^;}]+;/,
    );
    expect(css).toMatch(
      /@supports not selector\(:has\(\*\)\) \{ \.add-photo input:focus-visible \{[^}]*color: transparent;/,
    );
    expect(css).toMatch(
      /\.add-photo input:focus-visible::file-selector-button \{ visibility: hidden;/,
    );
    const fallback = /outline: (?!none\b|0\b)[^;}]+;/;
    expect(fallback.test('outline: none;')).toBe(false);
    expect(fallback.test('outline: 0;')).toBe(false);
  });

  test('import button keeps a keyboard focus ring where :has() is unsupported', () => {
    const css = readFileSync(join(SRC, 'app/modules/videos/video-inbox.page.css'), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(
      /@supports not selector\(:has\(\*\)\) \{ \.import-btn input:focus-visible \{[^}]*outline: (?!none\b|0\b)[^;}]+;/,
    );
  });

  // Firefox keeps a file input at its own width under `inset: 0` with `width: auto`, so the size must be explicit.
  test('import button fallback input is sized to the whole button', () => {
    const css = readFileSync(join(SRC, 'app/modules/videos/video-inbox.page.css'), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    const rule = css.match(
      /@supports not selector\(:has\(\*\)\) \{ \.import-btn input:focus-visible \{([^}]*)\}/,
    )?.[1];
    expect(rule).toContain(' width: 100%;');
    expect(rule).toContain(' height: 100%;');
  });

  for (const file of ['measurements-sheet.css', 'profile-sheet.css']) {
    test(`${file} keeps a keyboard focus ring where :has() is unsupported`, () => {
      const css = readFileSync(join(SRC, 'app/modules/training/body', file), 'utf8').replace(
        /\s+/g,
        ' ',
      );
      expect(css).toMatch(
        /@supports not selector\(:has\(\*\)\) \{ \.choice input:focus-visible \{[^}]*outline: (?!none\b|0\b)[^;}]+;/,
      );
    });
  }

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
