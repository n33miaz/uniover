import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type Observable, of, throwError } from 'rxjs';
import { PcHttp } from '../../../core/direct/pc-http';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { AccountScope } from '../../../core/session/account-scope';
import type { PcFailure } from '../data/pc-failure';
import type { PcPowerSchedule } from '../data/pc-power-schedule';
import { PcStore } from '../data/pc-store';
import { FAILURE, createFakePcStore } from '../pc-test-kit';
import { PcPowerWindow } from './power.page';

interface Answer {
  failure: PcFailure | null;
  schedule: PcPowerSchedule | null;
}

describe('PcPowerWindow, the scheduled shutdown', () => {
  const NOW = new Date(2026, 10, 7, 21, 0, 0);
  const DUE = { countdownId: 'c1', at: new Date(2026, 10, 7, 22, 0, 0).toISOString() };
  let store: ReturnType<typeof createFakePcStore>;
  let fixture: ReturnType<typeof TestBed.createComponent<PcPowerWindow>>;
  let root: HTMLElement;
  /** What the API tells about the PC. */
  let told: PcPowerSchedule | null;
  const inUse = signal<string | null>('pc-1');
  const schedulePowerOff = vi.fn<(seconds: number) => Promise<Answer>>();
  const get = vi.fn<() => Observable<unknown>>(() => of({ agentId: inUse(), schedule: told }));

  const row = () => root.querySelector('app-power-schedule');
  const button = (name: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === name,
    )!;
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const tap = async (name: string) => {
    button(name).click();
    await settle();
  };
  const open = async () => {
    fixture = TestBed.createComponent(PcPowerWindow);
    root = fixture.nativeElement;
    await settle();
  };
  const active = () => root.querySelector('.schedule-active > span')?.textContent;
  /** The question about the hour, over the window. */
  const question = () => root.querySelector('app-pc-confirm-sheet dialog');
  const alert = () => root.querySelector('[role="alert"]')?.textContent?.trim();

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    told = null;
    inUse.set('pc-1');
    get.mockClear();
    schedulePowerOff.mockReset();
    schedulePowerOff.mockResolvedValue({ failure: null, schedule: DUE });
    store = createFakePcStore();
    store.capabilities.set(['pc.power.v2', 'pc.power.cancel.v1', 'pc.power.schedule.v1']);
    TestBed.configureTestingModule({
      providers: [
        { provide: PcStore, useValue: Object.assign(store, { schedulePowerOff }) },
        { provide: PcHttp, useValue: { get } },
        { provide: AccountScope, useValue: { id: signal('conta') } },
        {
          provide: PcAvailability,
          useValue: { inUse, status: signal({ name: 'PC de Teste' }) },
        },
      ],
    });
    await open();
  });
  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
  });

  it('is offered only by a PC with the capability, and an older one is not even asked', async () => {
    expect(row()).not.toBeNull();
    fixture.destroy();
    get.mockClear();
    store.capabilities.set(['pc.power.v2', 'pc.power.cancel.v1']);
    await open();
    expect(row()).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('asks once, with the name of the PC and the hour, and only then schedules', async () => {
    await tap('1 h');
    await tap('Agendar para 22:00');
    expect(question()?.querySelector('h2')?.textContent).toBe('Desligar PC de Teste às 22:00?');
    expect(question()?.querySelector('.text')?.textContent).toBe(
      'O PC desliga às 22:00, com um aviso na tela dele antes.',
    );
    expect(schedulePowerOff).not.toHaveBeenCalled();
    expect(active()).toBeUndefined();

    await tap('Agendar');
    expect(schedulePowerOff).toHaveBeenCalledExactlyOnceWith(3600);
    expect(question()).toBeNull();
    expect(active()).toBe('Desliga às 22:00');
    expect(root.querySelector('.schedule-confirm')).toBeNull();
    expect(store.startCountdown).not.toHaveBeenCalled();
  });

  it('never asks for less than the shortest wait the PC takes', async () => {
    vi.setSystemTime(new Date(2026, 10, 7, 21, 59, 30));
    await tap('Escolher horário');
    await tap('Agendar para 22:00');
    await tap('Agendar');
    expect(schedulePowerOff).toHaveBeenCalledExactlyOnceWith(60);
  });

  it('refuses an hour that passed while the sheet was open', async () => {
    await tap('15 min');
    vi.setSystemTime(new Date(2026, 10, 7, 21, 30, 0));
    await tap('Agendar para 21:15');
    expect(question()).toBeNull();
    expect(alert()).toBe('Essa hora já passou. Escolha outra.');
  });

  it('shows what waits in the PC when the sheet opens again, whoever scheduled it', async () => {
    fixture.destroy();
    told = DUE;
    await open();
    expect(active()).toBe('Desliga às 22:00');
    expect(root.querySelector('.schedule-active .left')?.textContent).toBe('em 1 h');
  });

  it('cancels only the schedule on screen', async () => {
    fixture.destroy();
    told = DUE;
    await open();
    await tap('Cancelar agendamento');
    expect(store.power).toHaveBeenCalledExactlyOnceWith('CANCEL_SHUTDOWN', false, 'c1');
    expect(active()).toBeUndefined();
  });

  it('a refusal keeps the question open, says that nothing changed and shows nothing as scheduled', async () => {
    schedulePowerOff.mockResolvedValue({
      failure: { kind: 'failed', message: 'O PC não conseguiu fazer isso.' },
      schedule: null,
    });
    await tap('1 h');
    await tap('Agendar para 22:00');
    await tap('Agendar');
    expect(question()?.querySelector('.error')?.textContent).toBe(
      'O PC não conseguiu fazer isso. Nada mudou no agendamento.',
    );
    expect(active()).toBeUndefined();
  });

  it('without an answer it does not say that it scheduled, nor that it did not', async () => {
    schedulePowerOff.mockResolvedValue({ failure: FAILURE, schedule: null });
    await tap('1 h');
    await tap('Agendar para 22:00');
    await tap('Agendar');
    expect(question()?.querySelector('.error')?.textContent).toBe(
      'O PC está desconectado. Não deu para confirmar o agendamento: vale o que aparecer aqui.',
    );
    expect(active()).toBeUndefined();
  });

  it('with the API gone too, still never shows as scheduled what the PC did not accept', async () => {
    schedulePowerOff.mockResolvedValue({ failure: FAILURE, schedule: null });
    await tap('1 h');
    await tap('Agendar para 22:00');
    get.mockReturnValueOnce(throwError(() => new Error('sem rede')));
    await tap('Agendar');
    expect(question()?.querySelector('.error')).not.toBeNull();
    expect(active()).toBeUndefined();
  });

  it('without an answer, but with the PC telling the API that it accepted, shows the schedule', async () => {
    schedulePowerOff.mockImplementation(() => {
      told = DUE;
      return Promise.resolve({ failure: FAILURE, schedule: null });
    });
    await tap('1 h');
    await tap('Agendar para 22:00');
    await tap('Agendar');
    expect(question()).toBeNull();
    expect(active()).toBe('Desliga às 22:00');
    expect(alert()).toBeUndefined();
  });

  it('a cancel that failed keeps the schedule on screen and says so', async () => {
    fixture.destroy();
    told = DUE;
    await open();
    store.power.mockResolvedValueOnce(FAILURE);
    await tap('Cancelar agendamento');
    expect(active()).toBe('Desliga às 22:00');
    expect(alert()).toContain('Não deu para confirmar o agendamento');
  });

  it.each([
    ['cancelled', 'O desligamento foi cancelado na tela do PC.'],
    ['refused', 'O Windows recusou desligar. O PC segue ligado.'],
    ['lost', 'O PC passou da hora suspenso ou com o agente parado. Ele não vai desligar.'],
  ] as const)('says what happened when the schedule was %s', async (outcome, text) => {
    fixture.destroy();
    told = DUE;
    await open();
    const at = NOW.toISOString();
    store.powerOutcome.set({ countdownId: 'outra', action: 'SHUTDOWN', outcome, at });
    await settle();
    expect(alert()).toBeUndefined();
    told = null;
    store.powerOutcome.set({ countdownId: 'c1', action: 'SHUTDOWN', outcome, at });
    await settle();
    expect(active()).toBeUndefined();
    expect(alert()).toBe(text);
  });

  it('shutting down now takes the place of the schedule', async () => {
    fixture.destroy();
    told = DUE;
    await open();
    store.startCountdown.mockResolvedValue({ failure: null, countdownId: 'agora' });
    await tap('Desligar');
    expect(active()).toBeUndefined();
    expect(root.querySelector('.cancel')).not.toBeNull();
  });

  it('another PC coming into use takes the question and the schedule away', async () => {
    await tap('1 h');
    await tap('Agendar para 22:00');
    inUse.set('pc-2');
    await settle();
    expect(question()).toBeNull();
    expect(root.querySelector('.schedule-confirm')).toBeNull();
    expect(active()).toBeUndefined();
  });
});
