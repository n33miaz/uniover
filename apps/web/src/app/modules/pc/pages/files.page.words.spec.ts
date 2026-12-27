import type { PcPlaceRow } from '../data/pc-files-manager';
import { fileSize } from '../data/pc-files-trouble';
import { conflictHeading, wordsOf } from './files.page.words';

const row = (name: string, size: number): PcPlaceRow => ({
  id: name,
  name,
  kind: 'file',
  size,
  modifiedAt: '',
  onPc: true,
});
const file = (name: string, size: number) => new File([new Uint8Array(size)], name);

describe('wordsOf', () => {
  it('names the only item that goes to the recycle bin', () => {
    expect(wordsOf({ kind: 'recycle', rows: [row('a.txt', 3)] })).toEqual({
      heading: 'Mandar 1 item para a Lixeira do PC?',
      text: 'a.txt',
      yes: 'Mandar',
    });
  });

  it('counts the items that go to the recycle bin', () => {
    expect(wordsOf({ kind: 'recycle', rows: [row('a.txt', 3), row('b.txt', 4)] })).toEqual({
      heading: 'Mandar 2 itens para a Lixeira do PC?',
      text: 'Dá para restaurar pela Lixeira, no PC.',
      yes: 'Mandar',
    });
  });

  it.each([
    [['Fotos'], 'Mover Fotos para Backup?'],
    [['Fotos', 'a.txt'], 'Mover 2 itens para Backup?'],
  ])('asks before a folder moves (%j)', (names, heading) => {
    expect(wordsOf({ kind: 'move-folder', names, to: 'Backup' })).toEqual({
      heading,
      text: 'Uma pasta vai com tudo o que há nela.',
      yes: 'Mover',
    });
  });

  it('adds up what comes to the phone', () => {
    expect(wordsOf({ kind: 'bring', rows: [row('a.txt', 3000), row('b.txt', 4000)] })).toEqual({
      heading: 'Trazer 2 Arquivos para o Celular?',
      text: `São ${fileSize(7000)} no total.`,
      yes: 'Trazer',
    });
  });

  it('adds up what goes to the PC', () => {
    expect(wordsOf({ kind: 'send', files: [file('a.txt', 3000), file('b.txt', 4000)] })).toEqual({
      heading: 'Enviar 2 Arquivos ao PC?',
      text: `São ${fileSize(7000)} no total.`,
      yes: 'Enviar',
    });
  });

  it('has no words without a question, or for a conflict', () => {
    const none = { heading: '', text: '', yes: '' };
    expect(wordsOf(null)).toEqual(none);
    expect(wordsOf({ kind: 'conflict', names: ['a.txt'], replace: true })).toEqual(none);
  });
});

describe('conflictHeading', () => {
  it('names the only item that already exists', () => {
    expect(conflictHeading(['a.txt'])).toBe('Já existe a.txt aqui.');
  });

  it('does not list several items', () => {
    expect(conflictHeading(['a.txt', 'b.txt'])).toBe('Já existem itens com esses nomes aqui.');
  });
});
