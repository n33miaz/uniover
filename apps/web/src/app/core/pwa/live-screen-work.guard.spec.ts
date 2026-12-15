/// <reference types="node" />
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * Guard for the document-level safety net (`LiveScreenWork`): an edited field outside a `<form>` counts as live work until it
 * leaves the page (only a submit resets its starting value). A field that stays on screen and is not work (a filter, a
 * control whose text already went out) would hold every update for as long as the screen is open. Every such field needs a
 * decision: `data-live-work="off"` on it or on an ancestor in the same template, or an entry in `COUNTS_AS_WORK` below.
 */

/**
 * Templates whose editable fields outside a `<form>` deliberately count as live work: what is typed there is lost on a
 * reload until it is saved or sent. The number is how many such fields the template has.
 */
const COUNTS_AS_WORK: Readonly<Record<string, { fields: number; reason: string }>> = {
  'core/auth/auth-field.html': { fields: 1, reason: 'sign-in and account fields, not yet sent' },
  'modules/pc/pages/clipboard.page.ts': {
    fields: 1,
    reason: 'text for the PC clipboard, emptied once sent',
  },
  'modules/shopping/shopping-details.page.html': {
    fields: 1,
    reason: 'file picked for import, cleared once read',
  },
  'modules/training/body/energy-panel.ts': { fields: 1, reason: 'daily goal not yet saved' },
  'modules/training/body/measurements-sheet.ts': {
    fields: 3,
    reason: 'measurements not yet saved',
  },
  'modules/training/body/photo-panel.ts': {
    fields: 1,
    reason: 'photo picked, cleared once uploaded',
  },
  'modules/training/body/profile-sheet.ts': { fields: 2, reason: 'profile not yet saved' },
  'modules/training/body/assessments/assessment-import.page.ts': {
    fields: 9,
    reason: 'imported assessment under review, not yet saved',
  },
  'modules/training/body/weight/weight-sheet.ts': {
    fields: 2,
    reason: 'weight entry not yet saved',
  },
  'modules/training/exercises/detail/detail.page.html': {
    fields: 1,
    reason: 'load step not yet saved',
  },
  'modules/training/foods/food-diary.page.ts': { fields: 14, reason: 'diary entry not yet saved' },
  'modules/training/progress/goals/goal-sheet.ts': { fields: 1, reason: 'goal not yet saved' },
  'modules/training/today/routine-picker-sheet.ts': {
    fields: 4,
    reason: 'routine choice not yet saved',
  },
  'modules/training/today/set-fields.ts': { fields: 1, reason: 'set note not yet saved' },
  'modules/training/today/stepper.ts': { fields: 1, reason: 'set value not yet saved' },
  'modules/tv/livre/ui/livre-background-tab.html': {
    fields: 1,
    reason: 'image picked, cleared once uploaded',
  },
  'modules/tv/ui/power-sheet.html': { fields: 1, reason: 'power schedule not yet saved' },
  'modules/tv/ui/tv-add-flow.html': { fields: 2, reason: 'pairing code and name not yet sent' },
  'modules/tv/ui/tv-switcher.html': { fields: 1, reason: 'TV name not yet saved' },
  'modules/videos/video-inbox.page.html': {
    fields: 4,
    reason: 'import file, decisions text and per-item choices not yet saved',
  },
};

/** The input types `LiveScreenWork` counts (plus a bound or missing type, which may be one of them). */
const COUNTED_INPUT_TYPES = new Set([
  '',
  'text',
  'email',
  'password',
  'tel',
  'url',
  'number',
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
  'file',
]);
const VOID_ELEMENTS = new Set([
  'input',
  'br',
  'img',
  'hr',
  'meta',
  'link',
  'source',
  'col',
  'wbr',
  'area',
  'embed',
  'track',
]);
const TAG = /<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;

function hasAttribute(attrs: string, name: string): boolean {
  return new RegExp(`(?:^|\\s)${name}(?:\\s|=|/|$)`).test(attrs);
}

function isCountedField(name: string, attrs: string): boolean {
  if (name === 'textarea' || name === 'select') return true;
  if (name === 'input') {
    const literal = /(?:^|\s)type="([^"]*)"/.exec(attrs);
    const type = literal ? literal[1] : '';
    return COUNTED_INPUT_TYPES.has(type) && !attrs.includes('searchbox');
  }
  return /(?:^|\s)contenteditable(?!="false")/.test(attrs);
}

/** The editable fields of a template that are outside a `<form>` and carry no `data-live-work` decision. */
function undecidedFields(template: string): string[] {
  const html = template.replace(/<!--[\s\S]*?-->/g, '');
  const stack: { name: string; attrs: string }[] = [];
  const found: string[] = [];
  for (const match of html.matchAll(TAG)) {
    const [, closing, rawName, attrs] = match;
    const name = rawName.toLowerCase();
    if (closing) {
      while (stack.length > 0 && stack.pop()?.name !== name);
      continue;
    }
    if (isCountedField(name, attrs) && !hasAttribute(attrs, 'readonly')) {
      const inForm = stack.some((open) => open.name === 'form');
      const decided = [{ attrs }, ...stack].some((open) => open.attrs.includes('data-live-work'));
      if (!inForm && !decided)
        found.push(`<${name} ${attrs.trim().split(/\s+/).slice(0, 3).join(' ')}>`);
    }
    if (!VOID_ELEMENTS.has(name) && !attrs.trimEnd().endsWith('/')) stack.push({ name, attrs });
  }
  return found;
}

function templatesUnder(root: string): Map<string, string> {
  const templates = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.html'))
        templates.set(relative(root, path).replaceAll('\\', '/'), readFileSync(path, 'utf8'));
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
        const inline = Array.from(
          readFileSync(path, 'utf8').matchAll(/template:\s*`([\s\S]*?)`/g),
          (match) => match[1] as string,
        );
        if (inline.length > 0)
          templates.set(relative(root, path).replaceAll('\\', '/'), inline.join('\n'));
      }
    }
  };
  walk(root);
  return templates;
}

describe('every editable field that stays on screen has a live-work decision', () => {
  it('finds a field outside a form, and skips forms, opted-out regions, read-only fields and filters', () => {
    expect(undecidedFields('<div><textarea #a></textarea></div>')).toHaveLength(1);
    expect(undecidedFields('<input type="date" />')).toHaveLength(1);
    expect(undecidedFields('<form><input /><select></select></form>')).toEqual([]);
    expect(undecidedFields('<div data-live-work="off"><input /></div>')).toEqual([]);
    expect(undecidedFields(`<select [attr.data-live-work]="'off'"></select>`)).toEqual([]);
    expect(
      undecidedFields('<input readonly /><input type="search" /><input type="checkbox" />'),
    ).toEqual([]);
    expect(undecidedFields('<input role="searchbox" />')).toEqual([]);
  });

  it('matches the reviewed list of fields that count as work', () => {
    const root = resolve(process.cwd(), 'src/app');
    const undecided: Record<string, string[]> = {};
    for (const [file, template] of templatesUnder(root)) {
      const fields = undecidedFields(template);
      if (fields.length > 0) undecided[file] = fields;
    }
    const counts = Object.fromEntries(
      Object.entries(undecided).map(([file, fields]) => [file, fields.length]),
    );
    const decided = Object.fromEntries(
      Object.entries(COUNTS_AS_WORK).map(([file, decision]) => [file, decision.fields]),
    );
    // A new field outside a form: mark it `data-live-work="off"` if it is not work (a filter, text already sent), or add
    // it to `COUNTS_AS_WORK` with the reason it is.
    expect(counts, JSON.stringify(undecided, null, 2)).toEqual(decided);
  });
});
