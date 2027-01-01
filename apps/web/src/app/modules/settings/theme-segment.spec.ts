import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { themePreferenceStorageKey } from '../../core/session/appearance.service';
import { ThemeSegment } from './theme-segment';

const ME = { id: '1', email: 'dono@exemplo.com', displayName: 'Dono da Casa' };

describe('ThemeSegment', () => {
  const api = { refresh: vi.fn(), me: vi.fn() };

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    api.refresh.mockReset().mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    api.me.mockReset().mockResolvedValue(ME);
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: AuthApi, useValue: api }],
    });
  });

  afterEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  async function render() {
    await TestBed.inject(AuthService).init();
    const fixture = TestBed.createComponent(ThemeSegment);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }
  const options = (el: HTMLElement) =>
    Array.from(el.querySelectorAll<HTMLInputElement>('input[type="radio"]'));

  it('offers Claro, Escuro and Automático, in that order, with automatic selected by default', async () => {
    const { el } = await render();
    expect(
      Array.from(el.querySelectorAll('.theme-label')).map((l) => l.textContent?.trim()),
    ).toEqual(['Claro', 'Escuro', 'Automático']);
    expect(options(el).map((o) => o.value)).toEqual(['light', 'dark', 'auto']);
    expect(options(el).map((o) => o.checked)).toEqual([false, false, true]);
  });

  it('shows a small picture of each theme, hidden from readers', async () => {
    const { el } = await render();
    const pictures = Array.from(el.querySelectorAll('label.theme > .preview'));
    expect(
      pictures.map((picture) =>
        ['light', 'dark', 'auto'].find((t) => picture.classList.contains(t)),
      ),
    ).toEqual(['light', 'dark', 'auto']);
    expect(pictures.every((picture) => picture.getAttribute('aria-hidden') === 'true')).toBe(true);
  });

  const lightOf = (el: HTMLElement) => el.querySelector<HTMLElement>('.edge > .ui-sweep')!;
  const frame = async () => {
    await new Promise((done) => requestAnimationFrame(done));
    TestBed.tick();
  };
  const endLap = async (el: HTMLElement) => {
    const end = Object.assign(new Event('animationend'), { animationName: 'ring-sweep-out' });
    lightOf(el).dispatchEvent(end);
    await frame();
  };

  it('laps the light once around the card at the first choice, and never on opening', async () => {
    const { fixture, el } = await render();
    const light = lightOf(el);
    await frame();
    expect(light.classList).not.toContain('sweep');

    options(el)[1].click();
    await frame();
    expect(light.classList).toContain('sweep');

    const end = new Event('animationend', { bubbles: true });
    Object.assign(end, { animationName: 'ring-sweep-in' });
    light.dispatchEvent(end);
    await fixture.whenStable();
    expect(light.classList).toContain('sweep');

    const last = new Event('animationend', { bubbles: true });
    Object.assign(last, { animationName: 'ring-sweep-out' });
    light.dispatchEvent(last);
    await fixture.whenStable();
    expect(light.classList).not.toContain('sweep');
  });

  it('does not lap the light again at the second choice', async () => {
    const { el } = await render();
    options(el)[1].click();
    await frame();
    await endLap(el);

    options(el)[0].click();
    await frame();
    expect(options(el)[0].checked).toBe(true);
    expect(lightOf(el).classList).not.toContain('sweep');
  });

  it('does not lap the light in the other page after the first choice', async () => {
    const list = await render();
    options(list.el)[1].click();
    await frame();
    expect(lightOf(list.el).classList).toContain('sweep');
    list.fixture.destroy();

    const { el } = await render();
    options(el)[0].click();
    await frame();
    expect(options(el)[0].checked).toBe(true);
    expect(lightOf(el).classList).not.toContain('sweep');
  });

  it('is one named group of radio buttons, so a reader announces it as a choice', async () => {
    const { el } = await render();
    expect(el.querySelector('fieldset legend')?.textContent?.trim()).toBe('Tema');
    expect(new Set(options(el).map((o) => o.name)).size).toBe(1);
  });

  it('switches the theme at once and persists the choice for the account', async () => {
    const { fixture, el } = await render();
    options(el)[1].click();
    fixture.detectChanges();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem(themePreferenceStorageKey('1'))).toBe('dark');
    expect(options(el).map((o) => o.checked)).toEqual([false, true, false]);

    options(el)[0].click();
    fixture.detectChanges();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem(themePreferenceStorageKey('1'))).toBe('light');
  });

  it('shows the saved choice when it opens', async () => {
    localStorage.setItem(themePreferenceStorageKey('1'), 'dark');
    const { el } = await render();
    expect(options(el).map((o) => o.checked)).toEqual([false, true, false]);
  });

  const track = (el: HTMLElement) => el.querySelector<HTMLElement>('.slide-switch')!;
  const point = (target: Element, type: string, clientX: number) =>
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX }),
    );

  it('slides one pill under the chosen side', async () => {
    const { fixture, el } = await render();
    expect(track(el).style.getPropertyValue('--slide-count')).toBe('3');
    expect(track(el).style.getPropertyValue('--slide-index')).toBe('2');
    options(el)[1].click();
    fixture.detectChanges();
    expect(track(el).style.getPropertyValue('--slide-index')).toBe('1');
  });

  it('moves the pill with the finger and chooses the side where it is released', async () => {
    const { fixture, el } = await render();
    // Três lados de 100 px, mais a folga de 4 px de cada ponta.
    track(el).getBoundingClientRect = () => ({ left: 0, width: 308 }) as DOMRect;
    point(track(el), 'pointerdown', 254);
    point(track(el), 'pointermove', 179);
    expect(track(el).style.getPropertyValue('--slide-drag')).toBe('1.25');
    expect(track(el).classList).toContain('dragging');
    point(track(el), 'pointermove', -50);
    expect(track(el).style.getPropertyValue('--slide-drag')).toBe('0');
    point(track(el), 'pointerup', 60);
    fixture.detectChanges();
    expect(options(el).map((o) => o.checked)).toEqual([true, false, false]);
    expect(track(el).style.getPropertyValue('--slide-drag')).toBe('');
    expect(track(el).classList).not.toContain('dragging');
  });

  it('keeps the choice when the drag is cancelled', async () => {
    const { fixture, el } = await render();
    track(el).getBoundingClientRect = () => ({ left: 0, width: 308 }) as DOMRect;
    point(track(el), 'pointerdown', 254);
    point(track(el), 'pointermove', 60);
    point(track(el), 'pointercancel', 60);
    fixture.detectChanges();
    expect(options(el).map((o) => o.checked)).toEqual([false, false, true]);
    expect(track(el).style.getPropertyValue('--slide-drag')).toBe('');
  });
});
