import { TestBed } from '@angular/core/testing';
import { AppearanceService } from '../session/appearance.service';
import { ThemeToggle } from './theme-toggle';

describe('ThemeToggle', () => {
  beforeEach(() => localStorage.clear());

  afterEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  async function render() {
    const appearance = TestBed.inject(AppearanceService);
    appearance.set('light');
    const fixture = TestBed.createComponent(ThemeToggle);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const button = el.querySelector('button')!;
    const track = () => el.querySelector<HTMLElement>('.slide-switch')!;
    return { appearance, fixture, button, track };
  }
  const point = (target: Element, type: string, clientX: number) =>
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX }),
    );

  it('keeps one button and slides the pill to the current theme', async () => {
    const { fixture, button, track } = await render();
    expect(track().style.getPropertyValue('--slide-index')).toBe('0');
    button.click();
    fixture.detectChanges();
    expect(track().style.getPropertyValue('--slide-index')).toBe('1');
  });

  it('chooses the side where the drag ends, without flipping back on the click after it', async () => {
    const { appearance, fixture, button, track } = await render();
    track().getBoundingClientRect = () => ({ left: 0, width: 96 }) as DOMRect;
    point(track(), 'pointerdown', 26);
    point(track(), 'pointermove', 80);
    point(track(), 'pointerup', 80);
    track().click();
    fixture.detectChanges();
    expect(appearance.preference()).toBe('dark');

    // Soltar do mesmo lado não troca nada.
    point(track(), 'pointerdown', 70);
    point(track(), 'pointermove', 90);
    point(track(), 'pointerup', 90);
    track().click();
    expect(appearance.preference()).toBe('dark');

    await new Promise((resolve) => setTimeout(resolve));
    button.click();
    expect(appearance.preference()).toBe('light');
  });
});
