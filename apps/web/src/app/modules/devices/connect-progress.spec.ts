import { TestBed } from '@angular/core/testing';
import { ConnectProgress } from './connect-progress';

describe('ConnectProgress', () => {
  it.each([
    ['start', 'Passo 1 de 6 · Abrir a Página', 1],
    ['approved', 'Passo 5 de 6 · Aprovar', 5],
    ['connected', 'Passo 6 de 6 · Pronto', 6],
  ])('says the step and fills the bar up to it (%s)', async (phase, label, filled) => {
    const fixture = TestBed.createComponent(ConnectProgress);
    fixture.componentRef.setInput('phase', phase);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const text = el.querySelector('[role="status"]')?.textContent;
    expect(text?.replace(/\s+/g, ' ').trim()).toBe(label);
    expect(el.querySelectorAll('.filled')).toHaveLength(filled);
  });
});
