import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { PcSharing } from '../data/pc-sharing';
import type { PcAccess } from '../data/pc-share-api';
import { status } from '../pc-test-kit';
import { PcListSheet } from './pc-list-sheet';

const DESK = { id: 'pc-desk', name: 'Desk', online: true, current: true };
const LAPTOP = { id: 'pc-laptop', name: 'Laptop', online: false, current: false };
const SHARED: PcAccess = {
  id: LAPTOP.id,
  name: LAPTOP.name,
  shared: true,
  ownerName: 'Ana',
  scopes: [],
};

function setup(initial: PcStatus | null, shared: readonly PcAccess[] = []) {
  const current = signal(initial);
  const list = signal(shared);
  const use = vi.fn(() => Promise.resolve(true));
  const leave = vi.fn<(id: string) => Promise<void>>(() => Promise.resolve());
  const refresh = vi.fn(() => Promise.resolve());
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      {
        provide: PcAvailability,
        useValue: { status: current, inUse: () => current()?.agentId ?? null, use },
      },
      {
        provide: PcSharing,
        useValue: {
          shared: list,
          find: (id?: string) => list().find((pc) => pc.id === id),
          leave,
          refresh,
        },
      },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(PcListSheet);
  fixture.componentRef.setInput('title', 'My PC');
  const closed = vi.fn();
  fixture.componentInstance.closed.subscribe(closed);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, root, use, leave, refresh, closed, navigate };
}

const text = (element: Element | null | undefined) =>
  element?.textContent?.replace(/\s+/g, ' ').trim();
const rows = (root: HTMLElement) => [...root.querySelectorAll('li')];
const options = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
];
const button = (root: ParentNode, label: string) =>
  [...root.querySelectorAll('button')].find((candidate) => text(candidate) === label)!;
const question = (root: HTMLElement) => root.querySelector('app-pc-confirm-sheet');
const escape = (root: HTMLElement, selector: string) =>
  root.querySelector(selector)!.dispatchEvent(new Event('cancel', { cancelable: true }));

describe('PcListSheet list', () => {
  it('opens as a modal dialog named after the list', () => {
    const { root } = setup(status());
    const dialog = root.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('aria-label')).toBe('Seus PCs');
  });

  it.each([
    [true, 'Conectado'],
    [false, 'Sem Conexão'],
  ])('shows the header name when the API lists no PCs (online: %s)', (online, label) => {
    const { root } = setup(status({ online }));
    expect(rows(root)).toHaveLength(1);
    expect(text(rows(root)[0].querySelector('b'))).toBe('My PC');
    expect(text(rows(root)[0].querySelector('small'))).toBe(label);
    expect(rows(root)[0].getAttribute('aria-current')).toBe('true');
    expect(root.querySelector('p')).toBeNull();
  });

  it('keeps the plain list and its rule when the API does not identify the PCs', () => {
    const { root } = setup(
      status({
        pcs: [
          { name: 'Desk', online: true, current: true },
          { name: 'Laptop', online: false, current: false },
        ],
      }),
    );
    expect(rows(root).map((row) => text(row.querySelector('b')))).toEqual(['Desk', 'Laptop']);
    expect(rows(root).map((row) => row.getAttribute('aria-current'))).toEqual(['true', null]);
    expect(rows(root).map((row) => row.querySelector('app-tv-icon') !== null)).toEqual([
      true,
      false,
    ]);
    expect(text(root.querySelector('p'))).toBe('O controle usa o PC que está conectado.');
    expect(options(root)).toHaveLength(0);
  });

  it('offers nothing to pick when the only PC is the one in use', () => {
    const { root } = setup(status({ agentId: DESK.id, pcs: [DESK] }));
    expect(rows(root)).toHaveLength(1);
    expect(options(root)).toHaveLength(0);
  });

  it.each([
    [undefined, 'De Ana'],
    ['2020-01-01T12:00:00Z', 'De Ana O acesso acabou'],
  ])('says whose the received PC is and until when (%s)', (until, line) => {
    const { root } = setup(status({ agentId: LAPTOP.id, pcs: [LAPTOP] }), [{ ...SHARED, until }]);
    expect(text(rows(root)[0].querySelector('app-received-from'))).toBe(line);
  });

  it('reads whose the PCs are again when it opens, and only for who received one', () => {
    expect(setup(status(), [SHARED]).refresh).toHaveBeenCalledOnce();
    TestBed.resetTestingModule();
    expect(setup(status()).refresh).not.toHaveBeenCalled();
  });

  it.each([
    ['there is no state yet', null],
    ['the module is unavailable', status({ available: false, pcs: [DESK, LAPTOP] })],
  ])('lists no PC while %s, and still offers to connect one', (_, state) => {
    const { root } = setup(state);
    expect(rows(root)).toHaveLength(0);
    expect(options(root)).toHaveLength(0);
    expect(root.querySelector('p')).toBeNull();
    expect(button(root, 'Conectar Outro PC')).toBeDefined();
  });
});

describe('PcListSheet selection and closing', () => {
  it('uses the PC that is touched and closes in the same tap', () => {
    const { root, use, closed, navigate } = setup(
      status({ agentId: DESK.id, pcs: [DESK, LAPTOP] }),
    );
    expect(options(root).map((option) => option.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
    ]);
    options(root)[1].click();
    expect(use).toHaveBeenCalledExactlyOnceWith({ id: LAPTOP.id, name: LAPTOP.name });
    expect(closed).toHaveBeenCalledOnce();
    expect(root.querySelector('dialog')!.open).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('closes on Esc without going anywhere', () => {
    const { root, use, closed, navigate } = setup(status());
    escape(root, 'dialog');
    expect(closed).toHaveBeenCalledOnce();
    expect(root.querySelector('dialog')!.open).toBe(false);
    expect(use).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('closes and then goes to the connection page', () => {
    const { root, closed, navigate } = setup(status());
    button(root, 'Conectar Outro PC').click();
    expect(closed).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/conectar');
  });
});

describe('PcListSheet giving back a shared PC', () => {
  function ask() {
    const context = setup(status({ agentId: DESK.id, pcs: [DESK, LAPTOP] }), [SHARED]);
    button(context.root, 'Deixar de Usar Laptop').click();
    context.fixture.detectChanges();
    return context;
  }
  const confirm = (root: HTMLElement) => button(question(root)!, 'Deixar de Usar');

  it('asks before leaving', () => {
    const { root, leave } = ask();
    expect(text(question(root)!.querySelector('h2'))).toBe('Deixar de usar Laptop?');
    expect(leave).not.toHaveBeenCalled();
  });

  it.each([
    ['Cancelar', (root: HTMLElement) => button(question(root)!, 'Cancelar').click()],
    ['Esc', (root: HTMLElement) => void escape(root, 'app-pc-confirm-sheet dialog')],
  ])('%s drops only the question', (_, dismiss) => {
    const { fixture, root, leave, closed } = ask();
    dismiss(root);
    fixture.detectChanges();
    expect(question(root)).toBeNull();
    expect(leave).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    expect(root.querySelector('dialog')!.open).toBe(true);
  });

  it('leaves once and closes the sheet, locked while the request is on its way', async () => {
    const { fixture, root, leave, closed, navigate } = ask();
    let answer!: () => void;
    leave.mockReturnValueOnce(new Promise<void>((resolve) => (answer = resolve)));
    confirm(root).click();
    fixture.detectChanges();
    expect(confirm(root).disabled).toBe(true);
    expect(button(question(root)!, 'Cancelar').disabled).toBe(true);
    confirm(root).click();
    expect(leave).toHaveBeenCalledExactlyOnceWith(LAPTOP.id);
    expect(closed).not.toHaveBeenCalled();

    answer();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    fixture.detectChanges();
    expect(question(root)).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps the question open after a failure, and forgets the error on the next ask', async () => {
    const { fixture, root, leave, closed } = ask();
    leave.mockRejectedValueOnce(new Error('offline'));
    confirm(root).click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(text(question(root)!.querySelector('[role="alert"]'))).toBe(
        'Não deu certo. Tente de novo.',
      );
    });
    expect(confirm(root).disabled).toBe(false);
    expect(closed).not.toHaveBeenCalled();

    button(question(root)!, 'Cancelar').click();
    fixture.detectChanges();
    button(root, 'Deixar de Usar Laptop').click();
    fixture.detectChanges();
    expect(question(root)!.querySelector('[role="alert"]')).toBeNull();
  });
});
