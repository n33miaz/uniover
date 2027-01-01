import { TestBed } from '@angular/core/testing';
import type { Route } from '@angular/router';
import { ownerOnlyGuard } from '../../core/auth/role.guard';
import { AccountRole, SessionState } from '../../core/session/session-state';
import { AdminMark, isOwnerOnly } from './admin-mark';

describe('isOwnerOnly', () => {
  it.each([null, undefined])('returns false for %s', (route) => {
    expect(isOwnerOnly(route)).toBe(false);
  });

  it('returns false when the route has no canMatch guards', () => {
    expect(isOwnerOnly({ path: 'public' })).toBe(false);
  });

  it('returns false when canMatch contains unrelated guards', () => {
    const unrelatedGuard: NonNullable<Route['canMatch']>[number] = () => true;
    expect(isOwnerOnly({ path: 'public', canMatch: [unrelatedGuard] })).toBe(false);
  });

  it('returns true when canMatch includes ownerOnlyGuard', () => {
    expect(isOwnerOnly({ path: 'admin', canMatch: [ownerOnlyGuard] })).toBe(true);
  });

  it('returns false when canMatch is empty', () => {
    expect(isOwnerOnly({ path: 'public', canMatch: [] })).toBe(false);
  });

  it('finds ownerOnlyGuard after another guard', () => {
    const unrelatedGuard: NonNullable<Route['canMatch']>[number] = () => true;
    expect(isOwnerOnly({ path: 'admin', canMatch: [unrelatedGuard, ownerOnlyGuard] })).toBe(true);
  });

  it('does not take the guard of a child route as its own', () => {
    const route: Route = {
      path: 'parent',
      children: [{ path: 'admin', canMatch: [ownerOnlyGuard] }],
    };
    expect(isOwnerOnly(route)).toBe(false);
  });
});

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
    expect(el.querySelector('.ui-visually-hidden')?.closest('[aria-hidden="true"]')).toBeNull();
  });

  it.each([
    ['owner', 'Admin'],
    ['guest', ''],
    ['admin', ''],
  ])('before the user loads, follows the stored role hint %s', (hint, shown) => {
    localStorage.setItem('uniover.account-role', hint);
    const el = render(null);
    expect(el.querySelector('[aria-hidden="true"]')?.textContent?.trim() ?? '').toBe(shown);
  });

  it('shows the mark for a user sent without a role', () => {
    TestBed.inject(SessionState).setUser({ id: '1', email: 'a@b.c', displayName: 'A' });
    expect(render(null).querySelector('[aria-hidden="true"]')?.textContent?.trim()).toBe('Admin');
  });

  it('removes the mark and its sentence when the owner becomes a guest', () => {
    const session = TestBed.inject(SessionState);
    session.setUser({ id: '1', email: 'a@b.c', displayName: 'A', role: 'owner' });
    const fixture = TestBed.createComponent(AdminMark);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.children.length).toBe(2);

    session.setUser({ id: '1', email: 'a@b.c', displayName: 'A', role: 'guest' });
    fixture.detectChanges();
    expect(el.children.length).toBe(0);
  });

  it.each([['guest'], [null]] as const)('draws nothing when the role is %s', (role) => {
    expect(render(role).textContent?.trim()).toBe('');
  });

  it('updates when the session changes from guest to owner and is cleared', () => {
    const session = TestBed.inject(SessionState);
    const fixture = TestBed.createComponent(AdminMark);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent?.trim()).toBe('');

    session.setToken('t', 600);
    session.setUser({ id: '1', email: 'a@b.c', displayName: 'A', role: 'guest' });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent?.trim()).toBe('');

    session.setToken('t', 600);
    session.setUser({ id: '1', email: 'a@b.c', displayName: 'A', role: 'owner' });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-hidden="true"]')?.textContent?.trim()).toBe(
      'Admin',
    );

    session.clear();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent?.trim()).toBe('');
  });
});
