import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  PcAvailability,
  type PcStartupProtector,
  type PcStatus,
} from '../../../core/modules/pc-availability';
import { AccountScope } from '../../../core/session/account-scope';
import {
  PC_STARTUP_WAIT_MS,
  PcStartupWait,
  restartText,
  startupText,
  waitingText,
} from './pc-bitlocker';

const WAIT = 1_000;
const DESK = 'pc-desk';
const NOTEBOOK = 'pc-notebook';

/** A reading of the API: whether each PC is connected, with the first one being the selected PC. */
function reading(selected: string, online: Readonly<Record<string, boolean>>): PcStatus {
  return {
    available: true,
    agentId: selected,
    online: online[selected],
    pcs: Object.entries(online).map(([id, on]) => ({ id, online: on })),
  } as unknown as PcStatus;
}

function setup() {
  const status = signal<PcStatus | null>(reading(DESK, { [DESK]: true, [NOTEBOOK]: true }));
  const inUse = signal<string | null>(DESK);
  const account = signal<string | null>('person');
  const refresh = vi.fn(() => Promise.resolve(true));
  TestBed.configureTestingModule({
    providers: [
      { provide: PC_STARTUP_WAIT_MS, useValue: WAIT },
      { provide: AccountScope, useValue: { id: account } },
      { provide: PcAvailability, useValue: { status, inUse, refresh } },
    ],
  });
  const wait = TestBed.inject(PcStartupWait);
  TestBed.tick();

  /** The next reading, with `selected` as the PC in use. */
  const answer = (desk: boolean, notebook = true, selected = DESK) => {
    inUse.set(selected);
    status.set(reading(selected, { [DESK]: desk, [NOTEBOOK]: notebook }));
    TestBed.tick();
  };
  const elapse = async (ms = WAIT) => {
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  };
  const begin = (pc: string | null, protector: PcStartupProtector | undefined = 'pin') => {
    wait.begin(pc, protector);
    TestBed.tick();
  };
  return { wait, status, account, refresh, answer, elapse, begin };
}

describe('BitLocker texts', () => {
  it.each<[PcStartupProtector, string, string, string]>([
    [
      'pin',
      'Este PC pede o PIN do BitLocker ao ligar. Digite o PIN no próprio PC. Depois, você controla por aqui.',
      'O PC pode estar esperando o PIN do BitLocker. Digite o PIN no próprio PC.',
      'Alguém precisa estar no PC para digitar o PIN do BitLocker.',
    ],
    [
      'password',
      'Este PC pede a senha do BitLocker ao ligar. Digite a senha no próprio PC. Depois, você controla por aqui.',
      'O PC pode estar esperando a senha do BitLocker. Digite a senha no próprio PC.',
      'Alguém precisa estar no PC para digitar a senha do BitLocker.',
    ],
    [
      'usb',
      'Este PC pede o pendrive do BitLocker ao ligar. Conecte o pendrive no próprio PC. Depois, você controla por aqui.',
      'O PC pode estar esperando o pendrive do BitLocker. Conecte o pendrive no próprio PC.',
      'Alguém precisa estar no PC para conectar o pendrive do BitLocker.',
    ],
  ])('words the %s protector', (protector, startup, waiting, restart) => {
    expect(startupText(protector)).toBe(startup);
    expect(waitingText(protector)).toBe(waiting);
    expect(restartText(protector)).toBe(restart);
  });
});

describe('PcStartupWait', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('says what the PC may be waiting for only after the whole wait', async () => {
    const { wait, begin, answer, elapse } = setup();

    begin(DESK, 'password');
    answer(false);
    await elapse(WAIT - 1);
    expect(wait.waitingFor()).toBeNull();

    await elapse(1);
    expect(wait.waitingFor()).toBe('password');
  });

  it('follows a PC that was already off when asked to start', async () => {
    const { wait, begin, answer, elapse } = setup();
    answer(false);

    begin(DESK, 'usb');
    await elapse();

    expect(wait.waitingFor()).toBe('usb');
  });

  it('forgets a PC that comes back before the wait ends', async () => {
    const { wait, refresh, begin, answer, elapse } = setup();

    begin(DESK);
    answer(false);
    answer(true);
    await elapse();
    answer(false);

    expect(wait.waitingFor()).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('forgets a late PC when it reconnects', async () => {
    const { wait, begin, answer, elapse } = setup();
    begin(DESK);
    answer(false);
    await elapse();

    answer(true);
    answer(false);

    expect(wait.waitingFor()).toBeNull();
  });

  it('forgets a PC that answers and was never seen off', async () => {
    const { wait, refresh, begin, answer, elapse } = setup();

    begin(DESK);
    answer(true);
    await elapse();
    answer(false);

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(wait.waitingFor()).toBeNull();
  });

  it('keeps the wait when the last read fails, even with an online state held', async () => {
    const { wait, refresh, begin, answer, elapse } = setup();
    refresh.mockResolvedValue(false);

    begin(DESK);
    await elapse();
    expect(wait.waitingFor()).toBeNull();

    answer(false);
    expect(wait.waitingFor()).toBe('pin');
  });

  it('keeps the wait when there is no state to read at the end', async () => {
    const { wait, status, begin, answer, elapse } = setup();

    begin(DESK);
    status.set(null);
    await elapse();
    expect(wait.waitingFor()).toBeNull();

    answer(false);
    expect(wait.waitingFor()).toBe('pin');
  });

  it('tracks each PC on its own', async () => {
    const { wait, begin, answer, elapse } = setup();

    begin(DESK, 'pin');
    await elapse(WAIT / 2);
    begin(NOTEBOOK, 'usb');
    answer(false, false);
    await elapse(WAIT / 2);
    expect(wait.waitingFor()).toBe('pin');
    answer(false, false, NOTEBOOK);
    expect(wait.waitingFor()).toBeNull();

    await elapse(WAIT / 2);
    expect(wait.waitingFor()).toBe('usb');
    answer(false, true, NOTEBOOK);
    answer(false, false, NOTEBOOK);
    expect(wait.waitingFor()).toBeNull();
    answer(false, false);
    expect(wait.waitingFor()).toBe('pin');
  });

  it('forgets an unselected PC that reconnects', async () => {
    const { wait, begin, answer, elapse } = setup();

    begin(NOTEBOOK);
    answer(true, false);
    answer(true, true);
    await elapse();
    answer(true, false, NOTEBOOK);

    expect(wait.waitingFor()).toBeNull();
  });

  it('leaves the wait alone when a reading does not mention the PC', async () => {
    const { wait, status, begin, answer, elapse } = setup();
    begin(NOTEBOOK);
    answer(true, false);

    status.set(reading(DESK, { [DESK]: true }));
    TestBed.tick();
    await elapse();
    answer(true, false, NOTEBOOK);

    expect(wait.waitingFor()).toBe('pin');
  });

  it('cancels the timer of a forgotten PC and keeps the others', async () => {
    const { wait, refresh, begin, answer, elapse } = setup();
    begin(DESK);
    begin(NOTEBOOK, 'usb');
    answer(false, false);

    wait.forget(DESK);
    await elapse();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(wait.waitingFor()).toBeNull();
    answer(false, false, NOTEBOOK);
    expect(wait.waitingFor()).toBe('usb');
  });

  it('restarts the wait when the same PC is asked again', async () => {
    const { wait, begin, answer, elapse } = setup();
    begin(DESK, 'pin');
    answer(false);
    await elapse(WAIT / 2);

    begin(DESK, 'password');
    await elapse(WAIT / 2);
    expect(wait.waitingFor()).toBeNull();

    await elapse(WAIT / 2);
    expect(wait.waitingFor()).toBe('password');
  });

  it('drops the previous wait when the PC no longer asks for a secret', async () => {
    const { wait, refresh, begin, answer, elapse } = setup();
    begin(DESK);
    answer(false);

    wait.begin(DESK, undefined);
    await elapse();

    expect(wait.waitingFor()).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('ignores requests without a PC', async () => {
    const { wait, refresh, begin, elapse } = setup();

    begin(null);
    wait.forget(null);

    await elapse();

    expect(refresh).not.toHaveBeenCalled();
    expect(wait.waitingFor()).toBeNull();
  });

  it.each([
    ['forgotten', undefined],
    ['asked again', 'usb' as const],
  ])('discards an expiry whose PC was %s during the last read', async (_case, protector) => {
    const { wait, refresh, begin, answer, elapse } = setup();
    let finish: (answered: boolean) => void = () => undefined;
    refresh.mockReturnValueOnce(new Promise<boolean>((resolve) => (finish = resolve)));
    begin(DESK);
    answer(false);
    await elapse();

    begin(DESK, protector);
    finish(true);
    await elapse(0);

    expect(wait.waitingFor()).toBeNull();
  });

  it('does not hand the wait to another account', async () => {
    const { wait, account, refresh, begin, answer, elapse } = setup();
    begin(DESK);
    answer(false);

    account.set('someone-else');
    TestBed.tick();
    account.set('person');
    await elapse();

    expect(refresh).not.toHaveBeenCalled();
    expect(wait.waitingFor()).toBeNull();
  });
});
