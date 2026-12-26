import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcFiles } from '../data/pc-files';
import type { PcChangeWorking } from '../data/pc-files-changes';
import { type PcItemsClipboard, type PcPlaceRow, PcFilesManager } from '../data/pc-files-manager';
import { createFakePcFiles } from '../data/pc-files-test-kit';
import type { PcFolderTrouble } from '../data/pc-files-trouble';
import { PcFilesBar } from './files-bar';

const LOST = 'Sem conexão com o PC. Continua quando ela voltar.';

function createFakeManager() {
  const working = signal<PcChangeWorking | null>(null);
  return {
    problem: signal<string | null>(null),
    trouble: signal<PcFolderTrouble | null>(null),
    rows: signal<readonly PcPlaceRow[] | null>([]),
    lost: signal(false),
    working,
    busy: computed(() => working() !== null),
    selection: signal<ReadonlySet<string> | null>(null),
    selected: signal<readonly PcPlaceRow[]>([]),
    clipboard: signal<PcItemsClipboard | null>(null),
    pasteBlock: signal<string | null>(null),
    retry: vi.fn(),
    cancelChange: vi.fn(),
    endSelection: vi.fn(),
    take: vi.fn(),
    drop: vi.fn(),
    paste: vi.fn(() => Promise.resolve()),
    bring: vi.fn(),
    recycle: vi.fn(),
  };
}

const row = (name: string, more: Partial<PcPlaceRow> = {}): PcPlaceRow => ({
  id: name,
  name,
  kind: 'file',
  size: 1,
  modifiedAt: '2026-01-01T00:00:00Z',
  onPc: true,
  ...more,
});

const change = (more: Partial<PcChangeWorking> = {}): PcChangeWorking => ({
  kind: 'copy',
  count: 1,
  waiting: null,
  cancelling: false,
  cancelFailed: false,
  ...more,
});

const held = (kind: 'copy' | 'move', names: readonly string[]): PcItemsClipboard => ({
  kind,
  names,
  folders: [],
  from: { root: 'docs', path: [] },
});

describe('PcFilesBar', () => {
  let manager: ReturnType<typeof createFakeManager>;
  let files: ReturnType<typeof createFakePcFiles>;
  let fixture: ReturnType<typeof TestBed.createComponent<PcFilesBar>>;
  let root: HTMLElement;
  let renaming: ReturnType<typeof vi.fn<() => void>>;

  const tidy = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
  const text = (selector: string) => tidy(root.querySelector(selector));
  const said = () => text('p.ui-visually-hidden[role="status"]');
  const bar = () => root.querySelector('section.bar');
  const button = (action: string) =>
    root.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
  const actions = () =>
    [...root.querySelectorAll<HTMLButtonElement>('.actions button')].map(
      (each) => each.dataset['action'],
    );
  const draw = () => fixture.detectChanges();
  const click = (action: string) => {
    button(action)!.click();
    draw();
  };
  const select = (...rows: PcPlaceRow[]) => {
    manager.selection.set(new Set(rows.map(({ id }) => id)));
    manager.selected.set(rows);
    draw();
  };

  beforeEach(() => {
    manager = createFakeManager();
    files = createFakePcFiles();
    TestBed.configureTestingModule({
      providers: [
        { provide: PcFilesManager, useValue: manager },
        { provide: PcFiles, useValue: files },
      ],
    });
    fixture = TestBed.createComponent(PcFilesBar);
    renaming = vi.fn<() => void>();
    fixture.componentInstance.renaming.subscribe(renaming);
    root = fixture.nativeElement;
    draw();
  });
  afterEach(() => fixture.destroy());

  it('is only an empty status line while there is nothing to say', () => {
    expect(bar()).toBeNull();
    expect(said()).toBe('');
    expect(root.querySelectorAll('[role="status"]')).toHaveLength(1);
  });

  it('writes the long actions short, and says them whole', () => {
    select(row('a.txt'));
    for (const [action, short, whole] of [
      ['bring', 'Trazer', 'Trazer para o Celular'],
      ['recycle', 'Lixeira', 'Mandar para a Lixeira'],
    ]) {
      expect(tidy(button(action))).toBe(short);
      expect(button(action)!.getAttribute('aria-label')).toBe(whole);
    }
  });

  it('tells a problem until it is dismissed', () => {
    manager.problem.set('Não deu.');
    draw();
    expect(text('[role="alert"] span')).toBe('Não deu.');
    click('dismiss');
    expect(manager.problem()).toBeNull();
    expect(bar()).toBeNull();
  });

  it('offers to try again when a list on show has trouble', () => {
    manager.trouble.set({ kind: 'refused', reason: null, text: 'A lista falhou.' });
    draw();
    expect(text('[role="alert"] span')).toBe('A lista falhou.');
    root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    expect(manager.retry).toHaveBeenCalledOnce();
  });

  it('leaves the trouble to the page when there is no list', () => {
    manager.rows.set(null);
    manager.trouble.set({ kind: 'refused', reason: null, text: 'A lista falhou.' });
    draw();
    expect(bar()).toBeNull();
  });

  it('tells a lost connection, ahead of anything else in the status line', () => {
    manager.lost.set(true);
    manager.working.set(change());
    draw();
    expect(text('[data-state="lost"]')).toBe(LOST);
    expect(said()).toBe(LOST);
  });

  it.each([
    ['folder', 1, 'Criando a pasta…'],
    ['rename', 1, 'Mudando o nome…'],
    ['copy', 1, 'Copiando 1 item…'],
    ['copy', 0, 'Copiando 0 itens…'],
    ['move', 2, 'Movendo 2 itens…'],
    ['recycle', 1, 'Mandando 1 item para a Lixeira…'],
  ] as const)('says what the PC is doing (%s, %i)', (kind, count, line) => {
    manager.working.set(change({ kind, count }));
    draw();
    expect(text('[data-state="working"] b')).toBe(line);
    expect(said()).toBe(line);
    expect(root.querySelector('[data-state="working"] small')).toBeNull();
  });

  it.each([
    [{ waiting: 'owner' }, 'Aceite no PC para continuar.'],
    [{ waiting: 'connection' }, LOST],
    [{ waiting: 'pc' }, 'O PC ainda está trabalhando.'],
    [{ cancelling: true, waiting: 'owner' }, 'Cancelando…'],
    [{ cancelling: true, cancelFailed: true }, 'Não deu para cancelar. Tente de novo.'],
  ] as const)('says why the change waits (%o)', (state, why) => {
    manager.working.set(change(state));
    draw();
    expect(text('[data-state="working"] small')).toBe(why);
  });

  it('cancels a change once, and not while it is already cancelling', () => {
    manager.working.set(change());
    draw();
    click('cancel-change');
    expect(manager.cancelChange).toHaveBeenCalledOnce();
    manager.working.set(change({ cancelling: true }));
    draw();
    expect(button('cancel-change')!.disabled).toBe(true);
    click('cancel-change');
    expect(manager.cancelChange).toHaveBeenCalledOnce();
  });

  it('shows a transfer on the way, with nothing to dismiss yet', () => {
    files.notice.set('Enviado.');
    files.progress.set({ name: 'a.txt', percent: 10, position: 1, total: 2, cut: false });
    draw();
    expect(root.querySelector('app-pc-files-moving [role="progressbar"]')).not.toBeNull();
    expect(button('seen')).toBeNull();
  });

  it.each([
    ['a notice', () => files.notice.set('Enviado.')],
    ['a failure', () => files.failures.set(['a.txt: falhou'])],
    ['a closed door', () => files.told.set({ kind: 'closed', text: 'Fechado.' })],
  ])('lets the person dismiss how a transfer ended with %s', (_, end) => {
    end();
    draw();
    click('seen');
    expect(files.clear).toHaveBeenCalledOnce();
  });

  it('keeps a file ready to be saved, with nothing to dismiss', () => {
    files.ready.set([new File(['a'], 'a.txt')]);
    draw();
    expect(button('save')).not.toBeNull();
    expect(button('seen')).toBeNull();
  });

  it('does not tell what only the next transfer would run into', () => {
    files.door.set({ kind: 'closed', text: 'Fechado.' });
    draw();
    expect(bar()).toBeNull();
  });

  it('offers no action on an empty selection, only to end it', () => {
    select();
    expect(said()).toBe('Nenhum item selecionado');
    expect(actions()).toEqual([]);
    click('end-selection');
    expect(manager.endSelection).toHaveBeenCalledOnce();
  });

  it('offers every action for one file, and runs each on the selection', () => {
    const only = row('a.txt');
    select(only);
    expect(said()).toBe('1 item selecionado');
    expect(actions()).toEqual(['copy', 'move', 'rename', 'bring', 'recycle']);
    for (const action of actions()) click(action!);
    expect(manager.take.mock.calls).toEqual([['copy'], ['move']]);
    expect(renaming).toHaveBeenCalledOnce();
    expect(manager.bring).toHaveBeenCalledWith([only]);
    expect(manager.recycle).toHaveBeenCalledWith([only]);
  });

  it('counts several items, which cannot be renamed together', () => {
    select(row('a.txt'), row('b.txt'));
    expect(said()).toBe('2 itens selecionados');
    expect(actions()).toEqual(['copy', 'move', 'bring', 'recycle']);
  });

  it.each([
    ['a folder', { kind: 'folder' }],
    ['a published root', { kind: 'root' }],
    ['a file only in the cloud', { onPc: false }],
  ] as const)('does not bring a selection that holds %s', (_, more) => {
    select(row('a.txt'), row('other', more));
    expect(button('bring')).toBeNull();
  });

  it('holds back rename and recycle while the PC works', () => {
    select(row('a.txt'));
    manager.working.set(change());
    draw();
    expect(button('rename')!.disabled).toBe(true);
    expect(button('recycle')!.disabled).toBe(true);
    expect(button('copy')!.disabled).toBe(false);
    expect(button('move')!.disabled).toBe(false);
    expect(said()).toBe('Copiando 1 item…');
  });

  it.each([
    ['copy', ['a.txt'], 'Copiar a.txt'],
    ['move', ['a.txt'], 'Mover a.txt'],
    ['copy', ['a', 'b'], 'Copiar 2 itens'],
    ['move', ['a', 'b', 'c'], 'Mover 3 itens'],
  ] as const)('says what is carried (%s %o)', (kind, names, line) => {
    manager.clipboard.set(held(kind, names));
    draw();
    expect(text('section p b')).toBe(line);
    expect(said()).toBe(line);
  });

  it('pastes or drops what is carried', () => {
    manager.clipboard.set(held('copy', ['a.txt']));
    draw();
    expect(button('paste')!.disabled).toBe(false);
    expect(button('paste')!.hasAttribute('aria-describedby')).toBe(false);
    click('paste');
    expect(manager.paste).toHaveBeenCalledOnce();
    click('drop');
    expect(manager.drop).toHaveBeenCalledOnce();
  });

  it('says why it cannot paste here, and ties the reason to the button', () => {
    manager.clipboard.set(held('move', ['a.txt']));
    manager.pasteBlock.set('Os itens já estão nesta pasta.');
    draw();
    expect(button('paste')!.disabled).toBe(true);
    expect(button('paste')!.getAttribute('aria-describedby')).toBe('pc-files-paste-why');
    expect(text('#pc-files-paste-why')).toBe('Os itens já estão nesta pasta.');
  });

  it('does not paste while the PC works', () => {
    manager.clipboard.set(held('copy', ['a.txt']));
    manager.working.set(change());
    draw();
    expect(button('paste')!.disabled).toBe(true);
    expect(button('drop')!.disabled).toBe(false);
  });

  it('gives the status line to the selection before what is carried', () => {
    manager.clipboard.set(held('copy', ['a.txt']));
    select(row('b.txt'));
    expect(said()).toBe('1 item selecionado');
  });
});
