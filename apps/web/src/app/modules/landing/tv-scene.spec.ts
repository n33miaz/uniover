import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TvScene } from './tv-scene';

const APPS = ['Filmes', 'Séries', 'Música', 'Esportes', 'Infantil', 'Fotos'];
const BUTTONS = {
  up: '.arrow.up',
  down: '.arrow.down',
  left: '.arrow.left',
  right: '.arrow.right',
  ok: '.ok',
  back: '.remote .ui-btn',
};

type Button = keyof typeof BUTTONS;

let fixture: ComponentFixture<TvScene>;

const root = () => fixture.nativeElement as HTMLElement;
const find = <T extends Element = HTMLElement>(selector: string) =>
  root().querySelector<T & HTMLElement>(selector)!;
const status = () => find('[role=status]').textContent!.trim();
const isOpen = () => find('.app').classList.contains('open');
const lit = () => [...root().querySelectorAll('.tile.lit')].map((tile) => tile.textContent!.trim());
const cursor = () => {
  const style = find('.focus').style;
  return [style.getPropertyValue('--column'), style.getPropertyValue('--row')];
};
const tilt = () => {
  const style = find('app-landing-phone').style;
  return [style.getPropertyValue('--rx'), style.getPropertyValue('--ry')];
};

function click(...buttons: Button[]) {
  for (const button of buttons) find(BUTTONS[button]).click();
  fixture.detectChanges();
}

function keydown(key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  root().dispatchEvent(event);
  fixture.detectChanges();
  return event;
}

function create() {
  fixture = TestBed.createComponent(TvScene);
  fixture.detectChanges();
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('TvScene initial state', () => {
  beforeEach(create);

  it('focuses the first app with every app closed', () => {
    expect(status()).toBe('Em foco: Filmes');
    expect(lit()).toEqual(['Filmes']);
    expect(cursor()).toEqual(['0', '0']);
    expect(isOpen()).toBe(false);
    expect(tilt()).toEqual(['0deg', '0deg']);
  });

  it('draws one tile per app, with a logo on all but the last', () => {
    const tiles = [...root().querySelectorAll('.tile')];
    expect(tiles.map((tile) => tile.textContent!.trim())).toEqual(APPS);
    expect(tiles.map((tile) => tile.querySelector('img') !== null)).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
    ]);
  });

  it('names each arrow button of the remote', () => {
    const labels = [...root().querySelectorAll('.arrow')].map((arrow) =>
      arrow.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['Cima', 'Esquerda', 'Direita', 'Baixo']);
  });
});

describe('TvScene remote buttons', () => {
  beforeEach(create);

  it('moves the focus across the grid with the arrows', () => {
    const moves: [Button, string, string[]][] = [
      ['right', 'Séries', ['1', '0']],
      ['down', 'Infantil', ['1', '1']],
      ['left', 'Esportes', ['0', '1']],
      ['up', 'Filmes', ['0', '0']],
    ];
    for (const [button, app, position] of moves) {
      click(button);
      expect(status(), button).toBe(`Em foco: ${app}`);
      expect(lit(), button).toEqual([app]);
      expect(cursor(), button).toEqual(position);
    }
  });

  it('stops at the top left corner', () => {
    click('up', 'left');
    expect(cursor()).toEqual(['0', '0']);
  });

  it('stops at the right edge and the bottom row', () => {
    click('right', 'right', 'right');
    expect(status()).toBe('Em foco: Música');
    click('down', 'down', 'right');
    expect(status()).toBe('Em foco: Fotos');
    expect(cursor()).toEqual(['2', '1']);
  });

  it('opens the focused app with OK and closes it with back, keeping the focus', () => {
    click('right', 'ok');
    expect(status()).toBe('Aberto: Séries');
    expect(isOpen()).toBe(true);
    expect(find('.app strong').textContent).toBe('Séries');
    expect(find('.app img').getAttribute('src')).toBe('/tv/app-icons/netflix.png');

    click('back');
    expect(status()).toBe('Em foco: Séries');
    expect(isOpen()).toBe(false);
  });

  it('draws a play mark for the app that has no logo', () => {
    click('right', 'right', 'down', 'ok');
    expect(status()).toBe('Aberto: Fotos');
    expect(find('.app').querySelector('img')).toBeNull();
    expect(find('.app').querySelector('svg')).not.toBeNull();
  });

  it('ignores the arrows and a second OK while an app is open', () => {
    click('right', 'ok', 'right', 'down', 'left', 'up', 'ok');
    expect(status()).toBe('Aberto: Séries');
    expect(cursor()).toEqual(['1', '0']);
  });

  it('leaves the screen as it is on back with no app open', () => {
    click('right', 'back');
    expect(status()).toBe('Em foco: Séries');
    expect(isOpen()).toBe(false);
  });
});

describe('TvScene keyboard', () => {
  beforeEach(create);

  it('walks the grid with the arrow keys and keeps the page from scrolling', () => {
    const moves = [
      ['ArrowRight', 'Séries'],
      ['ArrowDown', 'Infantil'],
      ['ArrowLeft', 'Esportes'],
      ['ArrowUp', 'Filmes'],
    ];
    for (const [key, app] of moves) {
      expect(keydown(key).defaultPrevented, key).toBe(true);
      expect(status(), key).toBe(`Em foco: ${app}`);
    }
  });

  it.each(['Escape', 'Backspace'])('closes the open app with %s', (key) => {
    click('ok');
    expect(keydown(key).defaultPrevented).toBe(true);
    expect(status()).toBe('Em foco: Filmes');
  });

  it('leaves other keys to the browser', () => {
    for (const key of ['Enter', 'Tab', 'a']) {
      expect(keydown(key).defaultPrevented, key).toBe(false);
    }
    expect(status()).toBe('Em foco: Filmes');
  });
});

describe('TvScene remote feedback', () => {
  let animate: ReturnType<typeof vi.fn>;

  function setUp(calm: boolean) {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: calm }));
    create();
    animate = vi.fn();
    Object.assign(find('.wave'), { animate });
  }

  it.each<[Button, string[]]>([
    ['up', ['14deg', '0deg']],
    ['down', ['-14deg', '0deg']],
    ['left', ['0deg', '-18deg']],
    ['right', ['0deg', '18deg']],
  ])('tilts the phone toward %s for a moment and sends a wave', (button, angles) => {
    setUp(false);
    click(button);
    expect(tilt()).toEqual(angles);
    expect(animate).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(180);
    fixture.detectChanges();
    expect(tilt()).toEqual(['0deg', '0deg']);
  });

  it('keeps the phone still for a person who asked for less motion', () => {
    setUp(true);
    click('right');
    expect(status()).toBe('Em foco: Séries');
    expect(tilt()).toEqual(['0deg', '0deg']);
    expect(animate).not.toHaveBeenCalled();
  });
});

describe('TvScene self presentation', () => {
  it('runs a full tour that ends where it started, then starts over', () => {
    vi.useFakeTimers();
    let notify!: (entries: { isIntersecting: boolean }[]) => void;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: typeof notify) {
          notify = callback;
        }
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    create();
    notify([{ isIntersecting: true }]);

    const seen = Array.from({ length: 7 }, () => {
      vi.advanceTimersByTime(800);
      fixture.detectChanges();
      return status();
    });
    expect(seen).toEqual([
      'Em foco: Séries',
      'Em foco: Infantil',
      'Aberto: Infantil',
      'Em foco: Infantil',
      'Em foco: Esportes',
      'Em foco: Filmes',
      'Em foco: Séries',
    ]);
  });
});
