import { TestBed } from '@angular/core/testing';
import { AuthState } from './auth-state';

// O estado completo (tom, papel, textos e ações projetadas) é coberto em auth-notice.spec.ts.
describe('AuthState with only the required inputs', () => {
  async function setup() {
    const fixture = TestBed.createComponent(AuthState);
    fixture.componentRef.setInput('icon', 'mail');
    fixture.componentRef.setInput('heading', 'Tudo pronto');
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('is neutral, announces nothing and leaves no empty paragraph', async () => {
    const { el } = await setup();

    expect(el.querySelector('h1')?.textContent).toBe('Tudo pronto');
    expect(el.dataset['tone']).toBe('neutral');
    expect(el.querySelector('[role]')).toBeNull();
    expect(el.querySelectorAll('p')).toHaveLength(0);
  });

  it('shows the advice without an explanation and drops it when it no longer applies', async () => {
    const { fixture, el } = await setup();

    fixture.componentRef.setInput('advice', 'Peça um novo link.');
    await fixture.whenStable();
    expect(el.querySelector('.advice')?.textContent).toBe('Peça um novo link.');
    expect(el.querySelector('.detail')).toBeNull();

    fixture.componentRef.setInput('advice', null);
    await fixture.whenStable();
    expect(el.querySelector('.advice')).toBeNull();
  });

  it('follows a change of tone and role while on screen', async () => {
    const { fixture, el } = await setup();

    fixture.componentRef.setInput('tone', 'warn');
    fixture.componentRef.setInput('role', 'status');
    await fixture.whenStable();

    expect(el.dataset['tone']).toBe('warn');
    expect(el.querySelector('[role="status"] h1')?.textContent).toBe('Tudo pronto');
  });
});
