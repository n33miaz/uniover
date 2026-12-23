import { signal, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { SessionState } from '../../../core/session/session-state';
import { DEFAULT_TOUR_CONFIG, TOUR_CONFIG } from '../../../shared/ui/tour/tour-step';
import { tourKey } from '../../../shared/ui/tour/tour-marks';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { ShoppingActions } from '../shopping-actions';
import { ShoppingHubPage } from '../shopping-hub.page';
import { ShoppingListPage } from '../shopping-list.page';
import { ShoppingSession } from '../shopping-session';
import type { ShoppingStore } from '../shopping-store';
import { storeBench, type StoreBench } from '../shopping-test-kit';
import { SHOPPING_TOUR } from './shopping-tour';

const ACCOUNT = 'shopping-tour-account';

describe('Shopping tour', () => {
  let bench: StoreBench;
  let store: ShoppingStore;
  let fixture: ComponentFixture<unknown>;

  beforeEach(async () => {
    localStorage.clear();
    // jsdom has no layout: what is in the document counts as drawn.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 9, 9));
    bench = storeBench();
    store = await bench.open();
  });
  afterEach(() => {
    bench.close();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  async function mount(
    page: Type<unknown>,
    { opened = true, failed = false, enabled = true } = {},
  ): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'compras', component: page }]),
        ShoppingActions,
        {
          provide: ShoppingSession,
          useValue: { store: signal(opened ? store : null), failed: signal(failed) },
        },
        {
          provide: TOUR_CONFIG,
          useValue: { ...DEFAULT_TOUR_CONFIG, enabled, autoOpen: false },
        },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'u@example.com',
      displayName: 'U',
      role: 'guest',
      permissions: ['module:shopping'],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/compras');
    fixture = harness.fixture;
    await settle();
    return fixture.nativeElement as HTMLElement;
  }

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  /** The steps whose control the screen really drew. */
  const steps = (root: HTMLElement) =>
    SHOPPING_TOUR.steps
      .filter((step) => root.ownerDocument.querySelector(step.anchor!))
      .map((step) => step.id);
  const ready = (root: HTMLElement) => root.ownerDocument.querySelector(SHOPPING_TOUR.ready);
  const entry = (root: HTMLElement) =>
    [...root.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Ver o Tour');

  it('has a step for each way in, each one with a control to point at', () => {
    expect(SHOPPING_TOUR.steps.map((step) => [step.id, step.title, step.text])).toEqual([
      ['list', 'Sua lista', 'Toque em Lista para anotar o que falta em casa.'],
      ['market', 'Mercado Agora', 'Na loja, marque o que pegou e acompanhe o total.'],
      ['history', 'Histórico', 'Cada compra fechada fica guardada aqui.'],
      ['details', 'Quem divide a lista', 'Em Detalhes fica quem vê e mexe na lista.'],
    ]);
    expect(SHOPPING_TOUR.steps.every((step) => step.anchor && step.art)).toBe(true);
  });

  it('points at the four ways in of the entry', async () => {
    const root = await mount(ShoppingHubPage);
    expect(ready(root)).not.toBeNull();
    expect(steps(root)).toEqual(['list', 'market', 'history', 'details']);
  });

  it.each([
    ['is still opening', { opened: false }],
    ['did not open on this device', { opened: false, failed: true }],
  ])('waits while the list %s', async (_, state) => {
    const root = await mount(ShoppingHubPage, state);
    expect(ready(root)).toBeNull();
    expect(entry(root)).toBeUndefined();
  });

  it('belongs to the entry only: the list has nothing to point at', async () => {
    const root = await mount(ShoppingListPage);
    expect(ready(root)).toBeNull();
    expect(steps(root)).toEqual([]);
  });

  it('opens again from the entry, with a dot until it is seen to the end', async () => {
    const root = await mount(ShoppingHubPage);
    const tours = TestBed.inject(TourService);
    expect(entry(root)!.querySelector('.ui-dot')).not.toBeNull();

    entry(root)!.click();
    await vi.waitFor(() => expect(tours.open()?.tour).toBe(SHOPPING_TOUR));
    await settle();
    expect(entry(root)!.querySelector('.ui-dot')).not.toBeNull();

    tours.markDone();
    tours.close();
    await settle();
    expect(entry(root)!.querySelector('.ui-dot')).toBeNull();
  });

  it('has no dot for an account that already saw it to the end', async () => {
    const at = '2026-01-01T00:00:00.000Z';
    const mark = JSON.stringify({ startedAt: at, doneAt: at });
    localStorage.setItem(tourKey(ACCOUNT, SHOPPING_TOUR.id), mark);
    const root = await mount(ShoppingHubPage);
    expect(entry(root)).toBeDefined();
    expect(entry(root)!.querySelector('.ui-dot')).toBeNull();
  });

  it('has no entry with the tours turned off', async () => {
    const root = await mount(ShoppingHubPage, { enabled: false });
    expect(ready(root)).not.toBeNull();
    expect(entry(root)).toBeUndefined();
  });
});
