import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { pairApprover } from './pair-approver';

describe('pairApprover', () => {
  it.each([
    ['owner', [], 'owner'],
    ['guest', ['module:tv'], 'guest'],
    ['guest', ['module:pc'], 'guest'],
    ['guest', ['module:training'], 'guest'],
    ['guest', [], 'guest'],
  ])('a signed in %s with %j approves as %s', (role, permissions, expected) => {
    const session = TestBed.inject(SessionState);
    session.setToken('token', 600);
    const user = { id: 'u1', email: 'a@example.com', displayName: 'Raphael', role, permissions };
    session.setUser(user);
    expect(pairApprover(session).approver()).toBe(expected);
  });

  it('nobody approves without an account', () => {
    expect(pairApprover(TestBed.inject(SessionState)).approver()).toBeNull();
  });
});
