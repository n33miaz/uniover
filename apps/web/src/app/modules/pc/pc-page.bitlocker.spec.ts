import { computed, signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PcChoice } from '../../core/direct/pc-choice';
import {
  PcAvailability,
  type PcStartupProtector,
  type PcStatus,
} from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { PC_STARTUP_WAIT_MS, PcStartupWait } from './data/pc-bitlocker';
import { PcStore } from './data/pc-store';
import { PcWakeApi } from './data/pc-wake';
import { PhoneWake } from './data/phone-wake';
import { PcPage } from './pc-page';
import { FAILURE, createFakePcStore, status } from './pc-test-kit';
import { PcPowerWindow } from './pages/power.page';
import { PcPhoneWake } from './ui/pc-phone-wake';
import { PcWake } from './ui/pc-wake';

const DESK = { id: 'pc-desk', name: 'Desk' };
const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook' };
const WAIT = 1_000;

function setup(startupProtector?: PcStartupProtector, online = true) {
  const store = createFakePcStore(online ? 'ready' : 'offline');
  store.capabilities.set(['pc.power.v2', 'pc.power.cancel.v1']);
  store.startCountdown.mockResolvedValue({ failure: null, countdownId: 'c1' });
  const of = (pc: typeof DESK, on: boolean, protector?: PcStartupProtector) =>
    status({
      agentId: pc.id,
      name: pc.name,
      online: on,
      pcs: [
        { ...DESK, online: on, current: true },
        { ...NOTEBOOK, online: true, current: false },
      ],
      ...(protector ? { startupProtector: protector } : {}),
    });
  const current = signal<PcStatus | null>(of(DESK, online, startupProtector));
  const info = { version: 1, known: true, localNetwork: true, needsPermission: false };
  const phoneWake = vi.fn(() => Promise.resolve<string | null>(null));
  const wake = vi.fn(() => Promise.resolve({ ok: true, message: 'Enviado.' }));
  const refresh = vi.fn(() => Promise.resolve(true));
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: PC_STARTUP_WAIT_MS, useValue: WAIT },
      { provide: PcStore, useValue: store },
      { provide: PcWakeApi, useValue: { wake } },
      { provide: PhoneWake, useValue: { info: () => Promise.resolve(info), wake: phoneWake } },
      {
        provide: PcAvailability,
        useValue: {
          status: current.asReadonly(),
          capabilities: () => [],
          inUse: computed(() => current()?.agentId ?? null),
          refresh,
        },
      },
    ],
  });
  const session = TestBed.inject(SessionState);
  session.setToken('token', 600);
  session.setUser({
    id: 'person',
    email: 'person@example.com',
    displayName: 'person',
    role: 'owner',
  });
  TestBed.inject(PcChoice);
  /** The next answer of the API about a PC. */
  const answer = (pc: typeof DESK, on: boolean, protector?: PcStartupProtector) => {
    current.set(of(pc, on, protector));
    TestBed.tick();
  };
  const signIn = (id: string) => {
    session.setUser({ id, email: `${id}@example.com`, displayName: id, role: 'owner' });
    TestBed.tick();
  };
  return { store, answer, refresh, signIn, phoneWake, wake, wait: TestBed.inject(PcStartupWait) };
}

function render<T>(type: Type<T>) {
  const fixture = TestBed.createComponent(type);
  const root = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  const tap = async (text: string) => {
    const label = (button: Element) =>
      (button.querySelector('.opt-title') ?? button).textContent?.replace(/\s+/g, ' ').trim();
    const found = [...root.querySelectorAll('button')].filter((button) => label(button) === text);
    if (found.length === 0) throw new Error(`no button "${text}" in: ${root.innerHTML}`);
    found.at(-1)!.click();
    await settle();
  };
  fixture.detectChanges();
  return { fixture, root, settle, tap };
}

async function restart(root: ReturnType<typeof render>) {
  await root.tap('Reiniciar');
  await root.tap('Reiniciar');
}

describe('a PC that asks for a BitLocker secret to start', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it.each<[PcStartupProtector, string]>([
    ['pin', 'Este PC pede o PIN do BitLocker ao ligar. Digite o PIN no próprio PC.'],
    ['password', 'Este PC pede a senha do BitLocker ao ligar. Digite a senha no próprio PC.'],
    ['usb', 'Este PC pede o pendrive do BitLocker ao ligar. Conecte o pendrive no próprio PC.'],
  ])('is told in the power options (%s)', (protector, text) => {
    setup(protector);
    expect(render(PcPowerWindow).root.querySelector('.ui-notice')?.textContent).toBe(
      `${text} Depois, você controla por aqui.`,
    );
  });

  it.each<[PcStartupProtector, string]>([
    ['pin', 'Alguém precisa estar no PC para digitar o PIN do BitLocker.'],
    ['password', 'Alguém precisa estar no PC para digitar a senha do BitLocker.'],
    ['usb', 'Alguém precisa estar no PC para conectar o pendrive do BitLocker.'],
  ])('needs somebody there, said before a restart (%s)', async (protector, text) => {
    const { store } = setup(protector);
    const page = render(PcPowerWindow);
    await page.tap('Reiniciar');
    const sheet = page.root.querySelector('app-pc-confirm-sheet');
    expect(sheet?.textContent).toContain('Em alguns segundos o PC reinicia');
    expect(sheet?.textContent).toContain(text);
    expect(store.startCountdown).not.toHaveBeenCalled();
  });

  it('says nothing about it for a PC that asks for nothing or did not say', async () => {
    const { answer, wait } = setup();
    const page = render(PcPowerWindow);
    expect(page.root.textContent).not.toContain('BitLocker');
    await page.tap('Reiniciar');
    expect(page.root.textContent).not.toContain('BitLocker');
    await page.tap('Reiniciar');
    answer(DESK, false);
    await vi.advanceTimersByTimeAsync(WAIT * 10);
    expect(wait.waitingFor()).toBeNull();
  });

  it.each<[PcStartupProtector, string]>([
    ['pin', 'O PC pode estar esperando o PIN do BitLocker. Digite o PIN no próprio PC.'],
    ['password', 'O PC pode estar esperando a senha do BitLocker. Digite a senha no próprio PC.'],
    ['usb', 'O PC pode estar esperando o pendrive do BitLocker. Conecte o pendrive no próprio PC.'],
  ])('may be waiting for it when it does not come back (%s)', async (protector, text) => {
    const { answer, wait } = setup(protector, false);
    const page = render(PcPage);
    const notice = () => page.root.querySelector('.empty > .ui-notice');
    wait.begin(DESK.id, protector);
    await page.settle();
    expect(notice()).toBeNull();
    await vi.advanceTimersByTimeAsync(WAIT);
    await page.settle();
    expect(notice()?.textContent).toBe(text);
    expect(notice()?.getAttribute('role')).toBe('status');

    answer(DESK, true, protector);
    answer(DESK, false, protector);
    await page.settle();
    expect(notice()).toBeNull();
  });

  it('is off for another reason: nothing is said without a request from the app', async () => {
    setup('pin', false);
    const page = render(PcPage);
    await vi.advanceTimersByTimeAsync(WAIT * 10);
    await page.settle();
    expect(page.root.textContent).not.toContain('BitLocker');
  });

  it('is followed after a restart, until it comes back', async () => {
    const { answer, wait } = setup('pin');
    await restart(render(PcPowerWindow));
    answer(DESK, false, 'pin');
    expect(wait.waitingFor()).toBeNull();
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(wait.waitingFor()).toBe('pin');
    answer(DESK, true, 'pin');
    expect(wait.waitingFor()).toBeNull();
    answer(DESK, false, 'pin');
    expect(wait.waitingFor()).toBeNull();
  });

  it('is not followed once the restart is cancelled, refused by the API or lost on the PC', async () => {
    const { store, answer, wait } = setup('pin');
    const page = render(PcPowerWindow);
    await restart(page);
    await page.tap('Cancelar reinício');
    expect(store.power).toHaveBeenCalledExactlyOnceWith('CANCEL_SHUTDOWN', false, 'c1');
    answer(DESK, false, 'pin');
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(wait.waitingFor()).toBeNull();

    answer(DESK, true, 'pin');
    store.startCountdown.mockResolvedValueOnce({ failure: FAILURE, countdownId: null });
    await restart(page);
    answer(DESK, false, 'pin');
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(wait.waitingFor()).toBeNull();
  });

  it('is dropped when the PC never went away after the restart was asked', async () => {
    const { answer, wait } = setup('pin');
    const page = render(PcPowerWindow);
    await restart(page);
    page.fixture.destroy();
    await vi.advanceTimersByTimeAsync(WAIT);
    answer(DESK, false, 'pin');
    expect(wait.waitingFor()).toBeNull();
  });

  it('is dropped at the end of the wait when another PC is selected and it never went away', async () => {
    const { answer, wait } = setup('pin');
    await restart(render(PcPowerWindow));
    answer(NOTEBOOK, true);
    await vi.advanceTimersByTimeAsync(WAIT);
    answer(NOTEBOOK, false);
    answer(DESK, false, 'pin');
    expect(wait.waitingFor()).toBeNull();
  });

  it('is dropped by a later list that shows it online while another PC is selected', async () => {
    const { answer, refresh, wait } = setup('pin');
    await restart(render(PcPowerWindow));
    answer(NOTEBOOK, true);
    refresh.mockResolvedValueOnce(false);
    await vi.advanceTimersByTimeAsync(WAIT);
    answer(NOTEBOOK, true);
    answer(NOTEBOOK, false);
    answer(DESK, false, 'pin');
    expect(wait.waitingFor()).toBeNull();
  });

  it('is dropped when it comes back while another PC is selected', async () => {
    const { answer, wait } = setup('pin');
    await restart(render(PcPowerWindow));
    answer(NOTEBOOK, false);
    answer(NOTEBOOK, true);
    answer(NOTEBOOK, false);
    answer(DESK, false, 'pin');
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(wait.waitingFor()).toBeNull();
  });

  it('asks the API again before taking the PC as never gone', async () => {
    const { answer, refresh, wait } = setup('pin');
    await restart(render(PcPowerWindow));
    refresh.mockImplementationOnce(() => {
      answer(DESK, false, 'pin');
      return Promise.resolve(true);
    });
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(wait.waitingFor()).toBe('pin');
  });

  it('keeps following when the API does not answer at the end of the wait', async () => {
    const { answer, refresh, wait } = setup('pin');
    await restart(render(PcPowerWindow));
    refresh.mockResolvedValueOnce(false);
    await vi.advanceTimersByTimeAsync(WAIT);
    answer(DESK, false, 'pin');
    expect(wait.waitingFor()).toBe('pin');
  });

  it('is not followed once the PC reports the restart as lost', async () => {
    const { store, answer, wait } = setup('pin');
    const page = render(PcPowerWindow);
    await restart(page);
    store.powerOutcome.set({
      countdownId: 'c1',
      action: 'RESTART',
      outcome: 'lost',
      at: '2026-01-01T00:00:00Z',
    });
    await page.settle();
    answer(DESK, false, 'pin');
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(wait.waitingFor()).toBeNull();
  });

  it.each([
    ['during the wait', 0],
    ['after the notice', WAIT],
  ])('is forgotten when the account changes %s', async (_when, before) => {
    const { answer, signIn, wait } = setup('pin', false);
    wait.begin(DESK.id, 'pin');
    await vi.advanceTimersByTimeAsync(before);
    signIn('other');
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(wait.waitingFor()).toBeNull();

    signIn('person');
    answer(DESK, false, 'pin');
    expect(wait.waitingFor()).toBeNull();
  });

  it('is the only one of two PCs that gets the notice', async () => {
    const { answer, wait } = setup('pin');
    const page = render(PcPowerWindow);
    await restart(page);
    answer(DESK, false, 'pin');
    await vi.advanceTimersByTimeAsync(WAIT);
    answer(NOTEBOOK, false);
    await page.settle();
    expect(wait.waitingFor()).toBeNull();
    expect(page.root.textContent).not.toContain('BitLocker');
    answer(DESK, false, 'pin');
    expect(wait.waitingFor()).toBe('pin');
  });

  it.each([
    ['another PC', PcWake, 'Ligar Usando Notebook'],
    ['this phone', PcPhoneWake, 'Ligar o PC'],
  ] as const)('is followed when it is turned on by %s', async (_by, type, button) => {
    const { wait } = setup('usb', false);
    const page = render<unknown>(type);
    await page.settle();
    await page.tap(button);
    expect(wait.waitingFor()).toBeNull();
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(wait.waitingFor()).toBe('usb');
    page.fixture.destroy();
  });

  it('is not followed when the request to turn on did not leave', async () => {
    const { wait, wake, phoneWake } = setup('pin', false);
    wake.mockResolvedValueOnce({ ok: false, message: 'Falhou.' });
    phoneWake.mockResolvedValueOnce('no_network');
    const byPc = render(PcWake);
    await byPc.tap('Ligar Usando Notebook');
    const byPhone = render(PcPhoneWake);
    await byPhone.settle();
    await byPhone.tap('Ligar o PC');
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(wait.waitingFor()).toBeNull();
  });
});
