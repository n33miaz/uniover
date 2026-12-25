/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { PcStore, type PcRead } from '../data/pc-store';
import type { PcLidState } from '../data/pc-types';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcPowerWindow } from './power.page';

const LID = 'pc.power.lid.v1';
const HIBERNATES = ['pc.power.v2', 'pc.power.hibernate.v1'];
const REFUSED: PcRead<PcLidState> = {
  ok: false,
  failure: { kind: 'failed', message: 'O Windows não aceitou esta escolha.' },
};
const reads = (ac: PcLidState['ac'], dc: PcLidState['dc']): PcRead<PcLidState> => ({
  ok: true,
  value: { ac, dc },
});

describe('PcPowerWindow, what the closed lid does', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcPowerWindow>>;
  let root: HTMLElement;
  const inUse = signal<string | null>('desk');

  const line = () => root.querySelector<HTMLElement>('app-pc-lid-line');
  const radio = (side: 'ac' | 'dc', value: string) =>
    root.querySelector<HTMLInputElement>(`input[name="pc-lid-${side}"][value="${value}"]`)!;
  const checked = (side: 'ac' | 'dc') =>
    root.querySelector<HTMLInputElement>(`input[name="pc-lid-${side}"]:checked`)?.value ?? null;
  const alert = () => line()?.querySelector('[role="alert"]')?.textContent?.trim() ?? null;
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const open = async (capabilities: readonly string[] = [LID, ...HIBERNATES]) => {
    store.capabilities.set(capabilities);
    fixture = TestBed.createComponent(PcPowerWindow);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
  };

  beforeEach(() => {
    store = createFakePcStore();
    inUse.set('desk');
    TestBed.configureTestingModule({
      providers: [
        { provide: PcStore, useValue: store },
        { provide: PcAvailability, useValue: { inUse, status: signal(null) } },
      ],
    });
  });

  afterEach(() => fixture.destroy());

  it('does not exist without a lid or with an older agent, and nothing is asked', async () => {
    await open(HIBERNATES);
    expect(line()).toBeNull();
    expect(store.lid).not.toHaveBeenCalled();
  });

  it('shows what is valid now on each side, and only reads to do it', async () => {
    store.lid.mockResolvedValue(reads('nothing', 'hibernate'));
    await open();
    expect(line()?.querySelector('h2')?.textContent).toBe('Ao Fechar a Tampa');
    expect(
      [...line()!.querySelectorAll('[role="radiogroup"]')].map((group) =>
        [...group.querySelectorAll('label')].map((label) => label.textContent?.trim()),
      ),
    ).toEqual([
      ['Continuar Ligado', 'Suspender', 'Hibernar'],
      ['Continuar Ligado', 'Suspender', 'Hibernar'],
    ]);
    expect([checked('ac'), checked('dc')]).toEqual(['nothing', 'hibernate']);
    expect(store.lid.mock.calls).toEqual([[]]);
    expect(line()?.textContent).toContain('o controle só funciona se o PC continuar ligado');
  });

  it('invents no choice before the PC answers, nor for one made in Windows', async () => {
    let answer!: (read: PcRead<PcLidState>) => void;
    store.lid.mockReturnValueOnce(new Promise((done) => (answer = done)));
    store.capabilities.set([LID]);
    fixture = TestBed.createComponent(PcPowerWindow);
    root = fixture.nativeElement;
    fixture.detectChanges();
    expect([checked('ac'), checked('dc')]).toEqual([null, null]);
    expect(radio('ac', 'sleep').disabled).toBe(true);

    answer(reads('shutdown', 'sleep'));
    await settle();
    expect([checked('ac'), checked('dc')]).toEqual([null, 'sleep']);
    expect(line()?.textContent).toContain('agora: desligar');
  });

  it('applies a choice at once, only on its side, and shows what became valid', async () => {
    await open();
    store.lid.mockResolvedValue(reads('nothing', 'sleep'));
    radio('ac', 'nothing').click();
    await settle();
    expect(store.lid).toHaveBeenLastCalledWith({ ac: 'nothing' });
    expect([checked('ac'), checked('dc')]).toEqual(['nothing', 'sleep']);
    expect(alert()).toBeNull();
  });

  it('a failure is told in the line and the mark goes back to what is valid', async () => {
    await open();
    store.lid.mockResolvedValueOnce(REFUSED);
    radio('dc', 'nothing').click();
    await settle();
    expect(alert()).toBe('O Windows não aceitou esta escolha.');
    expect(checked('dc')).toBe('sleep');
  });

  it('after a failure it reads again: Windows may have taken a part', async () => {
    await open();
    store.lid.mockResolvedValueOnce(REFUSED).mockResolvedValueOnce(reads('nothing', 'sleep'));
    radio('ac', 'nothing').click();
    await settle();
    expect(store.lid).toHaveBeenLastCalledWith();
    expect(checked('ac')).toBe('nothing');
    expect(alert()).not.toBeNull();
  });

  it('taps during a request wait for it, and only the last of each side leaves', async () => {
    await open();
    let answer!: (read: PcRead<PcLidState>) => void;
    store.lid.mockReturnValueOnce(new Promise((done) => (answer = done)));
    store.lid.mockResolvedValue(reads('hibernate', 'nothing'));
    radio('ac', 'nothing').click();
    radio('ac', 'sleep').click();
    radio('ac', 'hibernate').click();
    radio('dc', 'nothing').click();
    fixture.detectChanges();
    expect(store.lid.mock.calls.slice(1)).toEqual([[{ ac: 'nothing' }]]);
    answer(reads('nothing', 'sleep'));
    await settle();
    expect(store.lid.mock.calls.slice(2)).toEqual([[{ ac: 'hibernate', dc: 'nothing' }]]);
    expect([checked('ac'), checked('dc')]).toEqual(['hibernate', 'nothing']);
  });

  it('a first read that failed is told and can be tried again', async () => {
    store.lid.mockResolvedValueOnce(REFUSED);
    await open();
    expect(alert()).not.toBeNull();
    line()!.querySelector<HTMLButtonElement>('button')!.click();
    await settle();
    expect(alert()).toBeNull();
    expect(checked('ac')).toBe('sleep');
  });

  it('offers to hibernate only where it is on, or where it is already the choice', async () => {
    await open([LID]);
    expect(radio('ac', 'hibernate')).toBeNull();
    fixture.destroy();
    store.lid.mockResolvedValue(reads('sleep', 'hibernate'));
    await open([LID]);
    expect(checked('dc')).toBe('hibernate');
  });

  it('another PC in use is read again', async () => {
    await open();
    store.lid.mockResolvedValue(reads('hibernate', 'nothing'));
    inUse.set('notebook');
    fixture.detectChanges();
    await settle();
    expect(store.lid).toHaveBeenCalledTimes(2);
    expect([checked('ac'), checked('dc')]).toEqual(['hibernate', 'nothing']);
  });

  /** O que o agente declara tem de ter um controle aqui: sem ele, a lógica da tampa voltaria a parecer código sem uso. */
  it('the capability the agent declares has its control in this window', async () => {
    const agent = (file: string) =>
      readFileSync(resolve(process.cwd(), '../agent/src/uniover_agent', file), 'utf8');
    expect(agent('composition/pc.py')).toContain('capabilities.append(PC_LID_CAPABILITY)');
    const declared = /^PC_LID_CAPABILITY: Final = "([^"]+)"$/m.exec(agent('core/pc/lid.py'))?.[1];
    expect(declared).toBeDefined();

    await open([declared!]);
    radio('dc', 'nothing').click();
    await settle();
    expect(store.lid).toHaveBeenLastCalledWith({ dc: 'nothing' });
  });
});
