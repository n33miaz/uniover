import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Component } from '@angular/core';
import { AccountScope } from '../../../core/session/account-scope';
import { PrefersReducedMotion } from '../prefers-reduced-motion';
import { tourKey } from './tour-marks';
import { TourHost } from './tour-host';
import { DEFAULT_TOUR_CONFIG, TOUR_CONFIG, Tour } from './tour-step';
import { TourService } from './tour.service';

@Component({ template: '' })
class Blank {}

const TOUR: Tour = {
  id: 'tv',
  ready: 'body',
  steps: [
    { id: 'one', title: 'First', text: 'About the first.', art: 'tap' },
    { id: 'two', title: 'Second', text: 'About the second.', art: 'swipe' },
    { id: 'three', title: 'Third', text: 'About the third.' },
  ],
};

describe('TourHost', () => {
  let fixture: ComponentFixture<TourHost>;
  let harness: RouterTestingHarness;
  let opener: HTMLButtonElement;
  const reduced = signal(false);
  const loader = vi.fn(() => Promise.resolve(TOUR));
  const root = () => fixture.nativeElement as HTMLElement;
  const dialog = () => root().querySelector('dialog');
  const title = () => root().querySelector('h2')?.textContent?.replace(/\s+/g, ' ').trim();
  const button = (name: string) =>
    [...root().querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 5));
    fixture.detectChanges();
  };
  /** The tour opens after its file arrives and a timer fires: waited for, not guessed. */
  const opened = async () => {
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(dialog()).not.toBeNull();
    });
    await settle();
  };

  beforeEach(async () => {
    localStorage.clear();
    reduced.set(false);
    loader.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'tv', component: Blank },
          { path: 'tv/internet', component: Blank },
          { path: 'other', component: Blank },
          { path: 'elsewhere', component: Blank },
        ]),
        { provide: AccountScope, useValue: { id: signal('a') } },
        { provide: TOUR_CONFIG, useValue: { ...DEFAULT_TOUR_CONFIG, delayMs: 0 } },
        { provide: PrefersReducedMotion, useValue: { reduced } },
      ],
    });
    opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    harness = await RouterTestingHarness.create('/tv');
    fixture = TestBed.createComponent(TourHost);
    fixture.componentRef.setInput('loaders', { tv: loader });
    document.body.append(fixture.nativeElement);
    await opened();
  });
  afterEach(() => {
    fixture.destroy();
    opener.remove();
    localStorage.clear();
  });
  const mark = () => JSON.parse(localStorage.getItem(tourKey('a', 'tv')) ?? 'null');

  it('names and describes the dialog with the step, and moves the focus to its title', async () => {
    expect(dialog()?.hasAttribute('open')).toBe(true);
    expect(title()).toBe('Passo 1 de 3 First');
    expect(root().querySelector(`#${dialog()?.getAttribute('aria-labelledby')}`)).toBe(
      root().querySelector('h2'),
    );
    expect(
      root().querySelector(`#${dialog()?.getAttribute('aria-describedby')}`)?.textContent,
    ).toContain('About the first.');
    expect(document.activeElement).toBe(root().querySelector('h2'));
    expect(root().querySelector('.art')?.getAttribute('aria-hidden')).toBe('true');
    button('Próximo')!.click();
    await settle();
    expect(title()).toBe('Passo 2 de 3 Second');
    expect(document.activeElement).toBe(root().querySelector('h2'));
  });

  it('has Voltar from the second step on, and Entendi alone ends the last one', async () => {
    expect(button('Voltar')).toBeUndefined();
    button('Próximo')!.click();
    await settle();
    button('Voltar')!.click();
    await settle();
    expect(title()).toContain('First');
    button('Próximo')!.click();
    await settle();
    button('Próximo')!.click();
    await settle();
    expect(button('Pular')).toBeUndefined();
    expect(mark().doneAt).toBeUndefined();
    button('Entendi')!.click();
    await settle();
    expect(dialog()).toBeNull();
    expect(mark().doneAt).toBeTruthy();
    expect(document.activeElement).toBe(opener);
  });

  it.each<[string, () => void]>([
    ['Pular', () => button('Pular')!.click()],
    ['Esc', () => dialog()!.dispatchEvent(new Event('cancel', { cancelable: true }))],
    [
      'a tap outside the card',
      () => {
        dialog()!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        dialog()!.click();
      },
    ],
  ])('ends with %s', async (_, end) => {
    expect(mark().doneAt).toBeUndefined();
    end();
    await settle();
    expect(dialog()).toBeNull();
    expect(mark().doneAt).toBeTruthy();
  });

  it('stays open for a tap that starts on the card and ends outside', async () => {
    root()
      .querySelector('.card')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    dialog()!.click();
    await settle();
    expect(dialog()).not.toBeNull();
  });

  it('goes on with Enter and Space from the title', async () => {
    for (const [key, next] of [
      ['Enter', 'Second'],
      [' ', 'Third'],
    ]) {
      root()
        .querySelector('h2')!
        .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await settle();
      expect(title()).toContain(next);
    }
  });

  it('keeps the same steps and drops the movement when less motion is asked', async () => {
    expect(dialog()?.classList.contains('moves')).toBe(true);
    reduced.set(true);
    await settle();
    expect(dialog()?.classList.contains('moves')).toBe(false);
    expect(title()).toBe('Passo 1 de 3 First');
  });

  it('closes on leaving, loads each tour only in its own area and does not come back', async () => {
    await harness.navigateByUrl('/tv/internet');
    await settle();
    expect(dialog()).toBeNull();
    await harness.navigateByUrl('/other');
    await settle();
    expect(loader).toHaveBeenCalledTimes(1);
    await harness.navigateByUrl('/tv');
    await settle();
    await settle();
    expect(dialog()).toBeNull();
    expect(mark().doneAt).toBeUndefined();
  });

  describe('asked for from outside its area', () => {
    const tours = () => TestBed.inject(TourService);

    beforeEach(async () => {
      button('Pular')!.click();
      await settle();
      await harness.navigateByUrl('/other');
      await settle();
    });

    it('opens on arrival, even already seen, and only that time', async () => {
      tours().requestIn('tv');
      await harness.navigateByUrl('/tv');
      await opened();
      expect(title()).toBe('Passo 1 de 3 First');
      button('Pular')!.click();
      await settle();
      await harness.navigateByUrl('/other');
      await settle();
      await harness.navigateByUrl('/tv');
      await settle();
      await settle();
      expect(dialog()).toBeNull();
    });

    it('is dropped when the person goes somewhere else first', async () => {
      tours().requestIn('tv');
      await harness.navigateByUrl('/elsewhere');
      await settle();
      await harness.navigateByUrl('/tv');
      await settle();
      await settle();
      expect(dialog()).toBeNull();
    });
  });
});
