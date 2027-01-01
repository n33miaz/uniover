import { CANCELLED, type PcFailure } from '../data/pc-failure';
import {
  PC_TEXT_ERASE_CHUNK,
  type PcKey,
  type PcModifier,
  type PcTextEdit,
} from '../data/pc-types';
import {
  LiveTyper,
  MAX_TEXT,
  type PasteKeys,
  RATE_RETRY_MS,
  editRequests,
  textSteps,
} from './live-typing';
import {
  PADDING_CHAR,
  PASTE_TYPED_MAX,
  diffText,
  fieldDiff,
  fieldState,
  isLongPaste,
  mergeDiff,
} from './live-typing-diff';

describe('diffText', () => {
  it('typing at the end only adds', () => {
    expect(diffText('ab', 'abc')).toEqual({ erase: 0, insert: 'c' });
    expect(diffText('', 'olá')).toEqual({ erase: 0, insert: 'olá' });
  });

  it('deleting at the end only erases', () => {
    expect(diffText('abc', 'ab')).toEqual({ erase: 1, insert: '' });
    expect(diffText('abc', '')).toEqual({ erase: 3, insert: '' });
  });

  it('a replaced word erases the changed tail and types the new one', () => {
    expect(diffText('hello wrld', 'hello world')).toEqual({ erase: 3, insert: 'orld' });
    expect(diffText('abc', 'xyz')).toEqual({ erase: 3, insert: 'xyz' });
  });

  it('an edit in the middle erases from there and retypes the rest', () => {
    expect(diffText('abcd', 'abXcd')).toEqual({ erase: 2, insert: 'Xcd' });
  });

  it('an equal text is no change', () => {
    expect(diffText('same', 'same')).toEqual({ erase: 0, insert: '' });
  });

  it('counts code points: an emoji is one, never two halves', () => {
    expect(diffText('a😀', 'a')).toEqual({ erase: 1, insert: '' });
    expect(diffText('a', 'a😀😀')).toEqual({ erase: 0, insert: '😀😀' });
    expect(diffText('😀a', '😁a')).toEqual({ erase: 2, insert: '😁a' });
  });
});

describe('fieldDiff', () => {
  const pad = PADDING_CHAR.repeat(6);

  it('splits the field into typed text and padding', () => {
    expect(fieldState(pad + 'ab')).toEqual({ typed: 'ab', padding: 6 });
    expect(fieldState('a' + pad + 'b')).toEqual({ typed: 'ab', padding: 6 });
    expect(fieldState('')).toEqual({ typed: '', padding: 0 });
  });

  it('typing is a diff of the typed text only: the padding never travels as text', () => {
    const { diff } = fieldDiff(fieldState(pad), pad + 'a');
    expect(diff).toEqual({ erase: 0, insert: 'a' });
    // Digitar antes do preenchimento (o cursor no começo do campo) dá o mesmo texto.
    expect(fieldDiff(fieldState(pad), 'a' + pad).diff).toEqual({ erase: 0, insert: 'a' });
  });

  it('erasing padding alone is one Backspace per character gone (Backspace on an empty field)', () => {
    expect(fieldDiff(fieldState(pad), pad.slice(1)).diff).toEqual({ erase: 1, insert: '' });
    expect(fieldDiff(fieldState(pad), '').diff).toEqual({ erase: 6, insert: '' });
  });

  it('when the typed text changes too, only that change counts (select all and type over)', () => {
    expect(fieldDiff(fieldState(pad + 'ab'), 'c').diff).toEqual({ erase: 2, insert: 'c' });
    expect(fieldDiff(fieldState(pad), 'c').diff).toEqual({ erase: 0, insert: 'c' });
  });

  it('more padding (the field was refilled) is no change', () => {
    expect(fieldDiff(fieldState(pad.slice(2)), pad).diff).toEqual({ erase: 0, insert: '' });
  });
});

describe('mergeDiff', () => {
  it('two appends become one', () => {
    expect(mergeDiff({ erase: 0, insert: 'ab' }, { erase: 0, insert: 'c' })).toEqual({
      erase: 0,
      insert: 'abc',
    });
  });

  it('what the second erases of the first never goes out', () => {
    expect(mergeDiff({ erase: 0, insert: 'abc' }, { erase: 2, insert: 'x' })).toEqual({
      erase: 0,
      insert: 'ax',
    });
  });

  it('what the second erases beyond the first is erased in the PC', () => {
    expect(mergeDiff({ erase: 1, insert: 'ab' }, { erase: 5, insert: 'z' })).toEqual({
      erase: 4,
      insert: 'z',
    });
  });

  it('works by code points', () => {
    expect(mergeDiff({ erase: 0, insert: 'a😀' }, { erase: 1, insert: 'b' })).toEqual({
      erase: 0,
      insert: 'ab',
    });
  });
});

describe('textSteps', () => {
  it('plain text is one step', () => {
    expect(textSteps('olá, mundo')).toEqual([{ kind: 'text', text: 'olá, mundo' }]);
    expect(textSteps('')).toEqual([]);
  });

  it('Enter and Tab are keys, never text, and the text around them keeps its place', () => {
    expect(textSteps('a\nb\tc')).toEqual([
      { kind: 'text', text: 'a' },
      { kind: 'key', key: 'ENTER' },
      { kind: 'text', text: 'b' },
      { kind: 'key', key: 'TAB' },
      { kind: 'text', text: 'c' },
    ]);
  });

  it('a Windows line break is a single Enter', () => {
    expect(textSteps('a\r\nb')).toEqual([
      { kind: 'text', text: 'a' },
      { kind: 'key', key: 'ENTER' },
      { kind: 'text', text: 'b' },
    ]);
  });

  it('drops the other control characters', () => {
    expect(textSteps('a\u0000b\u001bc')).toEqual([{ kind: 'text', text: 'abc' }]);
  });

  it('cuts a long text at the contract limit, in code points', () => {
    const steps = textSteps('😀'.repeat(MAX_TEXT + 50));
    expect(steps).toHaveLength(2);
    expect(Array.from((steps[0] as { text: string }).text)).toHaveLength(MAX_TEXT);
    expect(Array.from((steps[1] as { text: string }).text)).toHaveLength(50);
  });
});

describe('LiveTyper', () => {
  interface Call {
    readonly what: 'key' | 'text';
    readonly value: string;
    readonly modifiers?: readonly PcModifier[];
    resolve(failure?: PcFailure | null): void;
  }

  let calls: Call[];
  let failures: PcFailure[];
  let dropped: boolean[];
  let idles: number;
  let typer: LiveTyper;

  const FAILED: PcFailure = { kind: 'timeout', message: 'O PC não respondeu a tempo.' };
  /** Deixa as continuações dos pedidos já respondidos rodarem. */
  const flush = async () => {
    for (let round = 0; round < 6; round++) await Promise.resolve();
  };
  /** Responde, sem falha, ao pedido mais antigo em voo. */
  const answer = async (failure: PcFailure | null = null) => {
    calls.shift()!.resolve(failure);
    await flush();
  };
  const sent = () => calls.map((call) => `${call.what}:${call.value}`);

  beforeEach(() => {
    calls = [];
    failures = [];
    dropped = [];
    idles = 0;
    typer = new LiveTyper(
      {
        key: (key: PcKey, modifiers: readonly PcModifier[]) =>
          new Promise((resolve) =>
            calls.push({ what: 'key', value: key, modifiers, resolve: (f = null) => resolve(f) }),
          ),
        text: (text: string) =>
          new Promise((resolve) =>
            calls.push({ what: 'text', value: text, resolve: (f = null) => resolve(f) }),
          ),
      },
      {
        failed: (failure, _kind, droppedEdits) => {
          failures.push(failure);
          dropped.push(droppedEdits);
        },
        idle: () => idles++,
      },
    );
  });

  it('sends the first change at once, one request in flight', () => {
    typer.edit({ erase: 0, insert: 'a' });
    expect(sent()).toEqual(['text:a']);
    expect(typer.pending).toBe(1);
  });

  it('joins what is typed while a request is in flight into one request', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    typer.edit({ erase: 0, insert: 'b' });
    typer.edit({ erase: 0, insert: 'c' });
    typer.edit({ erase: 0, insert: 'd' });
    expect(sent()).toEqual(['text:a']);
    expect(typer.pending).toBe(2);
    await answer();
    expect(sent()).toEqual(['text:bcd']);
    await answer();
    expect(typer.pending).toBe(0);
    expect(idles).toBe(1);
  });

  it('what is erased before it went out never goes out', async () => {
    typer.edit({ erase: 0, insert: 'x' });
    typer.edit({ erase: 0, insert: 'ab' });
    typer.edit({ erase: 2, insert: '' });
    await answer();
    // "ab" foi digitado e apagado antes de sair: nada mais a enviar.
    expect(sent()).toEqual([]);
    expect(idles).toBe(1);
  });

  it('erasing is one Backspace key per code point, in order, before the new text', async () => {
    typer.edit({ erase: 2, insert: 'xy' });
    expect(sent()).toEqual(['key:BACKSPACE']);
    await answer();
    expect(sent()).toEqual(['key:BACKSPACE']);
    await answer();
    expect(sent()).toEqual(['text:xy']);
  });

  it('a key never passes ahead of the text typed before it', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    typer.edit({ erase: 0, insert: 'bc' });
    typer.key('ENTER');
    typer.edit({ erase: 0, insert: 'd' });
    expect(sent()).toEqual(['text:a']);
    await answer();
    expect(sent()).toEqual(['text:bc']);
    await answer();
    expect(sent()).toEqual(['key:ENTER']);
    await answer();
    expect(sent()).toEqual(['text:d']);
  });

  it('keys keep their modifiers', () => {
    typer.key('C', ['CTRL']);
    expect(calls[0].modifiers).toEqual(['CTRL']);
  });

  it('a line break typed or pasted goes as the Enter key, not as text', async () => {
    typer.edit({ erase: 0, insert: 'a\nb' });
    expect(sent()).toEqual(['text:a']);
    await answer();
    expect(sent()).toEqual(['key:ENTER']);
    await answer();
    expect(sent()).toEqual(['text:b']);
  });

  it('a failure drops what was waiting, tells the screen once, and the next change works', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    typer.edit({ erase: 0, insert: 'b' });
    typer.key('ENTER');
    await answer(FAILED);
    expect(failures).toEqual([FAILED]);
    expect(sent()).toEqual([]);
    expect(typer.pending).toBe(0);

    typer.edit({ erase: 0, insert: 'z' });
    expect(sent()).toEqual(['text:z']);
  });

  it('a failure in the middle of erasing stops the erasing', async () => {
    typer.edit({ erase: 3, insert: 'x' });
    await answer();
    await answer(FAILED);
    expect(failures).toHaveLength(1);
    expect(sent()).toEqual([]);
  });

  it('clear throws away what has not gone out and the one in flight ends quietly', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    typer.edit({ erase: 0, insert: 'b' });
    typer.clear();
    expect(typer.pending).toBe(1);
    await answer();
    expect(sent()).toEqual([]);
    expect(failures).toEqual([]);
    expect(typer.pending).toBe(0);
  });

  it('counts what is waiting for the key repeat to hold back', () => {
    typer.key('BACKSPACE');
    typer.key('BACKSPACE');
    typer.key('BACKSPACE');
    expect(typer.pending).toBe(3);
  });

  it('discardKeys drops only the waiting keys it names and keeps the text and the other keys', async () => {
    typer.key('BACKSPACE');
    typer.key('BACKSPACE');
    typer.edit({ erase: 0, insert: 'a' });
    typer.key('ENTER');
    typer.discardKeys(['BACKSPACE']);
    // O que já saiu termina sozinho.
    expect(sent()).toEqual(['key:BACKSPACE']);
    await answer();
    expect(sent()).toEqual(['text:a']);
    await answer();
    expect(sent()).toEqual(['key:ENTER']);
  });

  it('clear in the middle of an edit stops the erasing and the text that was left', async () => {
    typer.edit({ erase: 2, insert: 'a' });
    typer.clear();
    await answer();
    expect(sent()).toEqual([]);

    typer.edit({ erase: 0, insert: 'a\nb' });
    typer.clear();
    await answer();
    expect(sent()).toEqual([]);
    expect(failures).toEqual([]);
  });

  it('an edit or a paste that changes nothing sends nothing', () => {
    typer.edit({ erase: 0, insert: '' });
    typer.paste({ erase: 0, insert: '' });
    expect(sent()).toEqual([]);
    expect(typer.pending).toBe(0);
  });
});

describe('LiveTyper: discarded edits and a queue that goes on', () => {
  const FAILED: PcFailure = { kind: 'timeout', message: 'Tempo.' };
  let pending: { what: string; resolve: (failure?: PcFailure | null) => void }[];
  let reported: { kind: string; droppedEdits: boolean }[];
  let typer: LiveTyper;
  const flush = async () => {
    for (let round = 0; round < 8; round++) await Promise.resolve();
  };
  const answer = async (failure: PcFailure | null = null) => {
    pending.shift()!.resolve(failure);
    await flush();
  };

  beforeEach(() => {
    pending = [];
    reported = [];
    typer = new LiveTyper(
      {
        key: (key) =>
          new Promise((resolve) =>
            pending.push({ what: 'key:' + key, resolve: (f = null) => resolve(f) }),
          ),
        text: (text) =>
          new Promise((resolve) =>
            pending.push({ what: 'text:' + text, resolve: (f = null) => resolve(f) }),
          ),
      },
      {
        failed: (_failure, kind, droppedEdits) => reported.push({ kind, droppedEdits }),
        idle: () => undefined,
      },
    );
  });

  it('a key that fails with a typed text waiting behind it says the text was dropped', async () => {
    typer.key('ENTER');
    typer.edit({ erase: 0, insert: 'abc' });
    await answer(FAILED);
    expect(reported).toEqual([{ kind: 'key', droppedEdits: true }]);
    expect(pending).toEqual([]);
  });

  it('a key that fails with only keys behind it drops no text', async () => {
    typer.key('ENTER');
    typer.key('TAB');
    await answer(FAILED);
    expect(reported).toEqual([{ kind: 'key', droppedEdits: false }]);
  });

  it('an edit that fails with another edit behind it says it too', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    typer.key('ENTER');
    typer.edit({ erase: 0, insert: 'b' });
    await answer(FAILED);
    expect(reported).toEqual([{ kind: 'edit', droppedEdits: true }]);
  });

  it('after clear() with a step in flight, what is asked next is not stuck behind it', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    typer.clear();
    typer.edit({ erase: 0, insert: 'b' });
    expect(pending.map((step) => step.what)).toEqual(['text:a']);
    await answer();
    // O passo em voo terminou; o que veio depois do clear() sai sem esperar outro toque.
    expect(pending.map((step) => step.what)).toEqual(['text:b']);
    await answer();
    expect(typer.pending).toBe(0);
  });

  it('a failure of the step cleared in flight is not reported', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    typer.clear();
    await answer(FAILED);
    expect(reported).toEqual([]);
  });
});

describe('editRequests', () => {
  it('a burst typed at the end is one request', () => {
    expect(editRequests({ erase: 0, insert: 'olá' })).toEqual([{ text: 'olá' }]);
  });

  it('a replaced word is one request: erase, then type', () => {
    expect(editRequests({ erase: 3, insert: 'casa' })).toEqual([{ erase: 3, text: 'casa' }]);
  });

  it('only erasing is one request with no text', () => {
    expect(editRequests({ erase: 5, insert: '' })).toEqual([{ erase: 5 }]);
  });

  it('a final Enter or Tab goes in the same request, after the text', () => {
    expect(editRequests({ erase: 2, insert: 'ok\n' })).toEqual([
      { erase: 2, text: 'ok', key: 'ENTER' },
    ]);
    expect(editRequests({ erase: 0, insert: 'a\t' })).toEqual([{ text: 'a', key: 'TAB' }]);
  });

  it('a line break alone is a request that only presses the key (and keeps the erase)', () => {
    expect(editRequests({ erase: 0, insert: '\n' })).toEqual([{ key: 'ENTER' }]);
    expect(editRequests({ erase: 4, insert: '\n' })).toEqual([{ erase: 4, key: 'ENTER' }]);
  });

  it('text after a key starts a new request: the key is always the last thing a request does', () => {
    expect(editRequests({ erase: 1, insert: 'a\nb' })).toEqual([
      { erase: 1, text: 'a', key: 'ENTER' },
      { text: 'b' },
    ]);
    expect(editRequests({ erase: 0, insert: 'a\n\nb\tc' })).toEqual([
      { text: 'a', key: 'ENTER' },
      { key: 'ENTER' },
      { text: 'b', key: 'TAB' },
      { text: 'c' },
    ]);
  });

  it('a Windows line break is a single Enter', () => {
    expect(editRequests({ erase: 0, insert: 'a\r\nb' })).toEqual([
      { text: 'a', key: 'ENTER' },
      { text: 'b' },
    ]);
  });

  it('a text longer than the contract limit goes in several requests, in order', () => {
    const text = 'x'.repeat(MAX_TEXT + 30);
    expect(editRequests({ erase: 2, insert: text })).toEqual([
      { erase: 2, text: 'x'.repeat(MAX_TEXT) },
      { text: 'x'.repeat(30) },
    ]);
  });

  it('an erase beyond the chunk goes in blocks, and what is left goes with the text', () => {
    expect(editRequests({ erase: PC_TEXT_ERASE_CHUNK * 2 + 7, insert: 'z' })).toEqual([
      { erase: PC_TEXT_ERASE_CHUNK },
      { erase: PC_TEXT_ERASE_CHUNK },
      { erase: 7, text: 'z' },
    ]);
    expect(editRequests({ erase: PC_TEXT_ERASE_CHUNK, insert: '' })).toEqual([
      { erase: PC_TEXT_ERASE_CHUNK },
    ]);
  });

  it('never asks for more than the contract allows in one request', () => {
    for (const erase of [1, 79, 80, 81, 160, 161, 500]) {
      for (const request of editRequests({ erase, insert: 'a\nb' })) {
        expect(request.erase ?? 0).toBeLessThanOrEqual(PC_TEXT_ERASE_CHUNK);
        expect(request.text?.length ?? 0).toBeLessThanOrEqual(MAX_TEXT);
      }
    }
  });

  it('the control characters other than Enter and Tab never travel', () => {
    expect(editRequests({ erase: 0, insert: 'a\u0007b\u0000' })).toEqual([{ text: 'ab' }]);
  });

  it('no change is no request', () => {
    expect(editRequests({ erase: 0, insert: '' })).toEqual([]);
  });

  it('an emoji counts as one character: the erase is by code point', () => {
    expect(editRequests({ erase: 1, insert: '😀' })).toEqual([{ erase: 1, text: '😀' }]);
  });
});

describe('LiveTyper on a PC that understands pc.text.v2', () => {
  interface Call {
    readonly what: 'key' | 'text' | 'edit';
    readonly value: string;
    resolve(failure?: PcFailure | null): void;
  }

  let calls: Call[];
  let failures: PcFailure[];
  let supported: boolean;
  let typer: LiveTyper;

  const FAILED: PcFailure = { kind: 'timeout', message: 'O PC não respondeu a tempo.' };
  const flush = async () => {
    for (let round = 0; round < 6; round++) await Promise.resolve();
  };
  const answer = async (failure: PcFailure | null = null) => {
    calls.shift()!.resolve(failure);
    await flush();
  };
  const sent = () => calls.map((call) => `${call.what}:${call.value}`);

  beforeEach(() => {
    calls = [];
    failures = [];
    supported = true;
    typer = new LiveTyper(
      {
        key: (key: PcKey) =>
          new Promise((resolve) =>
            calls.push({ what: 'key', value: key, resolve: (f = null) => resolve(f) }),
          ),
        text: (text: string) =>
          new Promise((resolve) =>
            calls.push({ what: 'text', value: text, resolve: (f = null) => resolve(f) }),
          ),
        edit: (edit: PcTextEdit) =>
          new Promise((resolve) =>
            calls.push({
              what: 'edit',
              value: JSON.stringify(edit),
              resolve: (f = null) => resolve(f),
            }),
          ),
        canEdit: () => supported,
      },
      { failed: (failure) => failures.push(failure), idle: () => undefined },
    );
  });

  it('erase and new text are ONE request, not one per erased character', () => {
    typer.edit({ erase: 4, insert: 'casa' });
    expect(sent()).toEqual(['edit:{"erase":4,"text":"casa"}']);
  });

  it('a burst typed while a request is in flight costs one request, not one per letter', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    typer.edit({ erase: 0, insert: 'b' });
    typer.edit({ erase: 0, insert: 'c' });
    typer.edit({ erase: 1, insert: 'd' });
    expect(sent()).toEqual(['edit:{"text":"a"}']);
    await answer();
    // O "b", o "c" e o apagar do "c" com o "d" juntaram numa diferença só: digita "bd".
    expect(sent()).toEqual(['edit:{"text":"bd"}']);
    await answer();
    expect(calls).toHaveLength(0);
  });

  it('a final Enter goes in the same request as the text before it', () => {
    typer.edit({ erase: 0, insert: 'ok\n' });
    expect(sent()).toEqual(['edit:{"text":"ok","key":"ENTER"}']);
  });

  it('text after a line break goes in the next request, in order', async () => {
    typer.edit({ erase: 0, insert: 'a\nb' });
    expect(sent()).toEqual(['edit:{"text":"a","key":"ENTER"}']);
    await answer();
    expect(sent()).toEqual(['edit:{"text":"b"}']);
  });

  it('a key never passes ahead of the edit typed before it', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    typer.edit({ erase: 2, insert: 'bc' });
    typer.key('ENTER');
    expect(sent()).toEqual(['edit:{"text":"a"}']);
    await answer();
    expect(sent()).toEqual(['edit:{"erase":2,"text":"bc"}']);
    await answer();
    expect(sent()).toEqual(['key:ENTER']);
  });

  it('a failure drops what was waiting, as with the request per key', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    typer.edit({ erase: 0, insert: 'b' });
    await answer(FAILED);
    expect(failures).toEqual([FAILED]);
    expect(calls).toHaveLength(0);
  });

  it('a failure in the middle of a long erase stops the rest of it', async () => {
    typer.edit({ erase: 200, insert: 'x' });
    expect(sent()).toEqual([`edit:{"erase":${PC_TEXT_ERASE_CHUNK}}`]);
    await answer(FAILED);
    expect(calls).toHaveLength(0);
    expect(failures).toEqual([FAILED]);
  });

  it('clear in the middle of a long erase stops the rest of it without a failure', async () => {
    typer.edit({ erase: 200, insert: 'x' });
    typer.clear();
    await answer();
    expect(calls).toHaveLength(0);
    expect(failures).toEqual([]);
  });

  it('a long erase goes in blocks, one after the other', async () => {
    typer.edit({ erase: PC_TEXT_ERASE_CHUNK + 5, insert: 'x' });
    expect(sent()).toEqual([`edit:{"erase":${PC_TEXT_ERASE_CHUNK}}`]);
    await answer();
    expect(sent()).toEqual(['edit:{"erase":5,"text":"x"}']);
  });

  it('on a PC that does not understand it, each erase is a Backspace key and the text goes as before', async () => {
    supported = false;
    typer.edit({ erase: 2, insert: 'xy' });
    expect(sent()).toEqual(['key:BACKSPACE']);
    await answer();
    await answer();
    expect(sent()).toEqual(['text:xy']);
  });

  it('follows the PC: the answer to "supported" is read at each request', async () => {
    typer.edit({ erase: 0, insert: 'a' });
    expect(sent()).toEqual(['edit:{"text":"a"}']);
    supported = false;
    typer.edit({ erase: 1, insert: 'b' });
    await answer();
    expect(sent()).toEqual(['key:BACKSPACE']);
  });
});

describe('LiveTyper: an edit refused for its pace is not left half done', () => {
  const RATE: PcFailure = { kind: 'rate-limited', message: 'Muitos comandos seguidos.' };
  const FAILED: PcFailure = { kind: 'timeout', message: 'O PC não respondeu a tempo.' };

  function lab(answers: (PcFailure | null)[]) {
    const sent: string[] = [];
    const failures: PcFailure[] = [];
    const pauses: number[] = [];
    let settled = Promise.resolve();
    const typer = new LiveTyper(
      {
        key: () => Promise.resolve(null),
        text: () => Promise.resolve(null),
        edit: (edit: PcTextEdit) => {
          sent.push(JSON.stringify(edit));
          return Promise.resolve(answers.shift() ?? null);
        },
        canEdit: () => true,
      },
      { failed: (failure) => failures.push(failure), idle: () => undefined },
      (ms) => {
        pauses.push(ms);
        settled = Promise.resolve();
        return settled;
      },
    );
    const flush = async () => {
      for (let round = 0; round < 40; round++) await Promise.resolve();
    };
    return { typer, sent, failures, pauses, flush };
  }

  it('120 erased and new text: the second request refused for its pace is sent again, and all goes through', async () => {
    const { typer, sent, failures, pauses, flush } = lab([null, RATE, null]);
    typer.edit({ erase: 120, insert: 'ok' });
    await flush();
    expect(sent).toEqual([
      `{"erase":${PC_TEXT_ERASE_CHUNK}}`,
      `{"erase":${120 - PC_TEXT_ERASE_CHUNK},"text":"ok"}`,
      `{"erase":${120 - PC_TEXT_ERASE_CHUNK},"text":"ok"}`,
    ]);
    expect(pauses).toEqual([RATE_RETRY_MS[0]]);
    expect(failures).toEqual([]);
  });

  it('keeps trying with growing waits and gives up after the last, telling the screen once', async () => {
    const { typer, sent, failures, pauses, flush } = lab([RATE, RATE, RATE, RATE, RATE]);
    typer.edit({ erase: 3, insert: 'x' });
    await flush();
    expect(sent).toHaveLength(1 + RATE_RETRY_MS.length);
    expect(pauses).toEqual([...RATE_RETRY_MS]);
    expect(failures).toEqual([RATE]);
  });

  it('only a refusal for pace is repeated: any other failure may have been executed', async () => {
    const { typer, sent, failures, pauses, flush } = lab([FAILED]);
    typer.edit({ erase: 3, insert: 'x' });
    await flush();
    expect(sent).toHaveLength(1);
    expect(pauses).toEqual([]);
    expect(failures).toEqual([FAILED]);
  });

  it('a cleared queue ends the retries', async () => {
    const { typer, sent, flush } = lab([RATE, null]);
    typer.edit({ erase: 3, insert: 'x' });
    typer.clear();
    await flush();
    expect(sent).toHaveLength(1);
  });
});

describe('LiveTyper: the waits cover an empty key bucket', () => {
  /** O balde de teclas do agente, com o relógio andando só quando o app espera. */
  class FakeBucket {
    tokens: number;
    now = 0;
    constructor(
      private readonly rate: number,
      private readonly burst: number,
      empty = false,
    ) {
      this.tokens = empty ? 0 : burst;
    }
    advance(ms: number) {
      this.now += ms;
      this.tokens = Math.min(this.burst, this.tokens + (ms / 1000) * this.rate);
    }
    take(cost: number): PcFailure | null {
      if (this.tokens < cost) return { kind: 'rate-limited', message: 'Muitos comandos seguidos.' };
      this.tokens -= cost;
      return null;
    }
  }

  function lab(bucket: FakeBucket) {
    const done: string[] = [];
    const failures: PcFailure[] = [];
    const typer = new LiveTyper(
      {
        key: (_key, _modifiers, options) => Promise.resolve(bucket.take(options?.repeat ?? 1)),
        text: () => Promise.resolve(null),
        edit: (edit: PcTextEdit) => {
          const failure = bucket.take((edit.erase ?? 0) + (edit.key ? 1 : 0));
          if (!failure) done.push(JSON.stringify(edit));
          return Promise.resolve(failure);
        },
        canEdit: () => true,
      },
      { failed: (failure) => failures.push(failure), idle: () => undefined },
      (ms) => {
        bucket.advance(ms);
        return Promise.resolve();
      },
    );
    const flush = async () => {
      for (let round = 0; round < 80; round++) await Promise.resolve();
    };
    return { typer, done, failures, flush };
  }

  it('the waits add up to 3.5 s: enough for the heaviest request to refill from empty', () => {
    expect(RATE_RETRY_MS.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(3_500);
  });

  it('a bucket emptied by held Backspaces (repeat) and then a big edit: the edit gets through, all of it, in order', async () => {
    const bucket = new FakeBucket(100, 250);
    const { typer, done, failures, flush } = lab(bucket);
    for (let n = 0; n < 5; n++) typer.key('BACKSPACE', [], { repeat: 50 }); // 250 apertos: balde vazio
    await flush();
    expect(bucket.tokens).toBeLessThan(1);
    typer.edit({ erase: 200, insert: 'fim\n' });
    await flush();
    expect(failures).toEqual([]);
    expect(done).toEqual([
      `{"erase":${PC_TEXT_ERASE_CHUNK}}`,
      `{"erase":${PC_TEXT_ERASE_CHUNK}}`,
      `{"erase":${200 - 2 * PC_TEXT_ERASE_CHUNK},"text":"fim","key":"ENTER"}`,
    ]);
  });

  it('a slower refill (40 per second) from empty: the largest request the app sends still gets through', async () => {
    // Com 40 por segundo o pedido de 81 apertos espera o que um de 201 esperaria no balde de 100: uns 2 s.
    const bucket = new FakeBucket(40, 250, true);
    const { typer, done, failures, flush } = lab(bucket);
    typer.edit({ erase: PC_TEXT_ERASE_CHUNK, insert: 'x\n' }); // 81 apertos a 40 por segundo: 2 s
    await flush();
    expect(failures).toEqual([]);
    expect(done).toHaveLength(1);
    expect(bucket.now).toBeGreaterThan(1_750);
    expect(bucket.now).toBeLessThanOrEqual(3_500);
  });
});

describe('LiveTyper: a long text pasted with many lines, to a PC that takes lines in the text', () => {
  // Uma lista de pedidos colada do chat: linhas do Windows (CRLF), marcadores, tabulação, acentos e emoji.
  const LINE = '- pedido {n}: conferir (o) "campo"; ação — ok 😀\r\n\tdetalhe {n}\r\n';
  const PASTED = Array.from({ length: 60 }, (_, n) => LINE.replaceAll('{n}', String(n))).join('');
  const EXPECTED = PASTED.replaceAll('\r\n', '\n');
  const RATE: PcFailure = { kind: 'rate-limited', message: 'Muitos comandos seguidos.' };
  const LOST: PcFailure = { kind: 'timeout', message: 'O PC não respondeu a tempo.' };

  function lab(answers: (PcFailure | null)[] = []) {
    const sent: PcTextEdit[] = [];
    const keys: string[] = [];
    const failures: PcFailure[] = [];
    const typer = new LiveTyper(
      {
        key: (key) => {
          keys.push(key);
          return Promise.resolve(null);
        },
        text: () => Promise.resolve(null),
        edit: (edit: PcTextEdit) => {
          sent.push(edit);
          return Promise.resolve(answers.shift() ?? null);
        },
        canEdit: () => true,
        canEditLines: () => true,
      },
      { failed: (failure) => failures.push(failure), idle: () => undefined },
      () => Promise.resolve(),
    );
    const flush = async () => {
      for (let round = 0; round < 400; round++) await Promise.resolve();
    };
    return { typer, sent, keys, failures, flush };
  }

  it('the paste is long, with many lines', () => {
    expect(EXPECTED.length).toBeGreaterThan(3_000);
    expect(EXPECTED.split('\n').length).toBeGreaterThan(100);
  });

  it('goes as text, in order, once: no Enter or Tab key, no request over the limits', async () => {
    const { typer, sent, keys, failures, flush } = lab();
    typer.edit({ erase: 0, insert: PASTED });
    await flush();
    expect(failures).toEqual([]);
    expect(keys).toEqual([]);
    expect(sent.every((edit) => edit.key === undefined)).toBe(true);
    expect(sent.map((edit) => edit.text).join('')).toBe(EXPECTED);
    for (const edit of sent) {
      const points = Array.from(edit.text ?? '');
      expect(points.length).toBeLessThanOrEqual(MAX_TEXT);
      const presses = (edit.erase ?? 0) + points.filter((c) => c === '\n' || c === '\t').length;
      expect(presses).toBeLessThanOrEqual(PC_TEXT_ERASE_CHUNK);
    }
    // Poucos pedidos: o texto cheio de linhas não vira um pedido por linha.
    expect(sent.length).toBeLessThan(EXPECTED.split('\n').length / 2);
  });

  it('a request refused for its pace is sent again once and nothing is typed twice', async () => {
    const { typer, sent, failures, flush } = lab([null, RATE, null]);
    typer.edit({ erase: 0, insert: PASTED });
    await flush();
    expect(failures).toEqual([]);
    expect(sent[1]).toEqual(sent[2]);
    const delivered = [sent[0], ...sent.slice(2)];
    expect(delivered.map((edit) => edit.text).join('')).toBe(EXPECTED);
  });

  it('a failure in the middle stops there: what went out is never sent again', async () => {
    const { typer, sent, failures, flush } = lab([null, null, LOST]);
    typer.edit({ erase: 0, insert: PASTED });
    await flush();
    expect(failures).toEqual([LOST]);
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((edit) => edit.text)).size).toBe(3);
    expect(EXPECTED.startsWith(sent.map((edit) => edit.text).join(''))).toBe(true);
  });

  it('a big erase before the paste is cut like before and the text carries the rest of it', () => {
    const requests = editRequests({ erase: 120, insert: 'a\nb' }, true);
    expect(requests).toEqual([{ erase: PC_TEXT_ERASE_CHUNK }, { erase: 40, text: 'a\nb' }]);
  });

  it('without the capability the line breaks are Enter keys of the older request, as always', () => {
    expect(editRequests({ erase: 0, insert: 'a\r\nb' })).toEqual([
      { text: 'a', key: 'ENTER' },
      { text: 'b' },
    ]);
  });
});

describe('isLongPaste', () => {
  it('a long text or one with a line break is a paste; a word or a short phrase is not', () => {
    expect(isLongPaste('a'.repeat(41))).toBe(true);
    expect(isLongPaste('um\ndois')).toBe(true);
    expect(isLongPaste('a'.repeat(40))).toBe(false);
    expect(isLongPaste('palavra ')).toBe(false);
    // Em pontos de código: 40 emojis não passam do limite.
    expect(isLongPaste('😀'.repeat(40))).toBe(false);
  });
});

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
