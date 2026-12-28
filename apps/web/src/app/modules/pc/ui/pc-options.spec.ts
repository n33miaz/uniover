import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import type { PcAccess } from '../data/pc-share-api';
import { PcSharing } from '../data/pc-sharing';
import { status } from '../pc-test-kit';
import { PcOptions, hasOtherPc } from './pc-options';

const DESK = { id: 'pc-desk', name: 'Desk', online: true, current: true };
const LAPTOP = { id: 'pc-laptop', name: 'Laptop', online: false, current: false };
const STUDIO = { id: 'pc-studio', name: 'Studio', online: true, current: false };
const UNKNOWN = { name: 'Old', online: true, current: false };
const THREE = [DESK, LAPTOP, STUDIO];

type Owner = Partial<Pick<PcAccess, 'ownerName' | 'until'>>;

function setup(initial: PcStatus | null, owners: Readonly<Record<string, Owner>> = {}) {
  const current = signal(initial);
  const use = vi.fn(() => Promise.resolve(true));
  TestBed.configureTestingModule({
    providers: [
      {
        provide: PcAvailability,
        useValue: { status: current, inUse: () => current()?.agentId ?? null, use },
      },
      {
        provide: PcSharing,
        useValue: {
          find: (id: string) => owners[id] ?? null,
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(PcOptions);
  const chosen = vi.fn();
  fixture.componentInstance.chosen.subscribe(chosen);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, root, current, use, chosen };
}

const options = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
];
const names = (root: HTMLElement) =>
  options(root).map((option) => option.querySelector('b')!.textContent);
const lines = (option: HTMLElement) =>
  [...option.querySelectorAll('small')].map((line) => line.textContent.replace(/\s+/g, ' ').trim());
const tabIndexes = (root: HTMLElement) => options(root).map((option) => option.tabIndex);
const checked = (root: HTMLElement) =>
  options(root).map((option) => option.getAttribute('aria-checked'));

function press(target: HTMLElement, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe('hasOtherPc', () => {
  it.each([
    ['the list is empty', [], null, false],
    ['the only PC is the one in use', [DESK], DESK.id, false],
    ['the only other PC has no id', [DESK, UNKNOWN], DESK.id, false],
    ['no PC has an id and none is in use', [UNKNOWN], null, false],
    ['there is another identified PC', [DESK, LAPTOP], DESK.id, true],
    ['none is in use yet', [DESK], null, true],
    ['the one in use left the list', [DESK], 'pc-gone', true],
  ])('answers when %s', (_, pcs, inUse, expected) => {
    expect(hasOtherPc(pcs, inUse)).toBe(expected);
  });
});

describe('PcOptions list', () => {
  it.each([
    ['there is no state yet', null],
    ['the API lists no PCs', status()],
    ['the API identifies none of them', status({ pcs: [UNKNOWN] })],
  ])('offers nothing while %s', (_, state) => {
    const { root } = setup(state);
    expect(options(root)).toHaveLength(0);
    expect(root.querySelector('[role="radiogroup"]')!.getAttribute('aria-label')).toBe(
      'PC que o controle usa',
    );
  });

  it('leaves out a PC the API does not identify', () => {
    const { root } = setup(status({ agentId: DESK.id, pcs: [UNKNOWN, DESK, LAPTOP] }));
    expect(names(root)).toEqual(['Desk', 'Laptop']);
    expect(tabIndexes(root)).toEqual([0, -1]);
  });

  it('checks and marks only the PC in use, and says which are connected', () => {
    const { root } = setup(status({ agentId: LAPTOP.id, pcs: [DESK, LAPTOP] }));
    expect(checked(root)).toEqual(['false', 'true']);
    expect(options(root).map(lines)).toEqual([['Conectado'], ['Sem Conexão', 'Em Uso']]);
    expect(options(root).map((option) => !!option.querySelector('app-tv-icon'))).toEqual([
      false,
      true,
    ]);
    expect(
      options(root).map((option) => option.querySelector('.dot')!.getAttribute('data-phase')),
    ).toEqual(['connected', 'pc-off']);
  });

  it('says whose a received PC is and until when, and nothing about the own one', () => {
    const { root } = setup(status({ pcs: THREE }), {
      [LAPTOP.id]: { ownerName: 'Ana', until: '2020-01-01T12:00:00Z' },
      [STUDIO.id]: { ownerName: 'Bia' },
    });
    const received = options(root).map((option) =>
      [...option.querySelectorAll('app-received-from .ui-row-sub > span')].map((line) =>
        line.textContent.trim(),
      ),
    );
    expect(received).toEqual([[], ['De Ana', 'O acesso acabou'], ['De Bia']]);
  });

  it('says nothing about a received PC while the name of its owner is unknown', () => {
    const { root } = setup(status({ pcs: [LAPTOP] }), { [LAPTOP.id]: { ownerName: '' } });
    expect(options(root).map(lines)).toEqual([['Sem Conexão']]);
  });
});

describe('PcOptions tab stop', () => {
  it.each([
    ['the PC in use', STUDIO.id, [-1, -1, 0]],
    ['the first one when none is in use', undefined, [0, -1, -1]],
    ['the first one when the one in use is not listed', 'pc-gone', [0, -1, -1]],
  ])('is %s', (_, agentId, expected) => {
    const { root } = setup(status({ agentId, pcs: THREE }));
    expect(tabIndexes(root)).toEqual(expected);
  });

  it('follows the focus, and returns to the PC in use when the focused one leaves', () => {
    const { fixture, root, current } = setup(status({ agentId: STUDIO.id, pcs: THREE }));
    options(root)[1].focus();
    fixture.detectChanges();
    expect(tabIndexes(root)).toEqual([-1, 0, -1]);

    current.set(status({ agentId: STUDIO.id, pcs: [DESK, STUDIO] }));
    fixture.detectChanges();
    expect(tabIndexes(root)).toEqual([-1, 0]);
  });
});

describe('PcOptions keyboard', () => {
  it.each([
    ['ArrowDown', 0, 1],
    ['ArrowDown', 2, 0],
    ['ArrowRight', 1, 2],
    ['ArrowRight', 2, 0],
    ['ArrowUp', 2, 1],
    ['ArrowUp', 0, 2],
    ['ArrowLeft', 1, 0],
    ['ArrowLeft', 0, 2],
    ['Home', 2, 0],
    ['End', 0, 2],
  ])('%s from option %i focuses option %i without choosing it', (key, from, to) => {
    const { fixture, root, use, chosen } = setup(status({ agentId: DESK.id, pcs: THREE }));
    options(root)[from].focus();
    const event = press(options(root)[from], key);
    fixture.detectChanges();
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(options(root)[to]);
    expect(options(root)[to].tabIndex).toBe(0);
    expect(checked(root)).toEqual(['true', 'false', 'false']);
    expect(use).not.toHaveBeenCalled();
    expect(chosen).not.toHaveBeenCalled();
  });

  it.each(['Tab', 'Enter', ' ', 'Escape'])('leaves %j to the browser', (key) => {
    const { root } = setup(status({ pcs: THREE }));
    options(root)[0].focus();
    expect(press(options(root)[0], key).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(options(root)[0]);
  });

  it.each(['altKey', 'ctrlKey', 'metaKey'])(
    'leaves an arrow with %s to the browser',
    (modifier) => {
      const { root } = setup(status({ pcs: THREE }));
      options(root)[0].focus();
      const event = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        [modifier]: true,
        bubbles: true,
        cancelable: true,
      });
      options(root)[0].dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(options(root)[0]);
    },
  );
});

describe('PcOptions choice', () => {
  it('uses the touched PC and reports the choice', () => {
    const { root, use, chosen } = setup(status({ agentId: DESK.id, pcs: THREE }));
    options(root)[1].click();
    expect(use).toHaveBeenCalledExactlyOnceWith({ id: LAPTOP.id, name: LAPTOP.name });
    expect(chosen).toHaveBeenCalledOnce();
  });

  it.each([
    ['the new state is not read', () => Promise.resolve(false)],
    ['the answer never arrives', () => new Promise<boolean>(() => undefined)],
  ])('reports the choice at once even when %s', (_, answer) => {
    const { root, use, chosen } = setup(status({ agentId: DESK.id, pcs: THREE }));
    use.mockImplementationOnce(answer);
    options(root)[2].click();
    expect(chosen).toHaveBeenCalledOnce();
  });
});
