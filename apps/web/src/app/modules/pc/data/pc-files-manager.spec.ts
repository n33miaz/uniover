import { Location } from '@angular/common';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { PC_FILES_LIMITS, PcFiles } from './pc-files';
import { FILES_PAGE, PcFilesApi } from './pc-files-api';
import { PcFilesManager, type PcPlaceRow } from './pc-files-manager';
import {
  FakeFolders,
  apiProblem,
  createFakePcFiles,
  fileItem,
  folderItem,
  held,
  noAnswer,
  refusedBy,
  tooLate,
} from './pc-files-test-kit';

@Component({ template: '' })
class Page {}

const PERSON = {
  id: 'person',
  email: 'person@example.com',
  displayName: 'p',
  role: 'owner' as const,
};
const fails = (error: unknown) => () => Promise.reject(error);
const names = (rows: readonly PcPlaceRow[] | null) => rows?.map(({ name }) => name);

async function setup(limits: Record<string, unknown> = {}) {
  const pc = new FakeFolders();
  pc.items.set('docs', [
    folderItem('Fotos'),
    folderItem('Notas'),
    fileItem('a.txt', 3),
    fileItem('b.txt', 4),
  ]);
  pc.items.set('docs/Fotos', [fileItem('praia.jpg', 5)]);
  const files = createFakePcFiles();
  const serverState = signal<'ok' | 'offline'>('ok');
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: '**', component: Page }]),
      { provide: PcFilesApi, useValue: pc.api },
      {
        provide: PcFiles,
        useValue: {
          ...files,
          control: <T>(call: () => Promise<T>) => call(),
          readRoots: async () => (await pc.api.roots()).roots,
        },
      },
      { provide: PcAvailability, useValue: { inUse: () => 'pc-1' } },
      { provide: ConnectivityService, useValue: { serverState } },
      {
        provide: PC_FILES_LIMITS,
        useValue: {
          changeNames: 100,
          changeBytes: 60 * 1024,
          changeRetryMs: [0, 0, 0],
          lostRetryMs: [60_000],
          approvalPollMs: 0,
          approvalPolls: 3,
          ...limits,
        },
      },
    ],
  });
  TestBed.inject(SessionState).setUser(PERSON);
  const router = TestBed.inject(Router);
  router.initialNavigation();
  await router.navigateByUrl('/pc');
  await router.navigateByUrl(FILES_PAGE);
  const manager = TestBed.inject(PcFilesManager);
  manager.enter();
  const row = (name: string) => manager.rows()!.find((item) => item.name === name)!;
  const settled = () =>
    vi.waitFor(() => {
      TestBed.tick();
      expect(manager.loading()).toBe(false);
      expect(manager.busy()).toBe(false);
    });
  const open = async (...path: string[]) => {
    for (const name of path) {
      manager.open(row(name));
      await settled();
    }
  };
  await settled();
  return {
    pc,
    files,
    manager,
    router,
    serverState,
    row,
    settled,
    open,
    location: TestBed.inject(Location),
  };
}

describe('PcFilesManager', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.inject(PcFilesManager).reset();
    localStorage.clear();
  });

  describe('the walk', () => {
    it('starts at the folders the PC publishes, and goes down one by one', async () => {
      const { pc, manager, open } = await setup();
      expect(names(manager.rows())).toEqual(['Arquivos recebidos', 'Documentos']);
      expect(manager.folder()).toBeNull();
      await open('Documentos');
      expect(names(manager.rows())).toEqual(['Fotos', 'Notas', 'a.txt', 'b.txt']);
      await open('Fotos');
      expect(manager.trail()).toEqual(['PC', 'Documentos', 'Fotos']);
      expect(pc.lists).toEqual(['docs', 'docs/Fotos']);
      expect(manager.folder()).toEqual({ root: 'docs', path: ['Fotos'] });
    });

    it('back goes up one folder, with what was there and no new request, and only then leaves', async () => {
      const { pc, manager, open, location, router } = await setup();
      await open('Documentos', 'Fotos');
      location.back();
      await vi.waitFor(() => expect(manager.trail()).toEqual(['PC', 'Documentos']));
      expect(names(manager.rows())).toContain('a.txt');
      location.back();
      await vi.waitFor(() => expect(manager.trail()).toEqual(['PC']));
      expect(router.url).toBe(FILES_PAGE);
      expect(pc.lists).toEqual(['docs', 'docs/Fotos']);
      location.back();
      await vi.waitFor(() => expect(router.url).toBe('/pc'));
    });

    it('the trail goes back to any level through the same history', async () => {
      const { manager, open, location, router } = await setup();
      await open('Documentos', 'Fotos');
      manager.goTo(0);
      await vi.waitFor(() => expect(manager.trail()).toEqual(['PC']));
      location.back();
      await vi.waitFor(() => expect(router.url).toBe('/pc'));
    });

    it('no name goes to the address or to what the browser keeps', async () => {
      const { open, location, router } = await setup();
      await open('Documentos', 'Fotos');
      expect(location.path()).toBe(FILES_PAGE);
      expect(router.url).toBe(FILES_PAGE);
      const kept = JSON.stringify([
        location.getState(),
        { ...localStorage },
        { ...sessionStorage },
      ]);
      expect(kept).not.toMatch(/Fotos|Documentos|docs/);
    });

    it('opened again it starts at the roots, and the steps of the visit before are passed over', async () => {
      const { manager, open, location, router } = await setup();
      await open('Documentos', 'Fotos');
      await router.navigateByUrl('/pc/energia');
      expect(manager.rows()).toBeNull();
      location.back();
      await vi.waitFor(() => expect(router.url).toBe(FILES_PAGE));
      manager.enter();
      expect(manager.trail()).toEqual(['PC']);
      location.back();
      await vi.waitFor(() => expect(router.url).toBe('/pc'));
    });

    it('the page put back by the shell (the PC came back) stays where it was, and reads again', async () => {
      const { pc, manager, open, settled } = await setup();
      await open('Documentos');
      manager.enter();
      await settled();
      expect(manager.trail()).toEqual(['PC', 'Documentos']);
      expect(pc.lists).toEqual(['docs', 'docs']);
    });

    it('another PC starts over at its own roots', async () => {
      const { pc, manager, open, settled } = await setup();
      await open('Documentos');
      pc.roots = [{ id: 'other', label: 'Outra' }];
      TestBed.inject(PcChoice).choose({ id: 'pc-2', name: 'Outro' });
      TestBed.tick();
      await settled();
      expect(names(manager.rows())).toEqual(['Outra']);
    });

    it('an item only in the cloud does not open', async () => {
      const { pc, manager, open } = await setup();
      pc.items.set('docs', [{ ...folderItem('Nuvem'), onPc: false }]);
      await open('Documentos', 'Nuvem');
      expect(manager.trail()).toEqual(['PC', 'Documentos']);
    });
  });

  describe('the pages', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => fileItem(`${index}`));

    it('brings the next page with the cursor, once, with no item twice', async () => {
      const { pc, manager, open, settled } = await setup();
      pc.items.set('docs', many(150));
      await open('Documentos');
      expect(manager.rows()).toHaveLength(100);
      expect(manager.more()).toBe(true);
      // An item came in before: the last of the page is the first of the next one.
      pc.items.get('docs')!.unshift(fileItem('novo'));
      manager.loadMore();
      manager.loadMore();
      await settled();
      expect(pc.lists).toEqual(['docs', 'docs@100']);
      expect(manager.rows()).toHaveLength(150);
      expect(new Set(names(manager.rows())).size).toBe(150);
      expect(manager.more()).toBe(false);
    });

    it('after a change it reads as many pages as it had', async () => {
      const { pc, manager, open, row, settled } = await setup();
      pc.items.set('docs', many(250));
      await open('Documentos');
      manager.loadMore();
      await settled();
      await manager.rename(row('7'), 'sete');
      await settled();
      expect(pc.lists).toEqual(['docs', 'docs@100', 'docs', 'docs@100']);
      expect(manager.rows()).toHaveLength(200);
    });
  });

  describe('the selection and the clipboard', () => {
    it('starts with an item, takes and leaves others, and ends with the folder', async () => {
      const { manager, open, row, location } = await setup();
      await open('Documentos');
      expect(manager.selection()).toBeNull();
      manager.select(row('a.txt'));
      manager.toggle(row('Fotos'));
      expect(names(manager.selected())).toEqual(['Fotos', 'a.txt']);
      manager.toggle(row('Fotos'));
      expect(names(manager.selected())).toEqual(['a.txt']);
      location.back();
      await vi.waitFor(() => expect(manager.selection()).toBeNull());
    });

    it('copies to another folder, refusing a name that is there, and reads both again', async () => {
      const { pc, manager, open, row, settled, location } = await setup();
      await open('Documentos');
      manager.select(row('a.txt'));
      manager.take('copy');
      expect(manager.selection()).toBeNull();
      expect(manager.clipboard()).toMatchObject({ kind: 'copy', names: ['a.txt'] });
      await open('Fotos');
      await manager.paste();
      await settled();
      expect(pc.changes).toHaveLength(1);
      expect(pc.changes[0]).toMatchObject({
        kind: 'copy',
        folder: { root: 'docs', path: [] },
        names: ['a.txt'],
        to: { root: 'docs', path: ['Fotos'] },
        conflict: 'refuse',
      });
      expect(manager.clipboard()).toBeNull();
      expect(pc.lists).toEqual(['docs', 'docs/Fotos', 'docs/Fotos']);
      location.back();
      await vi.waitFor(() => expect(pc.lists.at(-1)).toBe('docs'));
    });

    it('tells where it cannot paste: the roots, the same folder, the folder inside itself', async () => {
      const { manager, open, row, location } = await setup();
      await open('Documentos');
      manager.select(row('Fotos'));
      manager.take('move');
      expect(manager.pasteBlock()).toBe('Os itens já estão nesta pasta.');
      await open('Fotos');
      expect(manager.pasteBlock()).toBe('Uma pasta não cabe dentro dela mesma.');
      location.back();
      await vi.waitFor(() => expect(manager.trail()).toHaveLength(2));
      location.back();
      await vi.waitFor(() => expect(manager.trail()).toHaveLength(1));
      expect(manager.pasteBlock()).toBe('Abra uma pasta para colar.');
      await open('Documentos', 'Notas');
      expect(manager.pasteBlock()).toBeNull();
    });
  });

  describe('the questions', () => {
    it('asks before the Recycle Bin, and only then sends', async () => {
      const { pc, manager, open, row, settled } = await setup();
      await open('Documentos');
      manager.select(row('a.txt'));
      manager.recycle(manager.selected());
      expect(manager.question()).toMatchObject({ kind: 'recycle', rows: [{ name: 'a.txt' }] });
      manager.dismiss();
      expect(pc.changes).toEqual([]);
      expect(names(manager.selected())).toEqual(['a.txt']);
      manager.recycle(manager.selected());
      manager.accept();
      await settled();
      expect(pc.changes[0]).toMatchObject({ kind: 'recycle', names: ['a.txt'] });
      expect(pc.changes[0]).not.toHaveProperty('conflict');
      expect(manager.question()).toBeNull();
      expect(manager.selection()).toBeNull();
    });

    it('asks before moving a folder, not before moving files or copying', async () => {
      const { pc, manager, open, row, settled } = await setup();
      await open('Documentos');
      manager.select(row('Fotos'));
      manager.take('move');
      await open('Notas');
      await manager.paste();
      expect(manager.question()).toMatchObject({ kind: 'move-folder', names: ['Fotos'] });
      expect(pc.changes).toEqual([]);
      manager.accept();
      await settled();
      expect(pc.changes[0]).toMatchObject({ kind: 'move', names: ['Fotos'] });
    });

    it.each([
      ['replace', 'replace'],
      ['both', 'rename'],
    ] as const)(
      'a name that is already there: %s goes with its own id',
      async (choice, conflict) => {
        const { pc, manager, open, row, settled } = await setup();
        await open('Documentos');
        manager.select(row('a.txt'));
        manager.take('copy');
        await open('Fotos');
        pc.changeAnswers.push(fails(refusedBy('exists')));
        await manager.paste();
        expect(manager.question()).toMatchObject({
          kind: 'conflict',
          names: ['a.txt'],
          replace: true,
        });
        manager.accept(choice);
        await settled();
        expect(pc.changes[1]).toMatchObject({ names: ['a.txt'], conflict });
        expect(pc.changes[1].changeId).not.toBe(pc.changes[0].changeId);
      },
    );

    it('offers to replace only a file over a file', async () => {
      const { pc, manager, open, row, location } = await setup();
      pc.items.set('docs/Notas', [folderItem('A.TXT')]);
      const ask = async (name: string, to: string) => {
        manager.select(row(name));
        manager.take('copy');
        await open(to);
        pc.changeAnswers.push(fails(refusedBy('exists')));
        await manager.paste();
        const question = manager.question();
        manager.dismiss();
        location.back();
        await vi.waitFor(() => expect(manager.trail()).toHaveLength(2));
        return question;
      };
      await open('Documentos');
      expect(await ask('a.txt', 'Fotos')).toMatchObject({ replace: true });
      expect(await ask('Notas', 'Fotos')).toMatchObject({ replace: false });
      expect(await ask('a.txt', 'Notas')).toMatchObject({ replace: false });
      // Over itself there is nothing to replace.
      manager.select(row('a.txt'));
      manager.take('copy');
      pc.changeAnswers.push(fails(refusedBy('exists')));
      await manager.paste();
      expect(manager.question()).toMatchObject({ replace: false });
    });

    it('left without an answer, the items can still go to another folder', async () => {
      const { pc, manager, open, row } = await setup();
      await open('Documentos');
      manager.select(row('a.txt'));
      manager.toggle(row('b.txt'));
      manager.take('move');
      await open('Fotos');
      pc.changeAnswers.push(fails(refusedBy('exists')));
      await manager.paste();
      manager.dismiss();
      expect(manager.clipboard()).toMatchObject({ kind: 'move', names: ['a.txt', 'b.txt'] });
    });

    it('asks before bringing or sending too much at once', async () => {
      const { files, manager, open, row } = await setup();
      const folder = { root: 'docs', path: [] };
      await open('Documentos');
      const picked = [new File(['a'], 'a')];
      manager.send(picked);
      expect(files.send).toHaveBeenCalledWith(picked, folder);
      manager.bring([row('a.txt'), row('b.txt')]);
      expect(files.bringAll.mock.calls[0]).toMatchObject([
        [{ name: 'a.txt' }, { name: 'b.txt' }],
        folder,
      ]);

      files.needsConfirmation.mockReturnValue(true);
      manager.send(picked);
      expect(manager.question()).toMatchObject({ kind: 'send', files: picked });
      manager.accept();
      expect(files.send).toHaveBeenCalledTimes(2);
      manager.bring([row('a.txt')]);
      expect(manager.question()).toMatchObject({ kind: 'bring', rows: [{ name: 'a.txt' }] });
      manager.accept();
      expect(files.bringAll).toHaveBeenCalledTimes(2);
    });
  });

  describe('the changes', () => {
    it('makes a folder and gives the focus to it', async () => {
      const { pc, manager, open, settled } = await setup();
      await open('Documentos');
      pc.changeAnswers.push(async () => void pc.items.get('docs')!.unshift(folderItem('Nova')));
      expect(await manager.createFolder('Nova')).toBeNull();
      await settled();
      expect(pc.changes[0]).toMatchObject({ kind: 'folder', newName: 'Nova' });
      expect(pc.changes[0]).not.toHaveProperty('names');
      expect(names(manager.rows())).toContain('Nova');
      expect(manager.focus()).toMatchObject({ id: 'Nova' });
    });

    it('a name that is there, or that Windows refuses, is told to who typed it', async () => {
      const { pc, manager, open, row } = await setup();
      await open('Documentos');
      pc.changeAnswers.push(fails(refusedBy('exists')));
      expect(await manager.createFolder('Fotos')).toBe('Já existe Fotos aqui.');
      expect(await manager.rename(row('a.txt'), 'con')).toBe('Este nome não serve no Windows.');
      expect(await manager.rename(row('a.txt'), 'a?.txt')).toBe('Este nome não serve no Windows.');
      expect(pc.changes).toHaveLength(1);
    });

    it.each([
      [refusedBy('denied'), 'Este lugar não pode ser aberto pelo uniover.'],
      [refusedBy('place'), 'Este lugar não pode ser aberto pelo uniover.'],
      [refusedBy('name'), 'Este nome não serve no Windows.'],
      [
        refusedBy('no_space', { missingBytes: 3 * 1024 ** 2 }),
        'Não cabe: faltam 3 MB no disco do PC.',
      ],
      [refusedBy('no_space'), 'Não cabe no disco do PC.'],
      [refusedBy('cloud'), 'Não está neste PC.'],
      [refusedBy('missing'), 'Não está mais nesta pasta do PC.'],
      [refusedBy('unsupported'), 'Ligue os arquivos no programa do PC para usar.'],
    ])('a refusal is one line, and the folders are read again (%#)', async (error, text) => {
      const { pc, manager, open, row, settled } = await setup();
      await open('Documentos');
      manager.recycle([row('a.txt')]);
      pc.changeAnswers.push(fails(error));
      manager.accept();
      await vi.waitFor(() => expect(manager.problem()).toBe(text));
      await settled();
      expect(pc.lists).toEqual(['docs', 'docs']);
    });

    it('its own cancel says nothing, and what was done shows', async () => {
      const { pc, manager, open, row, settled } = await setup();
      await open('Documentos');
      const answer = held();
      pc.changeAnswers.push(() => answer.promise);
      manager.recycle([row('a.txt')]);
      manager.accept();
      await vi.waitFor(() => expect(pc.changes).toHaveLength(1));
      manager.cancelChange();
      pc.items.set('docs', [fileItem('b.txt')]);
      answer.reject(refusedBy('changed'));
      await settled();
      expect(manager.problem()).toBeNull();
      expect(names(manager.rows())).toEqual(['b.txt']);
    });

    it('with the wait at its end it says so, and reads the folder again', async () => {
      const { pc, manager, open, row, settled } = await setup({ changeRetryMs: [0] });
      await open('Documentos');
      pc.changeAnswers.push(fails(tooLate()), fails(tooLate()));
      manager.recycle([row('a.txt')]);
      manager.accept();
      await vi.waitFor(() =>
        expect(manager.problem()).toBe('O PC ainda não terminou. Confira a pasta daqui a pouco.'),
      );
      await settled();
      expect(pc.lists).toHaveLength(2);
    });

    it('the folder that got files is read again', async () => {
      const { pc, files, open } = await setup();
      await open('Documentos');
      files.landed.set([{ root: 'docs', path: [] }]);
      TestBed.tick();
      await vi.waitFor(() => expect(pc.lists).toEqual(['docs', 'docs']));
    });
  });

  describe('a change that does not end', () => {
    async function pasting(limits: Record<string, unknown> = {}) {
      const world = await setup(limits);
      await world.open('Documentos');
      world.manager.select(world.row('a.txt'));
      world.manager.take('copy');
      await world.open('Fotos');
      return world;
    }

    it('keeps the items to paste elsewhere when the PC refuses the place', async () => {
      const { pc, manager, settled } = await pasting();
      pc.changeAnswers.push(fails(refusedBy('denied')));
      await manager.paste();
      await settled();
      expect(manager.problem()).toBe('Este lugar não pode ser aberto pelo uniover.');
      expect(manager.clipboard()).toMatchObject({ kind: 'copy', names: ['a.txt'] });
    });

    it('does not offer the items again while the PC may still be working', async () => {
      const { pc, manager, settled } = await pasting({ changeRetryMs: [0] });
      pc.changeAnswers.push(fails(tooLate()), fails(tooLate()));
      await manager.paste();
      await settled();
      expect(manager.problem()).toBe('O PC ainda não terminou. Confira a pasta daqui a pouco.');
      expect(manager.clipboard()).toBeNull();
    });

    it('says nothing when the account it was for is no longer in use', async () => {
      const { pc, manager, open, row } = await setup();
      await open('Documentos');
      const answer = held();
      pc.changeAnswers.push(() => answer.promise);
      const told = manager.rename(row('a.txt'), 'c.txt');
      await vi.waitFor(() => expect(pc.changes).toHaveLength(1));
      TestBed.inject(SessionState).setUser({ ...PERSON, id: 'other' });
      TestBed.tick();
      answer.reject(refusedBy('denied'));
      expect(await told).toBeNull();
      expect(manager.problem()).toBeNull();
    });
  });

  describe('a list that does not come', () => {
    it('a lost connection keeps the list, says so, and goes on when it returns', async () => {
      const { pc, manager, open, settled, serverState } = await setup();
      pc.items.set(
        'docs',
        Array.from({ length: 120 }, (_, index) => fileItem(`${index}`)),
      );
      await open('Documentos');
      pc.listAnswers.push(async () => {
        serverState.set('offline');
        throw noAnswer();
      });
      manager.loadMore();
      await vi.waitFor(() => expect(manager.lost()).toBe(true));
      expect(manager.rows()).toHaveLength(100);
      expect(manager.trouble()).toBeNull();
      TestBed.tick();
      serverState.set('ok');
      await settled();
      expect(manager.lost()).toBe(false);
      expect(manager.rows()).toHaveLength(120);
    });

    it('waits for the yes of the owner, and goes on by itself', async () => {
      const { pc, manager, row, settled } = await setup();
      const second = held();
      pc.listAnswers.push(fails(apiProblem(403, 'pc-device-pending')), () => second.promise);
      manager.open(row('Documentos'));
      await vi.waitFor(() => expect(manager.trouble()?.text).toBe('Aceite no PC para continuar.'));
      second.resolve();
      await settled();
      expect(manager.trouble()).toBeNull();
      expect(manager.rows()).toHaveLength(4);
    });

    it('a folder that is gone when read again no longer shows what was in it', async () => {
      const { pc, files, manager, open, settled } = await setup();
      await open('Documentos');
      pc.listAnswers.push(fails(refusedBy('missing')));
      files.landed.set([{ root: 'docs', path: [] }]);
      TestBed.tick();
      await vi.waitFor(() =>
        expect(manager.trouble()?.text).toBe('Não está mais nesta pasta do PC.'),
      );
      expect(manager.rows()).toBeNull();
      manager.retry();
      await settled();
      expect(manager.rows()).toHaveLength(4);
    });

    it('a place the PC does not open is one line, and the person can go back', async () => {
      const { pc, manager, row, open, settled } = await setup();
      await open('Documentos');
      pc.listAnswers.push(fails(refusedBy('denied')));
      manager.open(row('Fotos'));
      await settled();
      expect(manager.trouble()?.text).toBe('Este lugar não pode ser aberto pelo uniover.');
      expect(manager.trail()).toHaveLength(3);
      manager.retry();
      await settled();
      expect(names(manager.rows())).toEqual(['praia.jpg']);
    });
  });
});
