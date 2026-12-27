import { PC_INBOX, type PcFilesFolder, type PcFilesRoot } from './pc-files-api';
import {
  failureLine,
  itemOf,
  progressOf,
  reset,
  sentTo,
  type Item,
  type Run,
} from './pc-files-run';

const folder = (...path: string[]): PcFilesFolder => ({ root: 'docs', path });
const ROOTS = [{ id: 'docs', label: 'Documentos' }] as PcFilesRoot[];

function runOf(items: Item[], index = 0): Run {
  return {
    items,
    index,
    abort: new AbortController(),
    account: null,
    pc: null,
    link: null,
    session: false,
    sent: [],
  };
}

describe('the items of a run', () => {
  it('begin with nothing done and an identifier of their own', () => {
    const one = itemOf('a.txt', 10, PC_INBOX, null);
    const other = itemOf('a.txt', 10, PC_INBOX, null);
    expect(one).toMatchObject({ done: 0, begun: false, received: [], source: null });
    expect(one.id).not.toBe(other.id);
  });

  it('go back to the first byte with the same identifier', () => {
    const item = itemOf('a.txt', 10, PC_INBOX, null);
    const { id } = item;
    item.done = 4;
    item.begun = true;
    item.received.push(new Blob(['abcd']));
    reset(item);
    expect(item).toMatchObject({ id, done: 0, begun: true, received: [] });
  });

  it('tell the name and the reason of a failure', () => {
    expect(failureLine('a.txt', 'motivo.')).toBe('a.txt: motivo.');
  });
});

describe('progressOf', () => {
  it('tells the file on the way, rounding the percentage down', () => {
    const items = [itemOf('a.txt', 1, PC_INBOX, null), itemOf('b.txt', 3, PC_INBOX, null)];
    items[1].done = 2;
    expect(progressOf(runOf(items, 1), true)).toEqual({
      name: 'b.txt',
      percent: 66,
      position: 2,
      total: 2,
      cut: true,
    });
  });

  it('is at zero for an empty file', () => {
    expect(progressOf(runOf([itemOf('a.txt', 0, PC_INBOX, null)]), false).percent).toBe(0);
  });

  it('follows what the phone wrote once it tells', () => {
    const item = itemOf('a.txt', 10, PC_INBOX, null);
    item.done = 10;
    item.saved = 0;
    expect(progressOf(runOf([item]), false)).toMatchObject({ name: 'Salvando a.txt', percent: 0 });
  });
});

describe('sentTo', () => {
  it.each<[string, PcFilesFolder[], string]>([
    ['the received files', [PC_INBOX, PC_INBOX], 'Enviado para Downloads > uniover.'],
    ['the last name of a folder', [folder('a', 'b')], 'Enviado para b.'],
    ['the label of a root', [folder()], 'Enviado para Documentos.'],
    ['only the PC when the folders differ', [folder('a'), folder('b')], 'Enviado para o PC.'],
  ])('names %s', (_, folders, text) => {
    expect(sentTo(folders, ROOTS)).toBe(text);
  });

  it('leaves the name empty while the roots are not known', () => {
    expect(sentTo([folder()], null)).toBe('Enviado para .');
  });
});
