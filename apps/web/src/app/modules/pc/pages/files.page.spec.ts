import { Component, type DestroyRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { PC_FILES_LIMITS, PcFiles } from '../data/pc-files';
import { PcFilesAccess, type PcFilesAccessState } from '../data/pc-files-access';
import { FILES_PAGE, PcFilesApi } from '../data/pc-files-api';
import { PcFilesManager, type PcPlaceRow } from '../data/pc-files-manager';
import {
  FakeFolders,
  createFakePcFiles,
  fileItem,
  folderItem,
  held,
  refusedBy,
} from '../data/pc-files-test-kit';
import { PcStore } from '../data/pc-store';
import { PC_FILES_CAPABILITY } from '../data/pc-types';
import { createFakePcStore } from '../pc-test-kit';
import { PcFilesLeave } from '../ui/pc-files-leave';
import { FilesPage } from './files.page';

@Component({ template: '' })
class Other {}

const ROW: PcPlaceRow = {
  id: 'b.txt',
  name: 'b.txt',
  kind: 'file',
  size: 4,
  modifiedAt: '',
  onPc: true,
};
const fails = (error: unknown) => () => Promise.reject(error);
const tidy = (element: Element | null | undefined) =>
  element?.textContent?.replace(/\s+/g, ' ').trim();

async function setup(
  options: { allowed?: boolean; capable?: boolean; access?: PcFilesAccessState } = {},
) {
  const access = signal<PcFilesAccessState | null>(options.access ?? null);
  const turnedOffHere = signal(false);
  const visit = vi.fn<(destroy: DestroyRef) => void>();
  const inUse = signal('pc-1');
  const turnOff = vi.fn<(pc: string | null) => Promise<void>>(async () => undefined);
  const pc = new FakeFolders();
  pc.items.set('docs', [folderItem('Fotos'), fileItem('a.txt', 3), fileItem('b.txt', 4)]);
  const files = createFakePcFiles();
  files.allowed.set(options.allowed ?? true);
  const store = createFakePcStore();
  store.capabilities.set(options.capable === false ? [] : [PC_FILES_CAPABILITY]);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: 'pc/arquivos', component: FilesPage },
        { path: '**', component: Other },
      ]),
      { provide: PcFilesApi, useValue: pc.api },
      {
        provide: PcFiles,
        useValue: {
          ...files,
          control: <T>(call: () => Promise<T>) => call(),
          readRoots: async () => (await pc.api.roots()).roots,
        },
      },
      { provide: PcStore, useValue: store },
      {
        provide: PcFilesAccess,
        useValue: { state: access, pc: inUse, turnOff, turnedOffHere, visit },
      },
      { provide: PcFilesLeave, useValue: {} },
      { provide: PcAvailability, useValue: { inUse: () => 'pc-1' } },
      { provide: ConnectivityService, useValue: { serverState: signal('ok') } },
      {
        provide: PC_FILES_LIMITS,
        useValue: {
          changeNames: 100,
          changeBytes: 60 * 1024,
          changeRetryMs: [0],
          lostRetryMs: [0],
          approvalPollMs: 0,
          approvalPolls: 1,
        },
      },
    ],
  });
  TestBed.inject(SessionState).setUser({
    id: 'person',
    email: 'person@example.com',
    displayName: 'p',
    role: 'owner',
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(FILES_PAGE);
  const root = harness.routeNativeElement!;
  const manager = TestBed.inject(PcFilesManager);
  const settled = async () => {
    await vi.waitFor(async () => {
      harness.detectChanges();
      await harness.fixture.whenStable();
      expect(manager.loading()).toBe(false);
      expect(manager.busy()).toBe(false);
    });
    harness.detectChanges();
  };
  const button = (text: string) => {
    const found = [...root.querySelectorAll<HTMLButtonElement>('button')].filter(
      (each) => tidy(each) === text || each.getAttribute('aria-label') === text,
    );
    return found.at(-1);
  };
  const press = async (text: string) => {
    const target = button(text);
    if (!target) throw new Error(`no button "${text}"`);
    target.click();
    await settled();
  };
  const row = (name: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button.ui-row')].find(
      (each) => tidy(each.querySelector('.name')) === name,
    )!;
  const tap = async (name: string) => {
    row(name).click();
    await settled();
  };
  const hold = async (name: string) => {
    row(name).dispatchEvent(new MouseEvent('contextmenu', { cancelable: true }));
    await settled();
  };
  const dialog = () => tidy(root.querySelector('dialog h2'));
  const alert = () => tidy(root.querySelector('[role="alert"]'));
  await settled();
  return {
    pc,
    access,
    turnedOffHere,
    visit,
    inUse,
    turnOff,
    store,
    files,
    manager,
    harness,
    root,
    button,
    press,
    row,
    tap,
    hold,
    dialog,
    alert,
    settled,
  };
}

type Page = Awaited<ReturnType<typeof setup>>;

describe('FilesPage', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.inject(PcFilesManager).reset();
    localStorage.clear();
  });

  it('starts at the folders the PC publishes, with nothing to select there', async () => {
    const { row, button, root } = await setup();
    expect(row('Documentos')).toBeDefined();
    expect(button('Selecionar')).toBeUndefined();
    expect(button('Ações da pasta')).toBeUndefined();
    expect(root.querySelector('[aria-current="page"]')?.textContent).toBe('PC');
  });

  it.each([
    [{ allowed: false }, 'Sua conta não tem permissão para arquivos.'],
    [{ capable: false }, 'Este PC ainda não troca arquivos.'],
  ])('asks nothing of a PC when nothing can come of it (%#)', async (options, text) => {
    const { pc, root } = await setup(options);
    expect(root.textContent).toContain(text);
    expect(pc.api.roots).not.toHaveBeenCalled();
  });

  it('a PC with the files turned off says so, and how to turn them on', async () => {
    const { root, pc } = await setup({ capable: false, access: { on: false, since: null } });
    expect(root.textContent).toContain('Ligue os arquivos no programa do PC.');
    expect(root.textContent).toContain('Arquivos pelo celular: desligado');
    expect(pc.api.roots).not.toHaveBeenCalled();
  });

  it('the folders leave as soon as the files are turned off', async () => {
    const { root, row, access, settled } = await setup({ access: { on: true, since: null } });
    expect(row('Documentos')).toBeDefined();
    access.set({ on: false, since: null });
    await settled();
    expect(row('Documentos')).toBeUndefined();
    expect(root.textContent).toContain('Ligue os arquivos no programa do PC.');
    expect(root.textContent).toContain('Os arquivos pelo celular estão desligados.');
    expect(root.textContent).not.toContain('ainda não troca arquivos');
    // On again at the PC: the page opens.
    access.set({ on: true, since: null });
    await settled();
    expect(row('Documentos')).toBeDefined();
  });

  it('says that they are off also while the PC that stopped offering them is read again', async () => {
    const { root, access, turnedOffHere, store, settled } = await setup({
      access: { on: false, since: null },
    });
    turnedOffHere.set(true);
    store.capabilities.set([]);
    access.set(null);
    await settled();
    expect(root.textContent).toContain('Os arquivos pelo celular estão desligados.');
    expect(root.textContent).not.toContain('ainda não troca arquivos');
  });

  it('asks whether the files are on each time it is entered', async () => {
    const { visit } = await setup();
    expect(visit).toHaveBeenCalledTimes(1);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/other');
    await router.navigateByUrl(FILES_PAGE);
    expect(visit).toHaveBeenCalledTimes(2);
  });

  it('opening a folder moves the focus to its place in the trail, which is a navigation', async () => {
    const { tap, root, press, row } = await setup();
    await tap('Documentos');
    expect(document.activeElement).toBe(root.querySelector('nav [aria-current="page"]'));
    expect(tidy(document.activeElement)).toBe('Documentos');
    await press('PC');
    await vi.waitFor(() => expect(document.activeElement).toBe(row('Documentos')));
  });

  it('a tap on a file shows its actions; the copy waits for a folder', async () => {
    const { tap, press, dialog, root, manager, button } = await setup();
    await tap('Documentos');
    await tap('a.txt');
    expect(dialog()).toBe('a.txt');
    expect([...root.querySelectorAll('dialog li')].map(tidy)).toEqual([
      'Trazer para o Celular',
      'Copiar',
      'Mover',
      'Renomear',
      'Mandar para a Lixeira',
    ]);
    await press('Copiar');
    expect(root.querySelector('dialog')).toBeNull();
    expect(manager.clipboard()).toMatchObject({ kind: 'copy', names: ['a.txt'] });
    expect(button('Colar Aqui')?.disabled).toBe(false);
    await tap('Fotos');
    expect(button('Colar Aqui')).toBeDefined();
    await press('Cancelar');
    expect(button('Colar Aqui')).toBeUndefined();
  });

  it('the bar offers what fits what is selected, and tells how many', async () => {
    const { tap, hold, button, root, press } = await setup();
    await tap('Documentos');
    await hold('a.txt');
    const said = () => tidy(root.querySelector('app-pc-files-bar [role="status"]'));
    expect(said()).toBe('1 item selecionado');
    for (const action of ['Copiar', 'Mover', 'Renomear', 'Trazer para o Celular'])
      expect(button(action)).toBeDefined();
    await tap('b.txt');
    expect(said()).toBe('2 itens selecionados');
    expect(button('Renomear')).toBeUndefined();
    expect(button('Trazer para o Celular')).toBeDefined();
    await tap('Fotos');
    expect(button('Trazer para o Celular')).toBeUndefined();
    await press('Cancelar');
    expect(button('Copiar')).toBeUndefined();
    await press('Selecionar');
    expect(said()).toBe('Nenhum item selecionado');
    expect(button('Copiar')).toBeUndefined();
  });

  it('asks before the Recycle Bin, and the focus stays in the list after it', async () => {
    const { pc, tap, hold, press, dialog, row } = await setup();
    await tap('Documentos');
    row('a.txt').focus();
    await hold('a.txt');
    await tap('b.txt');
    await press('Mandar para a Lixeira');
    expect(dialog()).toBe('Mandar 2 itens para a Lixeira do PC?');
    pc.changeAnswers.push(async () => void pc.items.set('docs', [folderItem('Fotos')]));
    await press('Mandar');
    expect(pc.changes[0]).toMatchObject({ kind: 'recycle', names: ['a.txt', 'b.txt'] });
    await vi.waitFor(() => expect(document.activeElement).toBe(row('Fotos')));
  });

  it('a name the PC refuses is told in the sheet, which keeps what was typed', async () => {
    const { pc, tap, press, root, dialog, settled } = await setup();
    await tap('Documentos');
    await press('Ações da pasta');
    await press('Nova Pasta');
    expect(dialog()).toBe('Nova Pasta');
    const field = root.querySelector<HTMLInputElement>('#pc-files-name')!;
    const create = async (name: string) => {
      field.value = name;
      field.dispatchEvent(new Event('input'));
      await settled();
      await press('Criar');
    };
    pc.changeAnswers.push(fails(refusedBy('exists')));
    await create('Fotos');
    expect(tidy(root.querySelector('dialog [role="alert"]'))).toBe('Já existe Fotos aqui.');
    expect(field.value).toBe('Fotos');
    await create('Viagem');
    await vi.waitFor(() => expect(root.querySelector('dialog')).toBeNull());
    expect(pc.changes[1]).toMatchObject({ kind: 'folder', newName: 'Viagem' });
  });

  it.each([
    [folderItem('Fotos 2024.1'), 'Fotos 2024.1'],
    [fileItem('notas 2024.1.txt', 3), 'notas 2024.1'],
  ])('renaming selects what the person is likely to change (%#)', async (item, selected) => {
    const { pc, tap, hold, press, root } = await setup();
    pc.items.set('docs', [item]);
    await tap('Documentos');
    await hold(item.name);
    await press('Renomear');
    const field = root.querySelector<HTMLInputElement>('#pc-files-name')!;
    await vi.waitFor(() =>
      expect(field.value.slice(field.selectionStart!, field.selectionEnd!)).toBe(selected),
    );
  });

  it('several names that are already there: no name is told, and three answers', async () => {
    const { pc, tap, hold, press, dialog, root } = await setup();
    await tap('Documentos');
    await hold('a.txt');
    await tap('b.txt');
    await press('Copiar');
    await tap('Fotos');
    pc.changeAnswers.push(fails(refusedBy('exists')));
    await press('Colar Aqui');
    expect(dialog()).toBe('Já existem itens com esses nomes aqui.');
    expect([...root.querySelectorAll('dialog button')].map(tidy)).toEqual([
      'Substituir',
      'Manter os Dois',
      'Cancelar',
    ]);
    await press('Manter os Dois');
    await vi.waitFor(() => expect(pc.changes).toHaveLength(2));
    expect(pc.changes[1]).toMatchObject({ conflict: 'rename' });
  });

  it('while the PC works the page shows it, still walks, and offers no other change', async () => {
    const { pc, tap, hold, press, root, harness, button, manager, settled } = await setup();
    await tap('Documentos');
    await hold('a.txt');
    await press('Mandar para a Lixeira');
    const answer = held();
    pc.changeAnswers.push(() => answer.promise);
    button('Mandar')!.click();
    await vi.waitFor(() => expect(manager.busy()).toBe(true));
    harness.detectChanges();
    expect(tidy(root.querySelector('[data-state="working"] b'))).toBe(
      'Mandando 1 item para a Lixeira…',
    );
    await hold('b.txt').catch(() => undefined);
    harness.detectChanges();
    expect(button('Mandar para a Lixeira')?.disabled).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-action="cancel-change"]')!.click();
    answer.reject(refusedBy('changed'));
    await settled();
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(pc.cancelled).toHaveLength(1);
  });

  it('a refusal is one line at hand, until the person has seen it', async () => {
    const { pc, tap, hold, press, alert, root } = await setup();
    await tap('Documentos');
    await hold('a.txt');
    await press('Mandar para a Lixeira');
    pc.changeAnswers.push(fails(refusedBy('denied')));
    await press('Mandar');
    expect(alert()).toContain('Este lugar não pode ser aberto pelo uniover.');
    await press('Entendi');
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('sends to the folder on show, and brings what is selected', async () => {
    const { files, tap, hold, press, root } = await setup();
    await tap('Documentos');
    const picker = root.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['a'], 'a');
    Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
    picker.dispatchEvent(new Event('change'));
    expect(files.send).toHaveBeenCalledWith([file], { root: 'docs', path: [] });
    await hold('a.txt');
    await tap('b.txt');
    await press('Trazer para o Celular');
    expect(files.bringAll.mock.calls[0][0].map(({ name }) => name)).toEqual(['a.txt', 'b.txt']);
  });

  it.each([
    [
      'files turned off',
      (page: Page) => page.access.set({ on: false, since: null }),
      'Os arquivos pelo celular estão desligados.',
    ],
    [
      'a PC without the files',
      (page: Page) => page.store.capabilities.set([]),
      'Este PC ainda não troca arquivos.',
    ],
    [
      'permission taken away',
      (page: Page) => page.files.allowed.set(false),
      'Sua conta não tem permissão para arquivos.',
    ],
  ])('sends nothing chosen after sending was closed: %s', async (_, close, reason) => {
    const page = await setup();
    await page.tap('Documentos');
    const picker = page.root.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['a'], 'a')] });
    // The picker of the system stays open while the page changes under it.
    close(page);
    await page.settled();
    picker.dispatchEvent(new Event('change'));
    await page.settled();
    expect(page.files.send).not.toHaveBeenCalled();
    expect(page.root.querySelector('.ui-notice')?.textContent).toContain(reason);
  });

  it.each([
    ['the trail', [PC_FILES_CAPABILITY], 'nav [aria-current="page"]'],
    ['the reason', [], 'p.ui-notice'],
  ])(
    'with no access to tell, a question that leaves hands the focus to %s',
    async (_, capabilities, target) => {
      const { tap, press, button, access, inUse, turnOff, store, root, settled } = await setup({
        access: { on: true, since: null },
      });
      turnOff.mockReturnValue(new Promise(() => undefined));
      await tap('Documentos');
      button('Desligar')!.focus();
      await press('Desligar');
      await press('Desligar');
      // Another PC while the request is on its way: nothing is known about its access yet.
      inUse.set('pc-2');
      store.capabilities.set(capabilities);
      access.set(null);
      await settled();
      await vi.waitFor(() => expect(root.querySelector('dialog')).toBeNull());
      await vi.waitFor(() => expect(document.activeElement).toBe(root.querySelector(target)));
    },
  );

  it('while selecting, the way out is offered once, and the focus goes to the list', async () => {
    const { tap, press, button, row } = await setup();
    await tap('Documentos');
    await press('Selecionar');
    expect(button('Selecionar')).toBeUndefined();
    await vi.waitFor(() => expect(document.activeElement).toBe(row('Fotos')));
    await press('Cancelar');
    expect(button('Selecionar')).toBeDefined();
  });

  it('only what loses something is asked in red', async () => {
    const { files, manager, tap, hold, press, root, settled } = await setup();
    const yes = () => root.querySelector('dialog .sheet-buttons button:last-child')!.classList;
    await tap('Documentos');
    files.needsConfirmation.mockReturnValue(true);
    manager.send([new File(['a'], 'a')]);
    await settled();
    expect(yes()).toContain('primary');
    await press('Cancelar');
    await hold('a.txt');
    await press('Mandar para a Lixeira');
    expect(yes()).toContain('danger');
  });

  it('an answer whose question left before it was given never answers the next one', async () => {
    const { pc, manager, tap, hold, press, root, settled } = await setup();
    await tap('Documentos');
    await hold('a.txt');
    await press('Copiar');
    await tap('Fotos');
    pc.changeAnswers.push(fails(refusedBy('exists')));
    await press('Colar Aqui');
    const dialog = root.querySelector('dialog')!;
    Object.defineProperty(dialog, 'getAnimations', {
      value: () => [{ finished: new Promise(() => undefined) }],
    });
    dialog.querySelector<HTMLButtonElement>('[data-answer="both"]')!.click();
    // The question leaves while its sheet is still on the way out.
    manager.dismiss();
    await settled();
    const asked = pc.changes.length;
    manager.recycle([ROW]);
    await settled();
    await press('Cancelar');
    expect(pc.changes).toHaveLength(asked);
  });

  it('leaving forgets what was told, and never stops a transfer', async () => {
    const { files, tap, manager } = await setup();
    await tap('Documentos');
    await TestBed.inject(Router).navigateByUrl('/pc');
    expect(files.clear).toHaveBeenCalled();
    expect(files.cancel).not.toHaveBeenCalled();
    expect(manager.rows()).toBeNull();
  });
});
