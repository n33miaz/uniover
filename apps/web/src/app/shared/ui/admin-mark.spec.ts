import { TestBed } from '@angular/core/testing';
import { AccountRole, SessionState } from '../../core/session/session-state';
import { AdminMark } from './admin-mark';

describe('AdminMark', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  function render(role: AccountRole | null): HTMLElement {
    if (role) {
      const session = TestBed.inject(SessionState);
      session.setToken('t', 600);
      session.setUser({ id: '1', email: 'a@b.c', displayName: 'A', role });
    }
    const fixture = TestBed.createComponent(AdminMark);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('is a word on the screen and a sentence for the screen reader', () => {
    const el = render('owner');
    const shown = el.querySelector('[aria-hidden="true"]');
    expect(shown?.textContent?.trim()).toBe('Admin');
    expect(el.querySelector('.ui-visually-hidden')?.textContent?.trim()).toBe(
      'só o administrador vê',
    );
  });

  it.each([['guest'], [null]] as const)('draws nothing when the role is %s', (role) => {
    expect(render(role).textContent?.trim()).toBe('');
  });
});
