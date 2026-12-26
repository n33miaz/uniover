import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { SessionState, type AccountRole } from '../../../core/session/session-state';
import { PcWakeApi, type WakeOutcome } from '../data/pc-wake';
import { PcSharing } from '../data/pc-sharing';
import { status } from '../pc-test-kit';
import { PcWake } from './pc-wake';

const DESK = { id: 'pc-desk', name: 'Desk', online: false, current: true };
const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook', online: true, current: false };
const STUDIO = { id: 'pc-studio', name: 'Studio', online: true, current: false };

function setup(
  initial: Partial<PcStatus> = {},
  role: AccountRole = 'owner',
  /** The PCs of the list that are somebody else's. */
  shared: readonly string[] = [],
) {
  const current = signal<PcStatus | null>(
    status({
      online: false,
      agentId: DESK.id,
      name: DESK.name,
      pcs: [DESK, NOTEBOOK],
      ...initial,
    }),
  );
  const inUse = signal<string | null>(DESK.id);
  const refresh = vi.fn(() => Promise.resolve(true));
  const wake = vi.fn<PcWakeApi['wake']>(() => Promise.resolve({ ok: true, message: 'Enviado.' }));
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: { status: current.asReadonly(), inUse, refresh } },
      { provide: PcWakeApi, useValue: { wake } },
      {
        provide: PcSharing,
        useValue: {
          inUse: () => shared.find((id) => id === inUse()) ?? null,
          find: (id: string) => shared.find((item) => item === id) ?? null,
        },
      },
      { provide: SessionState, useValue: { isAuthenticated: () => true, role: () => role } },
    ],
  });
  const fixture = TestBed.createComponent(PcWake);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const buttons = () => [...root.querySelectorAll('button')];
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  return { fixture, root, buttons, settle, current, inUse, refresh, wake };
}

describe('PcWake', () => {
  it('offers each connected PC of the account and sends the request through the one touched', async () => {
    const { root, buttons, settle, wake, refresh } = setup({ pcs: [DESK, NOTEBOOK, STUDIO] });
    expect(root.hidden).toBe(false);
    expect(buttons().map((button) => button.textContent?.trim())).toEqual([
      'Ligar Usando Notebook',
      'Ligar Usando Studio',
    ]);
    buttons()[1].click();
    await settle();
    expect(wake).toHaveBeenCalledExactlyOnceWith(
      { id: DESK.id, name: DESK.name },
      { id: STUDIO.id, name: STUDIO.name },
    );
    expect(root.querySelector('[role="status"] .ui-notice.ok')?.textContent).toContain('Enviado.');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('neither wakes the PC of somebody else nor asks it to wake another one', () => {
    expect(setup({}, 'owner', [NOTEBOOK.id]).root.hidden).toBe(true);
    TestBed.resetTestingModule();
    expect(setup({}, 'owner', [DESK.id]).root.hidden).toBe(true);
  });

  it.each<[string, Partial<PcStatus>, AccountRole]>([
    ['to a guest', {}, 'guest'],
    ['without another connected PC', { pcs: [DESK, { ...NOTEBOOK, online: false }] }, 'owner'],
    ['while the PC in use is connected', { online: true }, 'owner'],
    [
      'with an API that does not identify the PCs',
      { pcs: [{ name: 'Notebook', online: true, current: false }] },
      'owner',
    ],
  ])('shows nothing %s', (_case, initial, role) => {
    const { root, buttons } = setup(initial, role);
    expect(root.hidden).toBe(true);
    expect(buttons()).toEqual([]);
  });

  it('sends one request at a time', async () => {
    const { fixture, buttons, settle, wake } = setup();
    let answer!: (outcome: WakeOutcome) => void;
    wake.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    buttons()[0].click();
    buttons()[0].click();
    fixture.detectChanges();
    expect(buttons()[0].disabled).toBe(true);
    expect(wake).toHaveBeenCalledOnce();
    answer({ ok: true, message: 'Enviado.' });
    await settle();
    expect(buttons()[0].disabled).toBe(false);
  });

  it('keeps the refusal on the screen and reads the PCs again', async () => {
    const { root, buttons, settle, wake, refresh, current } = setup();
    wake.mockResolvedValueOnce({ ok: false, message: 'Notebook não está mais conectado.' });
    buttons()[0].click();
    await settle();
    expect(refresh).toHaveBeenCalledOnce();
    current.update((value) => value && { ...value, pcs: [DESK, { ...NOTEBOOK, online: false }] });
    await settle();
    expect(buttons()).toEqual([]);
    expect(root.hidden).toBe(false);
    expect(root.querySelector('.ui-notice.bad')?.textContent).toContain('não está mais conectado');
  });

  it('drops an answer about a PC that is no longer the one in use', async () => {
    const { root, buttons, settle, wake, inUse } = setup({ pcs: [DESK, NOTEBOOK, STUDIO] });
    let answer!: (outcome: WakeOutcome) => void;
    wake.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    buttons()[0].click();
    inUse.set('pc-other');
    answer({ ok: false, message: 'Antiga.' });
    await settle();
    expect(root.textContent).not.toContain('Antiga.');
    expect(buttons().every((button) => !button.disabled)).toBe(true);
  });
});
