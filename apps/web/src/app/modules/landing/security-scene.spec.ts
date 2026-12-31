import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SecurityScene } from './security-scene';

const TABS = ['QR do PC', 'Aviso da TV', 'Comandos', 'Atualização', 'Remover'];
const BEATS = ['pair', 'tv', 'send', 'update', 'revoke'];
/** A fragment of the everyday sentence and one of the technical detail of each beat. */
const SAYS = [
  'lê o QR da tela',
  'A TV só pede permissão',
  'Um estranho bate na porta',
  'igual ao código publicado',
  'Trocou de PC?',
];
const HOW = [
  'código público de pareamento',
  'concessão da tela de espera',
  'permissão module:pc ou tv:control',
  'compara o hash de cada arquivo',
  'revogam o acesso de um PC',
];
const ALWAYS = ['WebSocket sobre TLS', 'SHA-256 do link', 'por 180 dias'];

/** The test browser has no observer: each test says when the scene enters and leaves the screen. */
let setVisible: (visible: boolean) => void;

function render() {
  const fixture = TestBed.createComponent(SecurityScene);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement };
}

const one = (element: HTMLElement, selector: string) =>
  element.querySelector<HTMLElement>(selector)!;
const text = (element: HTMLElement, selector: string) =>
  one(element, selector).textContent!.replace(/\s+/g, ' ').trim();
const count = (element: HTMLElement, selector: string) => element.querySelectorAll(selector).length;
const buttons = (element: HTMLElement) => [
  ...element.querySelectorAll<HTMLButtonElement>('.beats button'),
];
const pressed = (element: HTMLElement) =>
  buttons(element).map((button) => button.getAttribute('aria-pressed'));
const onlyPressed = (index: number) => TABS.map((_, i) => String(i === index));

function choose(fixture: ComponentFixture<SecurityScene>, index: number): void {
  buttons(fixture.nativeElement as HTMLElement)[index].click();
  fixture.detectChanges();
}

/** Advances the presentation by one step. */
function tick(fixture: ComponentFixture<SecurityScene>): void {
  vi.advanceTimersByTime(800);
  fixture.detectChanges();
}

/** The classes of the drawn network that tell the beat and how far it went. */
const net = (element: HTMLElement) => [...one(element, '.net').classList].sort();
const netAt = (beat: string, step: number) =>
  ['net', beat, ...['s1', 's2', 's3'].slice(0, step)].sort();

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
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('SecurityScene', () => {
  describe('initial beat', () => {
    it('opens on the finished pairing beat', () => {
      const { element } = render();
      expect(buttons(element).map((button) => button.textContent!.trim())).toEqual(TABS);
      expect(pressed(element)).toEqual(onlyPressed(0));
      expect(net(element)).toEqual(netAt('pair', 3));
      expect(text(element, '[role=status]')).toContain(SAYS[0]);
      expect(text(element, '.tech > p')).toContain(HOW[0]);
      expect(text(element, '.app p')).toBe('PC conectado');
      expect(one(element, '[role=status]').getAttribute('aria-live')).toBeNull();
    });

    it('keeps the drawings away from screen readers', () => {
      const { element } = render();
      expect(one(element, '.device').getAttribute('aria-hidden')).toBe('true');
      expect(one(element, 'app-landing-phone').getAttribute('aria-hidden')).toBe('true');
    });
  });

  describe('beat switching', () => {
    it.each(BEATS.map((beat, index) => ({ beat, index })))(
      'shows the finished $beat beat when its button is pressed',
      ({ beat, index }) => {
        const { fixture, element } = render();
        choose(fixture, (index + 1) % BEATS.length);
        choose(fixture, index);
        expect(pressed(element)).toEqual(onlyPressed(index));
        expect(net(element)).toEqual(netAt(beat, 3));
        expect(text(element, '[role=status]')).toContain(SAYS[index]);
        expect(text(element, '.tech > p')).toContain(HOW[index]);
      },
    );

    it('draws only the device and phone of the chosen beat', () => {
      const { fixture, element } = render();
      const drawn = () =>
        ['.net .qr', '.net .ask', '.net .bars', '.net .files', '.net .cut'].map((selector) =>
          count(element, selector),
        );
      const phone = () =>
        ['.app .view', '.app .ring', '.app .key', '.app .meter', '.app .row'].map((selector) =>
          count(element, selector),
        );
      BEATS.forEach((_, index) => {
        choose(fixture, index);
        const expected = BEATS.map((_, i) => (i === index ? 1 : 0));
        expect(drawn(), BEATS[index]).toEqual(expected);
        expect(phone(), BEATS[index]).toEqual(expected);
      });
    });
  });

  describe('step progression', () => {
    /** Starts the presentation and returns what `read` sees at each of the four steps of a beat. */
    function walk<T>(index: number, read: (element: HTMLElement) => T): T[] {
      vi.useFakeTimers();
      const { fixture, element } = render();
      setVisible(true);
      for (let at = 0; at < index * 4; at++) tick(fixture);
      return [0, 1, 2, 3].map(() => {
        tick(fixture);
        return read(element);
      });
    }

    it('goes through four steps of each beat in order and starts over', () => {
      vi.useFakeTimers();
      const { fixture, element } = render();
      setVisible(true);
      for (let round = 0; round < 2; round++) {
        BEATS.forEach((beat, index) => {
          for (let step = 0; step < 4; step++) {
            tick(fixture);
            expect(pressed(element)).toEqual(onlyPressed(index));
            expect(net(element)).toEqual(netAt(beat, step));
          }
        });
      }
      expect(one(element, '[role=status]').getAttribute('aria-live')).toBe('off');
    });

    it('confirms the pairing on the phone from the third step', () => {
      expect(walk(0, (element) => text(element, '.app p'))).toEqual([
        'Aponte para o QR do PC',
        'Aponte para o QR do PC',
        'PC conectado',
        'PC conectado',
      ]);
    });

    it('releases the TV only on the last step', () => {
      expect(walk(1, (element) => text(element, '.app p'))).toEqual([
        'Aceite o aviso na TV',
        'Aceite o aviso na TV',
        'Aceite o aviso na TV',
        'TV liberada',
      ]);
    });

    it('presses the command key and then reports it sent', () => {
      const seen = walk(2, (element) => [
        one(element, '.key').classList.contains('press'),
        text(element, '.app p'),
      ]);
      expect(seen).toEqual([
        [false, ''],
        [true, ''],
        [false, 'Enviado ao PC'],
        [false, 'Enviado ao PC'],
      ]);
    });

    it('checks one more file at each step before reporting the update', () => {
      const seen = walk(3, (element) => ({
        checked: count(element, '.files li.ok'),
        meter: Math.round(parseFloat(one(element, '.meter i').style.width)),
        phone: text(element, '.app p'),
      }));
      expect(seen).toEqual([
        { checked: 0, meter: 0, phone: 'Conferindo arquivos' },
        { checked: 1, meter: 33, phone: 'Conferindo arquivos' },
        { checked: 2, meter: 67, phone: 'Conferindo arquivos' },
        { checked: 3, meter: 100, phone: 'PC atualizado' },
      ]);
    });

    it('presses remove and then cuts the access', () => {
      const seen = walk(4, (element) => [
        one(element, '.row b').classList.contains('press'),
        one(element, '.row').classList.contains('gone'),
        text(element, '.net'),
        text(element, '.app p'),
      ]);
      expect(seen).toEqual([
        [false, false, 'PC da sala conectado', ''],
        [true, false, 'PC da sala conectado', ''],
        [false, true, 'Acesso encerrado', 'Acesso removido'],
        [false, true, 'Acesso encerrado', 'Acesso removido'],
      ]);
    });
  });

  describe('reduced motion', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
    });

    it('never advances on its own and keeps the status announced', () => {
      const { fixture, element } = render();
      setVisible(true);
      for (let at = 0; at < 24; at++) tick(fixture);
      expect(pressed(element)).toEqual(onlyPressed(0));
      expect(net(element)).toEqual(netAt('pair', 3));
      expect(one(element, '[role=status]').getAttribute('aria-live')).toBeNull();
    });

    it('still switches beats by hand, each one already finished and still', () => {
      const { fixture, element } = render();
      setVisible(true);
      BEATS.forEach((beat, index) => {
        choose(fixture, index);
        vi.advanceTimersByTime(5000);
        fixture.detectChanges();
        expect(pressed(element)).toEqual(onlyPressed(index));
        expect(net(element)).toEqual(netAt(beat, 3));
      });
    });
  });

  describe('technical details', () => {
    const items = (element: HTMLElement) =>
      [...element.querySelectorAll('.tech details li')].map((item) => item.textContent!.trim());

    it('starts closed and opens and closes from its summary', async () => {
      const { fixture, element } = render();
      const details = element.querySelector('details')!;
      const summary = one(element, '.tech summary');
      expect(summary.textContent!.trim()).toBe('Todos os detalhes técnicos');
      expect(details.open).toBe(false);
      summary.click();
      await fixture.whenStable();
      expect(details.open).toBe(true);
      summary.click();
      await fixture.whenStable();
      expect(details.open).toBe(false);
    });

    it('lists every beat followed by the rules that hold for all of them', () => {
      const { element } = render();
      const expected = [...HOW, ...ALWAYS];
      expect(items(element)).toHaveLength(expected.length);
      items(element).forEach((item, i) => expect(item).toContain(expected[i]));
    });

    it('keeps the list and its open state while the beat changes', () => {
      const { fixture, element } = render();
      const details = element.querySelector('details')!;
      const before = items(element);
      details.open = true;
      choose(fixture, 3);
      expect(details.open).toBe(true);
      expect(items(element)).toEqual(before);
      expect(text(element, '.tech > p')).toBe(before[3]);
    });
  });

  describe('QR drawing', () => {
    const path = (element: HTMLElement, selector: string) =>
      one(element, `${selector} .qr path`).getAttribute('d')!;
    /** The single modules of the drawing, as grid coordinates. */
    const modules = (d: string) =>
      [...d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((match) => [+match[1], +match[2]]);

    it('draws the same path on the PC screen and on the phone', () => {
      const { element } = render();
      expect(path(element, '.net')).toBe(path(element, '.app'));
    });

    it('draws the same path on every render and after leaving the beat', () => {
      const first = render();
      const drawn = path(first.element, '.net');
      choose(first.fixture, 2);
      choose(first.fixture, 0);
      expect(path(first.element, '.net')).toBe(drawn);
      expect(path(render().element, '.net')).toBe(drawn);
    });

    it('starts with the three corner squares', () => {
      const d = path(render().element, '.net');
      const finder = (x: number, y: number) =>
        `M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`;
      expect(d.startsWith(finder(0, 0) + finder(14, 0) + finder(0, 14))).toBe(true);
    });

    it('fills the rest of the grid and leaves the corner squares clear', () => {
      const drawn = modules(path(render().element, '.net'));
      expect(drawn.length).toBeGreaterThan(0);
      for (const [x, y] of drawn) {
        expect(x).toBeLessThan(21);
        expect(y).toBeLessThan(21);
        const nearCorner = (x < 8 && y < 8) || (x > 12 && y < 8) || (x < 8 && y > 12);
        expect(nearCorner, `module at ${x},${y}`).toBe(false);
      }
    });
  });
});
