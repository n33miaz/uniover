import { TestBed } from '@angular/core/testing';
import { PcConfirmSheet } from './confirm-sheet';

function setup(danger?: boolean) {
  const fixture = TestBed.createComponent(PcConfirmSheet);
  fixture.componentRef.setInput('heading', 'Enviar?');
  fixture.componentRef.setInput('text', 'São 3 MB no total.');
  fixture.componentRef.setInput('confirmLabel', 'Enviar');
  if (danger !== undefined) fixture.componentRef.setInput('danger', danger);
  document.body.append(fixture.nativeElement);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  return { fixture, confirm: root.querySelectorAll('button')[1] };
}

describe('PcConfirmSheet', () => {
  it('é vermelha só no que faz perder algo', () => {
    const risky = setup();
    expect(risky.confirm.classList).toContain('danger');
    risky.fixture.destroy();
    const plain = setup(false);
    expect(plain.confirm.classList).not.toContain('danger');
    expect(plain.confirm.classList).toContain('primary');
    plain.fixture.destroy();
  });
});
