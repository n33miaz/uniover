import { CANCELLED, type PcFailure } from '../data/pc-failure';
import type { PcTextEdit } from '../data/pc-types';
import { LiveTyper, MAX_TEXT, type PasteKeys } from './live-typing';
import { PASTE_TYPED_MAX } from './live-typing-diff';

describe('LiveTyper: a long paste goes through the PC clipboard in one go', () => {
  const TEXT = 'linha um do texto colado\r\nlinha dois, com acento e emoji 😀\tfim';
  const LOST: PcFailure = { kind: 'timeout', message: 'O PC não respondeu a tempo.' };

  function lab(
    options: {
      canPaste?: boolean;
      clipboard?: PcFailure | null;
      edit?: PcFailure | null;
      /** Edits that go well before `edit` is the answer. */
      editsBefore?: number;
      key?: PcFailure | null;
      keys?: PasteKeys;
    } = {},
  ) {
    const steps: string[] = [];
    const clipboardTexts: string[] = [];
    const failures: [PcFailure, string, boolean][] = [];
    const typer = new LiveTyper(
      {
        key: (key, modifiers) => {
          steps.push(`key:${[...modifiers, key].join('+')}`);
          return Promise.resolve(key === 'V' ? (options.key ?? null) : null);
        },
        text: () => Promise.resolve(null),
        edit: (edit: PcTextEdit) => {
          steps.push(`edit:${JSON.stringify(edit)}`);
          const well = steps.length <= (options.editsBefore ?? 0);
          return Promise.resolve(well ? null : (options.edit ?? null));
        },
        canEdit: () => true,
        canEditLines: () => true,
        clipboard: (text) => {
          clipboardTexts.push(text);
          steps.push('clipboard');
          return Promise.resolve(options.clipboard ?? null);
        },
        canPaste: () => options.canPaste ?? true,
        pasteKeys: () => options.keys ?? { key: 'V', modifiers: ['CTRL'] },
      },
      {
        failed: (failure, kind, dropped) => failures.push([failure, kind, dropped]),
        idle: () => undefined,
      },
      () => Promise.resolve(),
    );
    const flush = async () => {
      for (let round = 0; round < 100; round++) await Promise.resolve();
    };
    return { typer, steps, clipboardTexts, failures, flush };
  }

  it('writes the whole text to the clipboard and only then sends Ctrl+V', async () => {
    const { typer, steps, clipboardTexts, failures, flush } = lab();
    typer.paste({ erase: 0, insert: TEXT });
    await flush();
    expect(failures).toEqual([]);
    expect(clipboardTexts).toEqual([TEXT.replaceAll('\r\n', '\n')]);
    expect(steps).toEqual(['clipboard', 'key:CTRL+V']);
  });

  it('the paste keys are the ones of the PC', async () => {
    const { typer, steps, flush } = lab({ keys: { key: 'INSERT', modifiers: ['SHIFT'] } });
    typer.paste({ erase: 0, insert: TEXT });
    await flush();
    expect(steps).toEqual(['clipboard', 'key:SHIFT+INSERT']);
  });

  it('what the paste replaces is erased first, and the text typed before goes before it', async () => {
    const { typer, steps, flush } = lab();
    typer.edit({ erase: 0, insert: 'oi ' });
    typer.paste({ erase: 2, insert: TEXT });
    typer.edit({ erase: 0, insert: '!' });
    await flush();
    expect(steps).toEqual([
      'edit:{"text":"oi "}',
      'edit:{"erase":2}',
      'clipboard',
      'key:CTRL+V',
      'edit:{"text":"!"}',
    ]);
  });

  it('an erase that failed before the paste leaves the clipboard of the PC alone', async () => {
    const { typer, steps, failures, flush } = lab({ edit: LOST });
    typer.paste({ erase: 2, insert: TEXT });
    await flush();
    expect(steps).toEqual(['edit:{"erase":2}']);
    expect(failures).toEqual([[LOST, 'edit', false]]);
  });

  it('a paste cleared while the clipboard is written sends no paste keys and types nothing', async () => {
    const { typer, steps, failures, flush } = lab();
    typer.paste({ erase: 0, insert: TEXT });
    typer.clear();
    await flush();
    expect(steps).toEqual(['clipboard']);
    expect(failures).toEqual([]);
  });

  it('a clipboard that could not be written types the text the usual way', async () => {
    const { typer, steps, failures, flush } = lab({ clipboard: LOST });
    typer.paste({ erase: 0, insert: TEXT });
    await flush();
    expect(failures).toEqual([]);
    expect(steps[0]).toBe('clipboard');
    expect(steps.slice(1).every((step) => step.startsWith('edit:'))).toBe(true);
    expect(steps).not.toContain('key:CTRL+V');
  });

  it('without the clipboard on the PC it is typed in batches, as before', async () => {
    const { typer, steps, clipboardTexts, flush } = lab({ canPaste: false });
    typer.paste({ erase: 0, insert: TEXT });
    await flush();
    expect(clipboardTexts).toEqual([]);
    expect(steps.every((step) => step.startsWith('edit:'))).toBe(true);
  });

  it('a paste key that failed is a failed edit and drops what waited behind it', async () => {
    const { typer, failures, flush } = lab({ key: LOST });
    typer.paste({ erase: 0, insert: TEXT });
    typer.edit({ erase: 0, insert: 'x' });
    await flush();
    expect(failures).toEqual([[LOST, 'edit', true]]);
  });

  it('a paste asked by a button goes in the order of the line and tells how it ended', async () => {
    const { typer, steps, failures, flush } = lab();
    typer.edit({ erase: 0, insert: 'oi ' });
    const ended = typer.pasteText(TEXT);
    await flush();
    expect(steps).toEqual(['edit:{"text":"oi "}', 'clipboard', 'key:CTRL+V']);
    expect(await ended).toEqual({ failure: null, written: true, typed: false });
    expect(failures).toEqual([]);
  });

  it('a button paste that could not be written is not typed instead, and only its owner hears of it', async () => {
    const { typer, steps, failures, flush } = lab({ clipboard: LOST });
    const ended = typer.pasteText(TEXT);
    await flush();
    expect(steps).toEqual(['clipboard']);
    expect(await ended).toEqual({ failure: LOST, written: false, typed: false });
    expect(failures).toEqual([]);
  });

  it('a button paste whose keys failed says that the text is on the PC, and drops what waited', async () => {
    const { typer, steps, failures, flush } = lab({ key: LOST });
    const ended = typer.pasteText(TEXT);
    typer.edit({ erase: 0, insert: 'x' });
    await flush();
    expect(await ended).toEqual({ failure: LOST, written: true, typed: false });
    expect(steps).toEqual(['clipboard', 'key:CTRL+V']);
    expect(failures).toEqual([[LOST, 'edit', true]]);
  });

  it('a button paste always ends: the line cleared, or dropped by a failure before it', async () => {
    const cleared = lab();
    const running = cleared.typer.pasteText('um\num');
    const waiting = cleared.typer.pasteText('dois\ndois');
    cleared.typer.clear();
    await cleared.flush();
    expect((await running).failure?.kind).toBe('cancelled');
    expect(await waiting).toEqual({ failure: CANCELLED, written: false, typed: false });
    expect(cleared.steps).toEqual(['clipboard']);

    const dropped = lab({ key: LOST });
    dropped.typer.paste({ erase: 0, insert: TEXT });
    const behind = dropped.typer.pasteText('dois\ndois');
    await dropped.flush();
    expect(await behind).toEqual({ failure: CANCELLED, written: false, typed: false });
  });

  it('a button paste of one line is typed, and the clipboard of the PC is left alone', async () => {
    const { typer, steps, failures, flush } = lab();
    typer.edit({ erase: 0, insert: 'oi ' });
    const ended = typer.pasteText('uma linha só 😀');
    await flush();
    expect(steps).toEqual(['edit:{"text":"oi "}', 'edit:{"text":"uma linha só 😀"}']);
    expect(await ended).toEqual({ failure: null, written: false, typed: true });
    expect(failures).toEqual([]);
  });

  it('the longest typed paste goes in parts, and one more character goes by the clipboard', async () => {
    const limit = lab();
    const ended = limit.typer.pasteText('😀'.repeat(PASTE_TYPED_MAX));
    await limit.flush();
    expect((await ended).typed).toBe(true);
    expect(limit.steps).toHaveLength(PASTE_TYPED_MAX / MAX_TEXT);
    expect(limit.clipboardTexts).toEqual([]);

    const over = lab();
    void over.typer.pasteText('a'.repeat(PASTE_TYPED_MAX + 1));
    await over.flush();
    expect(over.steps).toEqual(['clipboard', 'key:CTRL+V']);
  });

  it('a button paste with a line break is typed only on a PC that cannot take it by the clipboard', async () => {
    const { typer, clipboardTexts, steps, flush } = lab({ canPaste: false });
    const ended = typer.pasteText('um\r\ndois');
    await flush();
    expect(clipboardTexts).toEqual([]);
    expect(steps).toEqual(['edit:{"text":"um\\ndois"}']);
    expect(await ended).toEqual({ failure: null, written: false, typed: true });
  });

  it('a typed paste that failed says whether a part of it had already gone', async () => {
    const first = lab({ edit: LOST });
    const none = first.typer.pasteText('curto');
    await first.flush();
    expect(await none).toEqual({ failure: LOST, written: false, typed: false });
    expect(first.failures).toEqual([]);

    const later = lab({ edit: LOST, editsBefore: 1 });
    const some = later.typer.pasteText('a'.repeat(MAX_TEXT + 1));
    await later.flush();
    expect(await some).toEqual({ failure: LOST, written: false, typed: true });
  });

  it('a typed paste cleared half way is not told as done', async () => {
    const { typer, steps, flush } = lab();
    const ended = typer.pasteText('a'.repeat(MAX_TEXT * 2));
    typer.clear();
    await flush();
    expect(steps).toHaveLength(1);
    expect((await ended).failure).toBe(CANCELLED);
  });
});
