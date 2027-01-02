import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { createFakePcStore } from '../pc-test-kit';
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
