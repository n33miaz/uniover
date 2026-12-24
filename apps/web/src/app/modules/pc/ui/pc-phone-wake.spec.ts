import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { UniOverWakeInfo } from '../../../core/native/native-plugins';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { PhoneWake } from '../data/phone-wake';
import { status } from '../pc-test-kit';
import { PC_PHONE_WAKE, PcPhoneWake } from './pc-phone-wake';

const READY: UniOverWakeInfo = {
  version: 1,
  known: true,
  localNetwork: true,
  needsPermission: false,
};

async function setup(first: UniOverWakeInfo | null, online = false) {
  const current = signal<PcStatus | null>(status({ online, agentId: 'pc-desk', name: 'Desk' }));
  const inUse = signal<string | null>('pc-desk');
  const refresh = vi.fn(() => Promise.resolve(true));
  const info = vi.fn(() => Promise.resolve(first));
  const wake = vi.fn<PhoneWake['wake']>(() => Promise.resolve(null));
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: { status: current.asReadonly(), inUse, refresh } },
      { provide: PhoneWake, useValue: { info, wake } },
    ],
  });
  const fixture = TestBed.createComponent(PcPhoneWake);
  const root = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    fixture.detectChanges();
  };
  await settle();
  const button = () => root.querySelector('button');
  return { fixture, root, button, settle, current, inUse, refresh, info, wake };
}

describe('PcPhoneWake', () => {
  afterEach(() => vi.useRealTimers());

  it('offers to turn on a PC that is off, only on the same network', async () => {
    const { root, button } = await setup(READY);
    expect(root.hidden).toBe(false);
    expect(button()?.textContent?.trim()).toBe('Ligar o PC');
    expect(button()?.disabled).toBe(false);
    expect(root.textContent).toContain('só funciona com o celular na mesma rede do PC');
    expect(root.textContent).not.toContain('Android');
  });

  it('says beforehand that Android will ask for the local network', async () => {
    const { root } = await setup({ ...READY, needsPermission: true });
    expect(root.textContent).toContain('O Android vai pedir acesso à rede local');
  });

  it.each<[string, UniOverWakeInfo | null, boolean]>([
    ['in a browser', null, false],
    ['for a PC this phone does not know', { ...READY, known: false }, false],
    ['while the PC is on', READY, true],
  ])('shows nothing %s', async (_case, info, online) => {
    const { root, button } = await setup(info, online);
    expect(root.hidden).toBe(true);
    expect(button()).toBeNull();
  });

  it('away from a local network waits for one, and looks again when the person comes back', async () => {
    const { root, button, settle, info } = await setup({ ...READY, localNetwork: false });
    expect(button()?.disabled).toBe(true);
    expect(root.textContent).toContain('Conecte o celular à mesma rede do PC');
    info.mockResolvedValue(READY);
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(button()?.disabled).toBe(false);
  });

  it('waits for the PC to appear, and says what to check when it does not', async () => {
    vi.useFakeTimers();
    const { fixture, root, button, settle, refresh, wake } = await setup(READY);
    const { pollMs, waitMs } = TestBed.inject(PC_PHONE_WAKE);
    button()!.click();
    await settle();
    expect(wake).toHaveBeenCalledExactlyOnceWith('pc-desk');
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Esperando o PC conectar');
    vi.advanceTimersByTime(pollMs * 2);
    expect(refresh).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(waitMs);
    await settle();
    expect(root.querySelector('[role="status"]')?.textContent).toContain('ainda não apareceu');
    const reads = refresh.mock.calls.length;
    vi.advanceTimersByTime(waitMs);
    expect(refresh).toHaveBeenCalledTimes(reads);

    button()!.click();
    await settle();
    fixture.destroy();
    vi.advanceTimersByTime(waitMs);
    expect(refresh).toHaveBeenCalledTimes(reads);
  });

  it('leaves when the PC appears', async () => {
    vi.useFakeTimers();
    const { root, button, settle, current, refresh } = await setup(READY);
    button()!.click();
    await settle();
    current.set(status({ online: true, agentId: 'pc-desk', name: 'Desk' }));
    await settle();
    expect(root.hidden).toBe(true);
    vi.advanceTimersByTime(TestBed.inject(PC_PHONE_WAKE).waitMs);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('does not wait when the person left before the answer', async () => {
    vi.useFakeTimers();
    const { fixture, button, settle, wake, refresh } = await setup(READY);
    let answer!: (code: string | null) => void;
    wake.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    button()!.click();
    await settle();
    fixture.destroy();
    answer(null);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    vi.advanceTimersByTime(60_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ['no_network', 'Conecte o celular à mesma rede do PC'],
    ['permission', 'permita o acesso à rede local'],
    ['rate_limited', 'Espere alguns segundos'],
    ['failed', 'Não foi possível enviar o pedido'],
  ])('explains the refusal %s and does not wait', async (code, text) => {
    vi.useFakeTimers();
    const { root, button, settle, wake, refresh } = await setup(READY);
    wake.mockResolvedValueOnce(code);
    button()!.click();
    await settle();
    expect(root.querySelector('.ui-notice.bad')?.textContent).toContain(text);
    expect(button()?.disabled).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('drops the answer about a PC that is no longer the one in use', async () => {
    const { root, button, settle, wake, inUse } = await setup(READY);
    let answer!: (code: string | null) => void;
    wake.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    button()!.click();
    await settle();
    expect(button()?.disabled).toBe(true);
    inUse.set('pc-other');
    await settle();
    answer('failed');
    await settle();
    expect(root.querySelector('.ui-notice')).toBeNull();
    expect(button()?.disabled).toBe(false);
  });
});
