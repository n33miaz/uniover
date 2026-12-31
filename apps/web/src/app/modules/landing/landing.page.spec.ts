import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { BRAND_MARK } from '../../core/brand/brand-mark';
import { LandingPage } from './landing.page';

const host = (fixture: ComponentFixture<unknown>) => fixture.nativeElement as HTMLElement;
const query = <T extends Element = HTMLElement>(
  fixture: ComponentFixture<unknown>,
  selector: string,
) => host(fixture).querySelector<T>(selector)!;
const texts = (fixture: ComponentFixture<unknown>, selector: string) =>
  [...host(fixture).querySelectorAll(selector)].map((e) => e.textContent!.trim());

async function render(url?: string): Promise<ComponentFixture<LandingPage>> {
  if (url) await TestBed.inject(Router).navigateByUrl(url);
  const fixture = TestBed.createComponent(LandingPage);
  await fixture.whenStable();
  return fixture;
}

function prefersReducedMotion(matches: boolean): void {
  vi.stubGlobal('matchMedia', () => ({ matches }));
}

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  TestBed.configureTestingModule({
    providers: [provideRouter([{ path: 'conhecer', children: [] }])],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('LandingPage rendering', () => {
  it.each([
    [undefined, 'home'],
    ['/conhecer', 'devices-connect'],
  ])('announces the drawing of the address %s', async (url, variant) => {
    const fixture = await render(url);
    expect(query(fixture, 'main').getAttribute('data-screen-ready')).toBe(variant);
  });

  it('draws the official brand mark beside the name', async () => {
    const fixture = await render();
    expect(query(fixture, '.brand span').textContent).toBe('UniOver');
    expect(query(fixture, '.brand rect').getAttribute('rx')).toBe(String(BRAND_MARK.corner));
    expect(query(fixture, '.brand circle').getAttribute('r')).toBe(String(BRAND_MARK.dot));
    expect(
      [...host(fixture).querySelectorAll('.brand path')].map((p) => p.getAttribute('d')),
    ).toEqual([BRAND_MARK.rightWave, BRAND_MARK.leftWave]);
  });

  it('lays out the sections in order', async () => {
    const fixture = await render();
    expect([...query(fixture, 'main').children].map((e) => e.localName)).toEqual([
      'section',
      'app-landing-tv-scene',
      'app-landing-pc-scene',
      'app-landing-security-scene',
      'app-landing-training-scene',
      'section',
      'section',
      'section',
      'section',
    ]);
    expect(texts(fixture, 'main > section > h1, main > section > h2')).toEqual([
      'A casa e o treino, num app só',
      'Como Começar',
      'Onde Roda',
      'O Que Protege os Seus Dados',
      'Proteções Que Já Valem',
      'Sua Vez',
    ]);
  });

  it('lists the three steps to start in order', async () => {
    const fixture = await render();
    expect(texts(fixture, '.steps h3')).toEqual(['Abra o Convite', 'Instale no PC', 'Libere a TV']);
  });

  it('gives every protection its own icon', async () => {
    const fixture = await render();
    const icons = [...host(fixture).querySelectorAll('.protections path')].map((p) =>
      p.getAttribute('d'),
    );
    expect(icons).toHaveLength(4);
    expect(new Set(icons).size).toBe(4);
    expect(icons.every(Boolean)).toBe(true);
  });
});

describe('LandingPage navigation', () => {
  it('offers to sign in at the top and at the end', async () => {
    const fixture = await render();
    const links = [...host(fixture).querySelectorAll('.actions a.primary')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/entrar', '/entrar']);
  });

  it('links each module tile to its scene on the same page', async () => {
    const fixture = await render('/conhecer');
    const tiles = [...host(fixture).querySelectorAll('nav a')];
    expect(tiles.map((a) => a.getAttribute('href'))).toEqual([
      '/conhecer#tv',
      '/conhecer#pc',
      '/conhecer#treino',
    ]);
    expect(tiles.map((a) => a.querySelector('img')!.getAttribute('src'))).toEqual([
      '/tv/favicon.svg',
      '/pc/favicon.svg',
      '/treino/favicon.svg',
    ]);
  });

  it.each([
    [false, 'smooth'],
    [true, 'auto'],
  ])('focuses the scene title and scrolls to it (reduced motion: %s)', async (calm, behavior) => {
    prefersReducedMotion(calm);
    const fixture = await render();
    const title = query(fixture, '#pc');
    const focus = vi.spyOn(title, 'focus');
    const scroll = vi.fn();
    title.parentElement!.scrollIntoView = scroll;
    query(fixture, 'nav a.pc').click();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(title);
    expect(scroll).toHaveBeenCalledWith({ behavior });
  });
});

describe('LandingPage opening stage', () => {
  function point(fixture: ComponentFixture<unknown>, pointerType: string, x: number, y: number) {
    const hero = query(fixture, '.hero');
    vi.spyOn(hero, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 400, 200));
    const event = new MouseEvent('pointermove', { clientX: x, clientY: y });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    hero.dispatchEvent(event);
    fixture.detectChanges();
  }

  const lean = (fixture: ComponentFixture<unknown>) => {
    const { style } = query(fixture, '.deck');
    return [style.getPropertyValue('--lean-x'), style.getPropertyValue('--lean-y')];
  };

  it('leans toward the mouse and settles when it leaves', async () => {
    const fixture = await render();
    expect(lean(fixture)).toEqual(['0', '0']);
    point(fixture, 'mouse', 500, 50);
    expect(lean(fixture)).toEqual(['1', '-1']);
    point(fixture, 'mouse', 200, 200);
    expect(lean(fixture)).toEqual(['-0.5', '0.5']);
    query(fixture, '.hero').dispatchEvent(new MouseEvent('pointerleave'));
    fixture.detectChanges();
    expect(lean(fixture)).toEqual(['0', '0']);
  });

  it('stays flat for a finger', async () => {
    const fixture = await render();
    point(fixture, 'touch', 500, 250);
    expect(lean(fixture)).toEqual(['0', '0']);
  });

  it('stays flat when the person asked for less motion', async () => {
    prefersReducedMotion(true);
    const fixture = await render();
    point(fixture, 'mouse', 500, 250);
    expect(lean(fixture)).toEqual(['0', '0']);
  });
});
