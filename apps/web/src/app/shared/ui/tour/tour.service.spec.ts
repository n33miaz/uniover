import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { InstallHintService } from '../../../core/pwa/install-hint.service';
import { PwaUpdateService } from '../../../core/pwa/pwa-update.service';
import { AccountScope } from '../../../core/session/account-scope';
import { SessionState } from '../../../core/session/session-state';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { tourKey } from './tour-marks';
import { DEFAULT_TOUR_CONFIG, TOUR_CONFIG, Tour, TourConfig } from './tour-step';
import { TourService } from './tour.service';

const step = (id: string, anchor?: string) => ({ id, anchor, title: id, text: `about ${id}` });
const TOUR: Tour = {
  id: 'tv',
  ready: '.screen',
  steps: [step('one', '.one'), step('two', '.two'), step('three', '.three')],
};

function setup(config: Partial<TourConfig> = {}) {
  const account = signal<string | null>('a');
  const needsWelcome = signal(false);
  const permission = signal<object | null>(null);
  const sheet = signal<string | null>(null);
  const applyingUpdate = signal(false);
  const hintDue = vi.fn(() => false);
  TestBed.configureTestingModule({
    providers: [
      { provide: TOUR_CONFIG, useValue: { ...DEFAULT_TOUR_CONFIG, ...config } },
      { provide: AccountScope, useValue: { id: account } },
      { provide: SessionState, useValue: { needsWelcome } },
      { provide: TvPermissionService, useValue: { current: permission } },
      { provide: InstallHintService, useValue: { sheet, autoOpenAllowed: hintDue } },
      { provide: PwaUpdateService, useValue: { applyingUpdate } },
    ],
  });
  const tours = TestBed.inject(TourService);
  const pass = (ms = DEFAULT_TOUR_CONFIG.delayMs) => {
    TestBed.tick();
    vi.advanceTimersByTime(ms);
    TestBed.tick();
  };
  const ids = () => tours.open()?.steps.map((s) => s.id) ?? null;
  return { tours, pass, ids, account, needsWelcome, permission, sheet, applyingUpdate, hintDue };
}

describe('TourService', () => {
  let screen: HTMLElement;
  const mark = () => JSON.parse(localStorage.getItem(tourKey('a', 'tv')) ?? 'null');

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    // jsdom has no layout: what is in the document counts as drawn unless it says otherwise.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return this.hasAttribute('data-flat') ? new DOMRect() : new DOMRect(10, 10, 50, 50);
    });
    screen = document.createElement('div');
    screen.className = 'screen';
    screen.innerHTML = '<i class="one"></i><i class="two"></i><i class="three"></i>';
    document.body.append(screen);
  });
  afterEach(() => {
    document.querySelectorAll('.screen, dialog').forEach((el) => el.remove());
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('opens on the first visit and writes the started mark on opening', () => {
    const { tours, pass, ids } = setup();
    tours.visit(TOUR);
    pass(DEFAULT_TOUR_CONFIG.delayMs - 1);
    expect(ids()).toBeNull();
    pass(1);
    expect(ids()).toEqual(['one', 'two', 'three']);
    expect(mark().startedAt).toBeTruthy();
    expect(mark().doneAt).toBeUndefined();
  });

  it('never opens by itself with any mark, but the person can open it', () => {
    localStorage.setItem(tourKey('a', 'tv'), JSON.stringify({ startedAt: 'x' }));
    const { tours, pass, ids } = setup();
    tours.visit(TOUR);
    pass(5000);
    expect(ids()).toBeNull();
    expect(tours.unfinished(TOUR)).toBe(true);
    tours.request(TOUR);
    pass();
    expect(ids()).toHaveLength(3);
    tours.markDone();
    tours.close();
    pass(5000);
    expect(ids()).toBeNull();
    expect(tours.unfinished(TOUR)).toBe(false);
  });

  it('does not open by itself when the device cannot keep the mark', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { tours, pass, ids } = setup();
    tours.visit(TOUR);
    pass(5000);
    expect(ids()).toBeNull();
    tours.request(TOUR);
    pass();
    expect(ids()).toHaveLength(3);
  });

  it('goes forward and back, and says when the last step has passed', () => {
    const { tours, pass } = setup();
    tours.visit(TOUR);
    pass();
    tours.back();
    expect(tours.index()).toBe(0);
    expect(tours.next()).toBe(true);
    expect(tours.next()).toBe(true);
    expect(tours.index()).toBe(2);
    expect(tours.next()).toBe(false);
    tours.back();
    expect(tours.index()).toBe(1);
    tours.markDone();
    expect(mark().doneAt).toBeTruthy();
  });

  it('leaves out the steps whose control is missing or not drawn', () => {
    screen.querySelector('.one')!.remove();
    screen.querySelector('.three')!.setAttribute('data-flat', '');
    const { tours, pass, ids } = setup();
    tours.visit(TOUR);
    pass();
    expect(ids()).toEqual(['two']);
  });

  it('keeps a step that points at nothing, and stops at the maximum of steps', () => {
    const { tours, pass, ids } = setup({ maxSteps: 2 });
    tours.visit({ ...TOUR, steps: [step('hello'), ...TOUR.steps] });
    pass();
    expect(ids()).toEqual(['hello', 'one']);
  });

  it('waits, unmarked, while the screen has none of the controls', () => {
    screen.innerHTML = '';
    const { tours, pass, ids } = setup();
    tours.visit(TOUR);
    pass(3000);
    expect(ids()).toBeNull();
    expect(mark()).toBeNull();
    expect(tours.available(TOUR)).toBe(false);
    screen.innerHTML = '<i class="two"></i>';
    pass();
    expect(ids()).toEqual(['two']);
  });

  it('waits for the screen to be ready, for open sheets and for a finger on the screen', () => {
    screen.className = '';
    const dialog = document.body.appendChild(document.createElement('dialog'));
    dialog.setAttribute('open', '');
    const { tours, pass, ids } = setup();
    tours.visit(TOUR);
    document.dispatchEvent(new Event('pointerdown'));
    pass(3000);
    expect(ids()).toBeNull();
    screen.className = 'screen';
    pass(3000);
    expect(ids()).toBeNull();
    dialog.remove();
    pass(3000);
    expect(ids()).toBeNull();
    document.dispatchEvent(new Event('pointerup'));
    pass();
    expect(ids()).toHaveLength(3);
    screen.className = 'screen';
  });

  it('lets the install hint go first and then waits for the next visit', () => {
    const { tours, pass, ids, hintDue, sheet } = setup();
    hintDue.mockReturnValue(true);
    tours.visit(TOUR);
    pass(3000);
    expect(ids()).toBeNull();
    hintDue.mockReturnValue(false);
    sheet.set('auto');
    pass();
    sheet.set(null);
    pass(5000);
    expect(ids()).toBeNull();
    expect(mark()).toBeNull();
    tours.visit(null);
    tours.visit(TOUR);
    pass();
    expect(ids()).toHaveLength(3);
  });

  it.each(['needsWelcome', 'permission'] as const)('gives the turn to %s', (name) => {
    const s = setup();
    if (name === 'permission') s.permission.set({});
    else s.needsWelcome.set(true);
    s.tours.visit(TOUR);
    s.pass(3000);
    expect(s.ids()).toBeNull();
    if (name === 'permission') s.permission.set(null);
    else s.needsWelcome.set(false);
    s.pass(3000);
    expect(s.ids()).toBeNull();
  });

  it('steps aside, unfinished, when a first-run sheet or an update arrives', () => {
    const { tours, pass, ids, applyingUpdate } = setup();
    tours.visit(TOUR);
    pass();
    expect(ids()).toHaveLength(3);
    applyingUpdate.set(true);
    pass();
    expect(ids()).toBeNull();
    expect(mark().doneAt).toBeUndefined();
  });

  it('closes when the account changes, and each account has its own first time', () => {
    const { tours, pass, ids, account } = setup();
    tours.visit(TOUR);
    pass();
    account.set(null);
    pass(3000);
    expect(ids()).toBeNull();
    account.set('b');
    pass();
    expect(ids()).toHaveLength(3);
    expect(localStorage.getItem(tourKey('b', 'tv'))).not.toBeNull();
  });

  it('closes when the person leaves the screen', () => {
    const { tours, pass, ids } = setup();
    tours.visit(TOUR);
    pass();
    tours.visit(null);
    expect(ids()).toBeNull();
  });

  it('obeys the switches: all off, no tour by itself, and one tour by hand only', () => {
    const off = setup({ enabled: false });
    off.tours.visit(TOUR);
    off.tours.request(TOUR);
    off.pass(3000);
    expect(off.ids()).toBeNull();
    expect(off.tours.available(TOUR)).toBe(false);
    TestBed.resetTestingModule();

    const manual = setup({ autoOpen: false });
    manual.tours.visit(TOUR);
    manual.pass(3000);
    expect(manual.ids()).toBeNull();
    manual.tours.request(TOUR);
    manual.pass();
    expect(manual.ids()).toHaveLength(3);
    TestBed.resetTestingModule();
    localStorage.clear();

    const one = setup();
    one.tours.visit({ ...TOUR, autoOpen: false });
    one.pass(3000);
    expect(one.ids()).toBeNull();
  });

  it('requestIn and arrive track a pending area request across visits', () => {
    const { tours, pass, ids } = setup();
    // Verify requestIn sets the awaited area
    tours.requestIn('tv');
    expect((tours as any).awaited).toBe('tv');
    // Arriving at the requested area returns true and clears the awaited area
    expect(tours.arrive('tv')).toBe(true);
    expect((tours as any).awaited).toBeNull();
    // A second arrive at 'tv' returns false (already consumed)
    expect(tours.arrive('tv')).toBe(false);
    // Going to a different area first drops the request
    tours.requestIn('tv');
    expect(tours.arrive('other')).toBe(false);
    expect((tours as any).awaited).toBeNull();
    expect(tours.arrive('tv')).toBe(false);
    // requestIn + arrive sets requested=true implicitly via TourHost; simulate by calling request()
    tours.request(TOUR);
    pass(100); // REQUEST_RETRY_MS = 100ms
    expect(ids()).toHaveLength(3);
  });
});
