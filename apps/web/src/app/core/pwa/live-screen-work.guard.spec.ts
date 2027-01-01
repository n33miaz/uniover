/// <reference types="node" />
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * Guard for the document-level safety net (`LiveScreenWork`): an edited field outside a `<form>` counts as live work until it
 * leaves the page or gets back to its starting value (a submit does not reset it: the screen may have refused the text). A field that stays on screen and is not work (a filter, a
 * control whose text already went out) would hold every update for as long as the screen is open. Every such field needs a
 * decision: `data-live-work="off"` on it or on an ancestor in the same template, or an entry in `COUNTS_AS_WORK` below.
 */

/**
 * Templates whose editable fields outside a `<form>` deliberately count as live work: what is typed there is lost on a
 * reload until it is saved or sent. `fields` names each of them (see `identify`), in template order.
 */
const COUNTS_AS_WORK: Readonly<Record<string, { fields: readonly string[]; reason: string }>> = {
  'core/auth/auth-field.html': {
    fields: ['input [attr.id]=fieldId()'],
    reason: 'sign-in and account fields, not yet sent',
  },
  'modules/family/family-length.ts': {
    fields: ['select id=family-length', 'select id=family-hours', 'input id=family-date'],
    reason: 'length of the access not yet sent',
  },
  'modules/pc/pages/clipboard.page.ts': {
    fields: ['textarea i18n-aria-label=@@pc.clipboard.write-label'],
    reason: 'text for the PC clipboard, emptied once sent',
  },
  'modules/shopping/shopping-details.page.html': {
    fields: ['input #file'],
    reason: 'file picked for import, cleared once read',
  },
  'modules/training/body/energy-panel.ts': {
    fields: ['input id=body-daily-goal'],
    reason: 'daily goal not yet saved',
  },
  'modules/training/body/measurements-sheet.ts': {
    fields: ['input [id]=dateId', 'input [id]=fieldId(item.key)', 'input [id]=fatId'],
    reason: 'measurements not yet saved',
  },
  'modules/training/body/photo-panel.ts': {
    fields: ['input (change)=add($event)'],
    reason: 'photo picked, cleared once uploaded',
  },
  'modules/training/body/profile-sheet.ts': {
    fields: ['input [id]=heightId', 'input [id]=birthId'],
    reason: 'profile not yet saved',
  },
  'modules/training/body/assessments/assessment-import.page.ts': {
    fields: [
      'input id=assessment-file',
      "input [id]='type-' + candidate.key",
      "input [id]='value-' + candidate.key",
      "input [name]='unit-' + candidate.key",
      "select [id]='kind-' + candidate.key",
      "select [id]='side-' + candidate.key",
      "input [id]='method-' + candidate.key",
      "input [id]='source-' + candidate.key",
      "input [id]='field-' + candidate.key",
    ],
    reason: 'imported assessment under review, not yet saved',
  },
  'modules/training/body/weight/weight-sheet.ts': {
    fields: ['input [id]=weightId', 'input [id]=dateId'],
    reason: 'weight entry not yet saved',
  },
  'modules/training/exercises/detail/detail.page.html': {
    fields: ['input id=step-input'],
    reason: 'load step not yet saved',
  },
  'modules/training/foods/food-diary.page.ts': {
    fields: [
      'input id=quantity',
      'input id=own-name',
      'input id=own-brand',
      'input id=own-kcal',
      'input id=own-protein',
      'input id=own-carbs',
      'input id=own-fat',
      'input id=free-name',
      'input id=free-kcal',
      'input id=free-protein',
      'input id=free-carbs',
      'input id=free-fat',
      'input id=entry-time',
      'input id=entry-note',
    ],
    reason: 'diary entry not yet saved',
  },
  'modules/training/progress/goals/goal-sheet.ts': {
    fields: ['input [id]=inputId'],
    reason: 'goal not yet saved',
  },
  'modules/training/today/routine-picker-sheet.ts': {
    fields: ['input #goal', 'input #from', 'input #to', 'textarea #note'],
    reason: 'routine choice not yet saved',
  },
  'modules/training/today/set-fields.ts': {
    fields: ['textarea [id]=noteId'],
    reason: 'set note not yet saved',
  },
  'modules/training/today/stepper.ts': {
    fields: ['input #field'],
    reason: 'set value not yet saved',
  },
  'modules/tv/livre/ui/livre-background-tab.html': {
    fields: ['input (change)=pickPhoto($event)'],
    reason: 'image picked, cleared once uploaded',
  },
  'modules/tv/ui/tv-add-flow.html': {
    fields: ['input id=tv-add-nick'],
    reason: 'name not yet sent',
  },
  'modules/tv/ui/tv-code-boxes.ts': {
    fields: ['input [id]=fieldId()'],
    reason: 'pairing code not yet sent',
  },
  'modules/tv/ui/tv-switcher.html': {
    fields: ['input id=tv-switcher-name'],
    reason: 'TV name not yet saved',
  },
  'modules/videos/video-inbox.page.html': {
    fields: [
      'input (change)=importExport($event)',
      'textarea #text',
      'select #decision',
      'input #clips',
    ],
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
/** A comment (skipped, so a tag inside it never counts) or a tag, in document order. */
const TOKEN = /<!--[\s\S]*?(?:--!?>|$)|<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTRIBUTE = /([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;

type Attributes = ReadonlyMap<string, string>;

function parseAttributes(source: string): Attributes {
  return new Map(
    Array.from(source.matchAll(ATTRIBUTE), ([, name, double, single]) => [
      name,
      (double ?? single ?? '').replace(/\s+/g, ' ').trim(),
    ]),
  );
}

/**
 * The value an attribute has at runtime: the static one, or the literal of a binding (`[attr.x]="'off'"`). `null` when it is
 * absent, `undefined` when it is bound to an expression whose value the template does not tell.
 */
function knownValue(attrs: Attributes, name: string): string | null | undefined {
  const bound = attrs.get(`[attr.${name}]`) ?? attrs.get(`[${name}]`);
  if (bound !== undefined) return /^'([^']*)'$/.exec(bound)?.[1];
  return attrs.get(name) ?? null;
}

/** Same rules as the selectors of `LiveScreenWork`; a value the template does not tell counts. */
function isCountedField(name: string, attrs: Attributes): boolean {
  if (name === 'textarea' || name === 'select') return true;
  if (name === 'input') {
    const type = (knownValue(attrs, 'type') ?? '').toLowerCase();
    const search = (type === '' || type === 'text') && knownValue(attrs, 'role') === 'searchbox';
    return COUNTED_INPUT_TYPES.has(type) && !search;
  }
  const editable = knownValue(attrs, 'contenteditable');
  return editable !== null && editable !== 'false';
}

/** What names a field inside its template, best first; `#` is its template reference. */
const IDENTITY = [
  /^(?:id|\[id\]|\[attr\.id\])$/,
  /^(?:name|\[name\])$/,
  /^#/,
  /^i18n-aria-label$/,
  /^\((?:change|input)\)$/,
];

/** With none of them, every attribute is the name: changing the field asks for a new review. */
function identify(name: string, attrs: Attributes): string {
  const entries = Array.from(attrs, ([attr, value]) => (value ? `${attr}=${value}` : attr));
  const best = IDENTITY.map((pattern) =>
    entries.find((entry) => pattern.test(entry.split('=')[0])),
  ).find((entry) => entry !== undefined);
  return `${name} ${best ?? entries.join(' ')}`;
}

/** The editable fields of a template that are outside a `<form>` and carry no `data-live-work="off"`, by identity. */
function undecidedFields(template: string): string[] {
  const stack: { name: string; attrs: Attributes }[] = [];
  const found: string[] = [];
  for (const [, closing, rawName, source] of template.matchAll(TOKEN)) {
    if (rawName === undefined) continue;
    const name = rawName.toLowerCase();
    if (closing) {
      while (stack.length > 0 && stack.pop()?.name !== name);
      continue;
    }
    const attrs = parseAttributes(source);
    if (isCountedField(name, attrs) && !attrs.has('readonly')) {
      const inForm = stack.some((open) => open.name === 'form');
      const decided = [{ attrs }, ...stack].some(
        (open) => knownValue(open.attrs, 'data-live-work') === 'off',
      );
      if (!inForm && !decided) found.push(identify(name, attrs));
    }
    if (!VOID_ELEMENTS.has(name) && !source.trimEnd().endsWith('/')) stack.push({ name, attrs });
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

  it('takes only the exact search role, as the safety net does', () => {
    expect(undecidedFields(`<input [attr.role]="'searchbox'" />`)).toEqual([]);
    expect(undecidedFields('<input class="searchbox" />')).toHaveLength(1);
    expect(undecidedFields('<input role="searchbox-like" />')).toHaveLength(1);
    expect(undecidedFields('<input [attr.role]="role()" />')).toHaveLength(1);
    expect(undecidedFields('<input type="email" role="searchbox" />')).toHaveLength(1);
  });

  it('takes only an exact "off" as a decision, on the field or around it', () => {
    expect(undecidedFields('<input data-live-work="on" />')).toHaveLength(1);
    expect(undecidedFields('<input data-live-work />')).toHaveLength(1);
    expect(undecidedFields('<input [attr.data-live-work]="mode()" />')).toHaveLength(1);
    expect(undecidedFields('<input title="data-live-work" />')).toHaveLength(1);
    expect(undecidedFields('<div data-live-work="on"><input /></div>')).toHaveLength(1);
  });

  it('skips comments, whatever they hold, and reads what comes after them', () => {
    expect(undecidedFields('<!-- <input /> --><input id="a" />')).toEqual(['input id=a']);
    expect(undecidedFields('<!<!-- x -->-- <input id="a" />')).toEqual(['input id=a']);
    expect(undecidedFields('<!-- <form> --!><input id="a" />')).toEqual(['input id=a']);
    expect(undecidedFields('<!-- never closed <input />')).toEqual([]);
  });

  it('names each field, so one swapped for another does not pass as reviewed', () => {
    expect(undecidedFields('<input id="a" /><input [id]="b" /><textarea #c></textarea>')).toEqual([
      'input id=a',
      'input [id]=b',
      'textarea #c',
    ]);
  });

  it('matches the reviewed list of fields that count as work', () => {
    const root = resolve(process.cwd(), 'src/app');
    const undecided: Record<string, string[]> = {};
    for (const [file, template] of templatesUnder(root)) {
      const fields = undecidedFields(template);
      if (fields.length > 0) undecided[file] = fields;
    }
    const reviewed = Object.fromEntries(
      Object.entries(COUNTS_AS_WORK).map(([file, decision]) => [file, decision.fields]),
    );
    // A new field outside a form: mark it `data-live-work="off"` if it is not work (a filter, text already sent), or add
    // it to `COUNTS_AS_WORK` with the reason it is.
    expect(undecided).toEqual(reviewed);
  });
});
