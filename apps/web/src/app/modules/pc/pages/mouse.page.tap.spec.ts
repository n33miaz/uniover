import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PcArmed } from '../data/pc-armed';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { MousePage } from './mouse.page';

describe('MousePage taps', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<MousePage>>;
  let root: HTMLElement;

  const pad = () => root.querySelector<HTMLElement>('.pad')!;

  function pointer(
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    id: number,
    x: number,
    y: number,
    timeStamp: number,
  ) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.assign(event, { pointerId: id, isPrimary: id === 1 });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    pad().dispatchEvent(event);
  }

  beforeEach(() => {
    localStorage.clear();
    store = createFakePcStore();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: PcStore, useValue: store }],
    });
    TestBed.inject(PcPrefs).set({ clickButtons: true });
    fixture = TestBed.createComponent(MousePage);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => fixture.destroy());

  describe('taps on a PC with pc.click.v2', () => {
    const tap = (x: number, down: number, up: number) => {
      pointer('pointerdown', 1, x, 100, down);
      pointer('pointerup', 1, x, 100, up);
    };

    beforeEach(() => {
      store.capabilities.set(['pc.click.v2']);
      fixture.detectChanges();
    });

    it('a tap carries the armed Ctrl and Shift (a Ctrl+click) and lets them go', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('SHIFT');
      armed.toggle('CTRL');
      tap(100, 0, 90);
      expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT', undefined, {
        modifiers: ['CTRL', 'SHIFT'],
        gapMs: undefined,
      });
      expect(armed.armed().size).toBe(0);
    });

    it('the Windows key stays armed: a click does not carry it', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('WIN');
      armed.toggle('ALT');
      tap(100, 0, 90);
      expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT', undefined, {
        modifiers: ['ALT'],
        gapMs: undefined,
      });
      expect([...armed.armed()]).toEqual(['WIN']);
    });

    it('the second tap of a double tap carries the gap since the first click', () => {
      tap(100, 0, 60);
      tap(103, 200, 260);
      expect(store.click).toHaveBeenNthCalledWith(1, 'LEFT', undefined, {
        modifiers: [],
        gapMs: undefined,
      });
      expect(store.click).toHaveBeenNthCalledWith(2, 'LEFT', undefined, {
        modifiers: [],
        gapMs: 200,
      });
    });

    it('the Ctrl armed for a tap is on BOTH taps of a double tap (a Ctrl+double click)', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('CTRL');
      tap(100, 0, 60);
      tap(103, 200, 260);
      expect(store.click).toHaveBeenNthCalledWith(1, 'LEFT', undefined, {
        modifiers: ['CTRL'],
        gapMs: undefined,
      });
      expect(store.click).toHaveBeenNthCalledWith(2, 'LEFT', undefined, {
        modifiers: ['CTRL'],
        gapMs: 200,
      });
      expect(armed.armed().size).toBe(0);
    });

    it('the Ctrl is on EVERY tap of a triple tap, and the gap of each is the one since the one before', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('CTRL');
      tap(100, 0, 60);
      tap(103, 200, 260);
      tap(100, 330, 390);
      expect(store.click.mock.calls.map(([, , options]) => options)).toEqual([
        { modifiers: ['CTRL'], gapMs: undefined },
        { modifiers: ['CTRL'], gapMs: 200 },
        { modifiers: ['CTRL'], gapMs: 130 },
      ]);
    });

    it('a tap that starts again (no gap) takes only what is armed now, and the sequence starts over', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('CTRL');
      tap(100, 0, 60);
      tap(100, 1000, 1060); // fora da sequência: o Ctrl não o acompanha
      tap(103, 1200, 1260); // e este, que continua o de cima, leva o que ele levou (nada)
      expect(store.click.mock.calls.map(([, , options]) => options?.modifiers)).toEqual([
        ['CTRL'],
        [],
        [],
      ]);
    });

    it('the sequence is forgotten when a tap goes out the plain way (no pc.click.v2 or no PC)', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('CTRL');
      tap(100, 0, 60); // leva o Ctrl
      store.phase.set('offline');
      fixture.detectChanges();
      // O Enter da superfície clica sem passar pelo gesto: é o retorno antecipado de `press`.
      pad().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      store.phase.set('ready');
      fixture.detectChanges();
      tap(103, 200, 260); // continua o toque de 60 ms, mas a sequência já foi esquecida
      expect(store.click.mock.calls.map(([, , options]) => options?.modifiers)).toEqual([
        ['CTRL'],
        undefined,
        [],
      ]);
    });

    it('a new modifier armed between the two taps wins for the second', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('CTRL');
      tap(100, 0, 60);
      armed.toggle('SHIFT');
      tap(103, 200, 260);
      expect(store.click).toHaveBeenNthCalledWith(2, 'LEFT', undefined, {
        modifiers: ['SHIFT'],
        gapMs: 200,
      });
    });

    it('a plain tap after a double tap starts from nothing: the Ctrl does not follow it', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('CTRL');
      tap(100, 0, 60);
      tap(103, 200, 260);
      tap(100, 900, 960); // fora do tempo do toque duplo
      expect(store.click).toHaveBeenNthCalledWith(3, 'LEFT', undefined, {
        modifiers: [],
        gapMs: undefined,
      });
    });

    it('a lone Ctrl tap is not carried to a tap that comes much later', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('CTRL');
      tap(100, 0, 60);
      tap(100, 2000, 2060);
      expect(store.click).toHaveBeenNthCalledWith(2, 'LEFT', undefined, {
        modifiers: [],
        gapMs: undefined,
      });
    });

    it('a right click of two fingers also carries the armed keys', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('SHIFT');
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointerdown', 2, 140, 100, 0);
      pointer('pointerup', 1, 100, 100, 40);
      pointer('pointerup', 2, 140, 100, 45);
      expect(store.click).toHaveBeenCalledExactlyOnceWith('RIGHT', undefined, {
        modifiers: ['SHIFT'],
        gapMs: undefined,
      });
    });

    it('with the PC away nothing is spent: the keys stay armed', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('CTRL');
      store.phase.set('offline');
      fixture.detectChanges();
      pad().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(armed.has('CTRL')).toBe(true);
      expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
    });
  });

  describe('taps on a PC from before pc.click.v2', () => {
    it('a tap goes out as it always did and what is armed stays armed (it is not lost without effect)', () => {
      const armed = TestBed.inject(PcArmed);
      armed.toggle('CTRL');
      pointer('pointerdown', 1, 100, 100, 0);
      pointer('pointerup', 1, 100, 100, 60);
      pointer('pointerdown', 1, 103, 100, 200);
      pointer('pointerup', 1, 103, 100, 260);
      expect(store.click.mock.calls).toEqual([['LEFT'], ['LEFT']]);
      expect(armed.has('CTRL')).toBe(true);
    });
  });
});
