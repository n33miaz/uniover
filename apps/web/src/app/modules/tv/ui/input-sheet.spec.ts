import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type TvInputList, TvInputs } from '../data/tv-inputs';
import { TvStore } from '../data/tv-store';
import { type FakeTvStore, createFakeTvStore } from '../tv-test-kit';
import { InputSheet } from './input-sheet';

const LIST: TvInputList = {
  inputs: [
    { id: 'tvinput.hdmi1', kind: 'hdmi', number: 1, name: 'Videogame' },
    { id: 'tvinput.hdmi2', kind: 'hdmi', number: 2, name: null },
    { id: 'tvinput.dtv', kind: 'antenna', number: null, name: null },
  ],
  current: 'tvinput.hdmi2',
};
const NOTHING: TvInputList = { inputs: [], current: null };
const refused = (agentError: string) =>
  new HttpErrorResponse({ status: 502, error: { agentError } });

describe('InputSheet', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<InputSheet>>;
  let root: HTMLElement;
  const done = vi.fn<() => void>();
  const list = vi.fn<() => Promise<TvInputList>>();
  const select = vi.fn<(id: string) => Promise<void>>();
  const menuKey = signal(true);

  const render = async () => {
    // The answer, and what the sheet does with it.
    for (let turn = 0; turn < 2; turn++) {
      await fixture.whenStable();
      fixture.detectChanges();
    }
  };
  const open = async () => {
    fixture = TestBed.createComponent(InputSheet);
    fixture.componentInstance.done.subscribe(done);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await render();
  };
  const rows = () => [...root.querySelectorAll<HTMLButtonElement>('.ui-row')];
  const button = (name: string) =>
    [...root.querySelectorAll('button')].find((one) => one.textContent?.trim() === name);
  const alert = () => root.querySelector('[role="alert"]')?.textContent;

  beforeEach(() => {
    vi.resetAllMocks();
    menuKey.set(true);
    store = createFakeTvStore();
    select.mockResolvedValue();
    list.mockResolvedValue(LIST);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        { provide: TvInputs, useValue: { list, select, menuKey } },
      ],
    });
  });

  it('shows the inputs of the TV by name and marks the one on the screen', async () => {
    await open();
    expect(rows().map((row) => row.querySelector('.ui-row-title')?.textContent)).toEqual([
      'Videogame',
      'HDMI 2',
      'Antena',
    ]);
    expect(rows()[0].querySelector('.ui-row-sub')?.textContent).toBe('HDMI 1');
    expect(rows()[1].querySelector('.ui-row-sub')).toBeNull();
    expect(rows().map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true', null]);
    expect(button('Abrir o menu na TV')).toBeUndefined();
  });

  it('says it is waiting until the TV answers', async () => {
    let answer: (value: TvInputList) => void = () => undefined;
    list.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open();
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Lendo as entradas da TV');
    expect(root.querySelectorAll('app-loading-frame .ui-skeleton').length).toBeGreaterThan(0);
    answer(LIST);
    await render();
    expect(root.querySelector('app-loading-frame')).toBeNull();
  });

  it('changes with one tap, once, and closes', async () => {
    let finish: () => void = () => undefined;
    select.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await open();
    rows()[0].click();
    rows()[2].click();
    await render();
    expect(select.mock.calls).toEqual([['tvinput.hdmi1']]);
    expect(done).not.toHaveBeenCalled();
    finish();
    await render();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('keeps the list after a change that failed, and tries the same one again', async () => {
    select.mockRejectedValueOnce(refused('TV_UNREACHABLE'));
    await open();
    rows()[2].click();
    await render();
    expect(alert()).toBe('A TV não respondeu. Veja se está ligada.');
    expect(rows()).toHaveLength(3);
    button('Tentar de Novo')!.click();
    await render();
    expect(select.mock.calls).toEqual([['tvinput.dtv'], ['tvinput.dtv']]);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('tells a list that failed apart from an empty one, and reads it again', async () => {
    list.mockRejectedValueOnce(refused('adb_unauthorized'));
    await open();
    expect(alert()).toBe('A TV ainda não liberou o app.');
    expect(button('Abrir o menu na TV')).toBeDefined();
    button('Tentar de Novo')!.click();
    await render();
    expect(alert()).toBeUndefined();
    expect(rows()).toHaveLength(3);
  });

  it('shows no guessed list for a TV that lists nothing: it opens the menu of the TV', async () => {
    list.mockResolvedValue(NOTHING);
    await open();
    expect(rows()).toHaveLength(0);
    expect(root.textContent).toContain('Escolha no menu que ela abre na própria tela.');
    button('Abrir o menu na TV')!.click();
    expect(store.sendKey).toHaveBeenCalledWith('INPUT');
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('offers no menu where the TV has no such key', async () => {
    menuKey.set(false);
    list.mockResolvedValue(NOTHING);
    await open();
    expect(root.textContent).toContain('Esta TV não diz quais entradas tem.');
    expect(root.querySelectorAll('button')).toHaveLength(0);
  });

  it('does nothing after it closed', async () => {
    let finish: () => void = () => undefined;
    select.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await open();
    rows()[0].click();
    fixture.destroy();
    finish();
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
  });
});
