import { afterEach, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
import { MousePage } from './mouse.page';

export function setUpMousePage() {
  localStorage.clear();
  const store = createFakePcStore();
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: PcStore, useValue: store }],
  });
  // Os botões de clique são opcionais (desligados por padrão): os testes dos botões os ligam.
  const prefs = TestBed.inject(PcPrefs);
  prefs.set({ clickButtons: true });
  const fixture = TestBed.createComponent(MousePage);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  return { prefs, store, fixture, root };
}

export function pointerOn(pad: () => HTMLElement) {
  return (
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    id: number,
    x: number,
    y: number,
    timeStamp: number,
  ) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.assign(event, { pointerId: id, isPrimary: id === 1 });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    pad().dispatchEvent(event);
  };
}

/**
 * Registers the hooks that create and destroy the page; call it at the top of the `describe`. The
 * returned object holds the current test's state, filled by `beforeEach`, and the helpers on it.
 */
export function useMousePage() {
  const pad = (): HTMLElement => page.root.querySelector<HTMLElement>('.pad')!;
  const page = {
    prefs: undefined as unknown as PcPrefs,
    store: undefined as unknown as FakePcStore,
    fixture: undefined as unknown as ReturnType<typeof TestBed.createComponent<MousePage>>,
    root: undefined as unknown as HTMLElement,
    pad,
    button: (name: string) =>
      [...page.root.querySelectorAll<HTMLButtonElement>('.buttons button')].find(
        (b) => b.textContent?.trim() === name,
      )!,
    pointer: pointerOn(pad),
    /** The keyboard key of the module shell: it opens the phone keyboard, and only then the row of keys exists. */
    tapKeyboard: () => page.fixture.componentInstance.openKeyboard(),
    barKey: (name: string) => {
      if (!page.root.querySelector('app-pc-action-bar')) {
        page.tapKeyboard();
        page.fixture.detectChanges();
      }
      return page.root.querySelector<HTMLButtonElement>(
        `app-pc-action-bar button[aria-label="${name}"]`,
      )!;
    },
  };

  beforeEach(() => {
    Object.assign(page, setUpMousePage());
  });

  afterEach(() => page.fixture.destroy());

  return page;
}
