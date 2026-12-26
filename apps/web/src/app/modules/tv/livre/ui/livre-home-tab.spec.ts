import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { makeShortcut } from '../../tv-test-kit';
import { LivreAppGroups, LivreAppRow } from '../data/livre-config';
import { TvLivreStore } from '../data/livre-store';
import { DEFAULT_LIVRE_CONFIG, LivreConfig } from '../data/livre-types';
import { LivreHomeTab } from './livre-home-tab';

function row(name: string, overrides: Partial<LivreAppRow> = {}): LivreAppRow {
  return {
    package: `com.exemplo.${name}`,
    label: name,
    factory: false,
    disabled: false,
    chosen: false,
    subject: makeShortcut(1, { package: `com.exemplo.${name}`, tvLabel: name }),
    ...overrides,
  };
}

const chosenRow = (name: string) => row(name, { chosen: true });

describe('LivreHomeTab', () => {
  const store = {
    draft: signal<LivreConfig | null>(DEFAULT_LIVRE_CONFIG),
    preview: signal<LivreAppRow[]>([]),
    photoUrl: signal<string | null>(null),
    launcherExtras: signal(false),
    controlApps: signal<string[]>([]),
    canUseControlApps: signal(true),
    canUse: signal(true),
    busy: signal<string | null>(null),
    groups: signal<LivreAppGroups>({ chosen: [], others: [], factory: [] }),
    useControlApps: vi.fn(),
    setAppChosen: vi.fn(),
    moveApp: vi.fn(),
  };
  let fixture: ComponentFixture<LivreHomeTab>;
  let el: HTMLElement;

  beforeEach(() => {
    store.draft.set(DEFAULT_LIVRE_CONFIG);
    store.controlApps.set([]);
    store.canUseControlApps.set(true);
    store.canUse.set(true);
    store.busy.set(null);
    store.groups.set({ chosen: [], others: [], factory: [] });
    store.useControlApps.mockReset();
    store.setAppChosen.mockReset();
    store.moveApp.mockReset();
    TestBed.configureTestingModule({ providers: [{ provide: TvLivreStore, useValue: store }] });
  });

  afterEach(() => el.remove());

  async function render(groups: Partial<LivreAppGroups> = {}): Promise<void> {
    store.groups.set({ chosen: [], others: [], factory: [], ...groups });
    fixture = TestBed.createComponent(LivreHomeTab);
    el = fixture.nativeElement as HTMLElement;
    // Focus only works on elements attached to the document.
    document.body.append(el);
    await settle();
  }

  async function settle(): Promise<void> {
    await fixture.whenStable();
    TestBed.tick();
  }

  const q = <T extends Element = HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
  const line = (name: string) => q(`[data-package="com.exemplo.${name}"]`);
  const toggle = (name: string) =>
    line(name).querySelector<HTMLInputElement>('input[role="switch"]')!;
  const up = (name: string) => q<HTMLButtonElement>(`[aria-label="Subir ${name}"]`);
  const down = (name: string) => q<HTMLButtonElement>(`[aria-label="Descer ${name}"]`);
  const controlButton = () => q<HTMLButtonElement>('button.ui-btn');

  it('draws nothing while there is no draft', async () => {
    store.draft.set(null);
    await render({ chosen: [chosenRow('alfa')] });
    expect(el.children).toHaveLength(0);
  });

  it('says that no app was found when every group is empty', async () => {
    await render();
    expect(q('.empty').textContent).toContain('Nenhum app encontrado');
    expect(el.querySelector('.group, .hint')).toBeNull();
  });

  it('explains the default only while no app is chosen', async () => {
    await render({ others: [row('alfa')] });
    expect(q('.hint').textContent).toContain('Sem escolha');

    store.groups.set({ chosen: [chosenRow('alfa')], others: [], factory: [] });
    await settle();
    expect(el.querySelector('.hint')).toBeNull();
  });

  it('asks the store to choose and to unchoose the app of the switch', async () => {
    await render({ chosen: [chosenRow('alfa')], others: [row('beta')] });
    toggle('beta').click();
    toggle('alfa').click();
    expect(store.setAppChosen.mock.calls).toEqual([
      ['com.exemplo.beta', true],
      ['com.exemplo.alfa', false],
    ]);
  });

  it('keeps the switch of a disabled app off limits', async () => {
    await render({ others: [row('alfa', { disabled: true }), row('beta')] });
    expect(toggle('alfa').disabled).toBe(true);
    expect(toggle('beta').disabled).toBe(false);
  });

  it.each([
    ['the TV cannot be used', () => store.canUse.set(false)],
    ['another action is running', () => store.busy.set('apply')],
  ])('locks every choice while %s', async (_reason, block) => {
    block();
    store.controlApps.set(['com.exemplo.alfa']);
    await render({ chosen: [chosenRow('alfa'), chosenRow('beta')] });
    expect(controlButton().disabled).toBe(true);
    expect(down('alfa').disabled).toBe(true);
    expect(up('beta').disabled).toBe(true);
    expect(toggle('alfa').disabled).toBe(true);
  });

  it('copies the control apps only when that would change the list', async () => {
    store.controlApps.set(['com.exemplo.alfa']);
    store.canUseControlApps.set(false);
    await render({ others: [row('alfa')] });
    expect(controlButton().disabled).toBe(true);

    store.canUseControlApps.set(true);
    await settle();
    controlButton().click();
    expect(store.useControlApps).toHaveBeenCalledTimes(1);
  });

  it('opens and folds the factory apps again, with their count in sight', async () => {
    await render({ factory: [row('alfa', { factory: true }), row('beta', { factory: true })] });
    const fold = q<HTMLButtonElement>('.fold');
    expect(fold.querySelector('.ui-chip')!.textContent).toBe('2');
    expect(el.querySelector('#livre-factory')).toBeNull();

    fold.click();
    await settle();
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(el.querySelectorAll('#livre-factory li')).toHaveLength(2);

    fold.click();
    await settle();
    expect(fold.getAttribute('aria-expanded')).toBe('false');
  });

  it('animates only the line that just moved, until the animation ends', async () => {
    await render({ others: [row('alfa'), row('beta')] });
    toggle('alfa').click();
    await settle();
    expect(line('alfa').classList).toContain('ui-rise');
    expect(line('beta').classList).not.toContain('ui-rise');

    line('alfa').dispatchEvent(new Event('animationend'));
    await settle();
    expect(line('alfa').classList).not.toContain('ui-rise');
  });

  describe('focus after moving', () => {
    const names = ['alfa', 'beta', 'gama'];

    beforeEach(async () => {
      store.moveApp.mockImplementation((name: string, delta: -1 | 1) => {
        const rows = [...store.groups().chosen];
        const from = rows.findIndex((item) => item.package === name);
        rows.splice(from + delta, 0, ...rows.splice(from, 1));
        store.groups.set({ chosen: rows, others: [], factory: [] });
      });
      await render({ chosen: names.map(chosenRow) });
    });

    it.each([
      ['gama', -1, up],
      ['alfa', 1, down],
    ] as const)(
      'stays on the same arrow of %s when it can still move',
      async (name, delta, arrow) => {
        arrow(name).focus();
        arrow(name).click();
        await settle();
        expect(store.moveApp).toHaveBeenCalledWith(`com.exemplo.${name}`, delta);
        expect(document.activeElement).toBe(arrow(name));
      },
    );

    it.each([
      ['beta', up, down],
      ['beta', down, up],
    ] as const)(
      'goes to the other arrow when %s reaches an end of the list',
      async (name, arrow, other) => {
        arrow(name).focus();
        arrow(name).click();
        await settle();
        expect(arrow(name).disabled).toBe(true);
        expect(document.activeElement).toBe(other(name));
      },
    );

    it('leaves the focus alone when the person is already on another line', async () => {
      up('gama').click();
      toggle('alfa').focus();
      await settle();
      expect(document.activeElement).toBe(toggle('alfa'));
    });
  });
});
