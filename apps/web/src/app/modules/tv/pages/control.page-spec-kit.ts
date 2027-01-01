import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { TvPrefs } from '../data/tv-prefs';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore } from '../tv-test-kit';
import { ControlPage } from './control.page';

export type ControlPageFixture = ReturnType<typeof TestBed.createComponent<ControlPage>>;

export interface ControlPageSetup {
  store: FakeTvStore;
  fixture: ControlPageFixture;
  root: HTMLElement;
  scrollTo: ReturnType<typeof vi.fn>;
}

export const setupControlPage = (): ControlPageSetup => {
  sessionStorage.clear();
  localStorage.clear();
  const store = createFakeTvStore();
  const scrollTo = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    value: scrollTo,
    configurable: true,
  });
  TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
  const fixture = TestBed.createComponent(ControlPage);
  fixture.detectChanges();
  return { store, fixture, root: fixture.nativeElement, scrollTo };
};

export const renderControlPage = (fixture: ControlPageFixture) => fixture.detectChanges();

export const byControlLabel = (root: HTMLElement, label: string, scope: ParentNode = root) =>
  scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

export const controlPanels = (root: HTMLElement, host: ParentNode = root) =>
  host.querySelectorAll<HTMLElement>('.panel');

export const currentControlPage = (root: HTMLElement, host: ParentNode = root) =>
  [...controlPanels(root, host)].map((panel) => (panel.hasAttribute('inert') ? null : 'true'));

export const enableControlPages = (fixture: ControlPageFixture) => {
  TestBed.inject(TvPrefs).set({ showNumbers: true, showTouchpad: true });
  renderControlPage(fixture);
};

export const controlShortcutNames = (root: HTMLElement) =>
  [...root.querySelectorAll('.shortcut:not(.add)')].map((el) => el.getAttribute('aria-label'));
