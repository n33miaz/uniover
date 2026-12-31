import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TrainingScene } from './training-scene';

/** The test browser has no observer: each test says when the scene enters and leaves the screen. */
let setVisible: (visible: boolean) => void;
let fixture: ComponentFixture<TrainingScene>;

const host = () => fixture.nativeElement as HTMLElement;
const all = (selector: string) => [...host().querySelectorAll<HTMLElement>(selector)];
const text = (selector: string) =>
  host().querySelector(selector)!.textContent!.replace(/\s+/g, ' ').trim();

const kg = () => all('.step strong')[0].textContent!.trim();
const reps = () => all('.step strong')[1].textContent!.trim();
const clock = () => text('[role=timer]');
const status = () => text('[role=status]');
const main = () => host().querySelector<HTMLButtonElement>('.primary')!;
const extend = () => host().querySelector<HTMLButtonElement>('.extend')!;
const logged = () => all('.log li strong').map((set) => set.textContent!.trim());
const plates = (side: 'left' | 'right') =>
  all(`.sleeve.${side} .plate`).map((plate) =>
    [...plate.classList].find((name) => name !== 'plate'),
  );
const litTicks = () => all('.face path.lit').length;

function press(target: HTMLElement, times = 1): void {
  for (let at = 0; at < times; at++) target.click();
  fixture.detectChanges();
}

const button = (label: string) => host().querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const heavier = (times = 1) => press(button('Aumentar a carga'), times);
const lighter = (times = 1) => press(button('Diminuir a carga'), times);
const moreReps = (times = 1) => press(button('Aumentar as repetições'), times);
const fewerReps = (times = 1) => press(button('Diminuir as repetições'), times);

function advanceTime(ms: number): void {
  vi.advanceTimersByTime(ms);
  fixture.detectChanges();
}

function create(): void {
  fixture = TestBed.createComponent(TrainingScene);
  fixture.detectChanges();
}

describe('TrainingScene', () => {
  beforeEach(() => {
    const observers: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
    setVisible = (isIntersecting) => observers.forEach((notify) => notify([{ isIntersecting }]));
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
          observers.push(notify);
        }
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    // Reduced motion keeps the self-running demo from changing the load under the tests.
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('initial state', () => {
    it('starts at 60 kg for 10 reps with four empty sets and no rest', () => {
      create();

      expect(kg()).toBe('60');
      expect(reps()).toBe('10');
      expect(logged()).toEqual(['–', '–', '–', '–']);
      expect(all('.log .saved')).toHaveLength(0);
      expect(text('.face strong')).toBe('Série 1 de 4');
      expect(clock()).toBe('0:00');
      expect(litTicks()).toBe(0);
      expect(main().textContent).toContain('Concluir Série');
      expect(extend().disabled).toBe(true);
      expect(status()).toBe('Barra de 20 kg com 20 kg de cada lado.');
    });
  });

  describe('load and repetitions', () => {
    it('changes the load by 2.5 kg and writes it with a decimal comma', () => {
      create();

      heavier();
      expect(kg()).toBe('62,5');

      lighter(2);
      expect(kg()).toBe('57,5');
      expect(status()).toBe('Barra de 20 kg com 18,75 kg de cada lado.');
    });

    it('keeps the load between the empty bar and 100 kg', () => {
      create();

      heavier(30);
      expect(kg()).toBe('100');

      lighter(40);
      expect(kg()).toBe('20');
    });

    it('keeps the repetitions between 1 and 20', () => {
      create();

      moreReps(15);
      expect(reps()).toBe('20');

      fewerReps(25);
      expect(reps()).toBe('1');
    });
  });

  describe('barbell plates', () => {
    it.each([
      { load: 20, expected: [] },
      { load: 22.5, expected: ['p125'] },
      { load: 45, expected: ['p1000', 'p250'] },
      { load: 57.5, expected: ['p1500', 'p250', 'p125'] },
      { load: 60, expected: ['p2000'] },
      { load: 97.5, expected: ['p2000', 'p1500', 'p250', 'p125'] },
      { load: 100, expected: ['p2000', 'p2000'] },
    ])('loads each side for $load kg from the largest plate down', ({ load, expected }) => {
      create();

      if (load > 60) heavier((load - 60) / 2.5);
      else lighter((60 - load) / 2.5);

      expect(plates('left')).toEqual(expected);
      expect(plates('right')).toEqual(expected);
    });
  });

  describe('logging sets', () => {
    it('records the load and repetitions of the set and starts the rest', () => {
      create();
      heavier();
      fewerReps(2);

      press(main());

      expect(logged()).toEqual(['62,5 kg x 8', '–', '–', '–']);
      expect(all('.log .saved')).toHaveLength(1);
      expect(text('.face strong')).toBe('Série 2 de 4');
      expect(clock()).toBe('0:30');
      expect(litTicks()).toBe(60);
      expect(main().textContent).toContain('Pular Descanso');
      expect(extend().disabled).toBe(false);
      expect(status()).toBe('Série registrada. Descanse.');
    });

    it('finishes after the fourth set without a rest and then starts over', () => {
      create();
      for (let set = 1; set < 4; set++) {
        press(main());
        press(main());
      }

      press(main());

      expect(logged()).toEqual(Array(4).fill('60 kg x 10'));
      expect(text('.face strong')).toBe('Série 4 de 4');
      expect(clock()).toBe('0:00');
      expect(extend().disabled).toBe(true);
      expect(main().textContent).toContain('Recomeçar');
      expect(status()).toBe('Treino concluído.');

      press(main());

      expect(logged()).toEqual(['–', '–', '–', '–']);
      expect(text('.face strong')).toBe('Série 1 de 4');
      expect(main().textContent).toContain('Concluir Série');
    });
  });

  describe('rest timer', () => {
    it('counts down while the scene is in view and clears itself at the end', () => {
      create();
      setVisible(true);
      press(main());

      advanceTime(15_000);
      expect(clock()).toBe('0:15');
      expect(litTicks()).toBe(30);

      advanceTime(15_000);
      expect(clock()).toBe('0:00');
      expect(extend().disabled).toBe(true);
      expect(main().textContent).toContain('Concluir Série');
    });

    it('holds the time while the scene is out of view', () => {
      create();
      press(main());

      advanceTime(5000);
      expect(clock()).toBe('0:30');

      setVisible(true);
      advanceTime(2000);
      setVisible(false);
      advanceTime(5000);
      expect(clock()).toBe('0:28');
    });

    it('adds 15 seconds to the running rest', () => {
      create();
      press(main());

      press(extend());
      expect(clock()).toBe('0:45');

      press(extend());
      expect(clock()).toBe('1:00');
      expect(litTicks()).toBe(60);
    });

    it('is cleared by skipping it, without logging another set', () => {
      create();
      press(main());

      press(main());

      expect(clock()).toBe('0:00');
      expect(litTicks()).toBe(0);
      expect(extend().disabled).toBe(true);
      expect(logged()).toEqual(['60 kg x 10', '–', '–', '–']);
    });

    it('stops its interval when the scene is destroyed', () => {
      const started = vi.spyOn(globalThis, 'setInterval');
      const cleared = vi.spyOn(globalThis, 'clearInterval');
      create();
      const tick = started.mock.calls.findIndex(([, delay]) => delay === 1000);
      const id = started.mock.results[tick].value;
      expect(cleared).not.toHaveBeenCalledWith(id);

      fixture.destroy();

      expect(cleared).toHaveBeenCalledWith(id);
    });
  });
});
