import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AUTH_CONFIG } from '../auth/auth.service';
import { ResumeGrace } from '../connectivity/resume-grace';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import { SessionNoticeState } from './session-notice-state';
import { SessionState, type SessionStatus } from './session-state';

const RETRY_MS = 1_000;
const HOLD_MS = RETRY_MS + 1_500;

@Component({ template: '' })
class OwnLinePage {
  constructor() {
    inject(SessionNoticeState).host();
  }
}

describe('SessionNoticeState', () => {
  const status = signal<SessionStatus>('unknown');
  const accountId = signal<string | null>(null);
  const graceActive = signal(false);

  beforeEach(() => {
    vi.useFakeTimers();
    status.set('unknown');
    accountId.set(null);
    graceActive.set(false);
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionState, useValue: { status, accountId } },
        { provide: ResumeGrace, useValue: { active: graceActive } },
        { provide: AUTH_CONFIG, useValue: { lostResponseRetryMs: RETRY_MS } },
      ],
    });
  });

  afterEach(() => vi.useRealTimers());

  function create(): SessionNoticeState {
    const state = TestBed.inject(SessionNoticeState);
    TestBed.tick();
    return state;
  }

  function to(next: SessionStatus): void {
    status.set(next);
    TestBed.tick();
  }

  function wait(ms: number): void {
    vi.advanceTimersByTime(ms);
    TestBed.tick();
  }

  it('is due only while the session is pending', () => {
    const state = create();
    expect(state.due()).toBe(false);
    to('pending');
    expect(state.due()).toBe(true);
    to('authenticated');
    expect(state.due()).toBe(false);
    to('pending');
    expect(state.due()).toBe(true);
    to('anonymous');
    expect(state.due()).toBe(false);
  });

  it('restarts the whole quiet time when the opening goes back to unknown', () => {
    accountId.set('account-1');
    const state = create();
    to('pending');
    wait(QUIET_DROP_MS - 1);
    to('unknown');
    wait(QUIET_DROP_MS);
    to('pending');
    wait(QUIET_DROP_MS - 1);
    expect(state.due()).toBe(false);
    wait(1);
    expect(state.due()).toBe(true);
  });

  it('holds a session lost during the grace period for the retry delay plus a margin', () => {
    const state = create();
    graceActive.set(true);
    to('pending');
    graceActive.set(false);
    wait(HOLD_MS - 1);
    expect(state.due()).toBe(false);
    wait(1);
    expect(state.due()).toBe(true);
  });

  it('stays quiet after the hold while the grace period is still active', () => {
    const state = create();
    graceActive.set(true);
    to('pending');
    wait(HOLD_MS);
    expect(state.due()).toBe(false);
    graceActive.set(false);
    expect(state.due()).toBe(true);
  });

  it('does not hold a session already pending when the grace period starts', () => {
    const state = create();
    to('pending');
    graceActive.set(true);
    expect(state.due()).toBe(false);
    graceActive.set(false);
    expect(state.due()).toBe(true);
  });

  it('drops the running hold when the session is confirmed', () => {
    const state = create();
    graceActive.set(true);
    to('pending');
    wait(HOLD_MS - 500);
    to('authenticated');
    graceActive.set(false);
    to('pending');
    expect(state.due()).toBe(true);
  });

  it('gives a second loss during the grace period a full hold', () => {
    const state = create();
    graceActive.set(true);
    to('pending');
    wait(HOLD_MS - 500);
    to('authenticated');
    to('pending');
    graceActive.set(false);
    wait(HOLD_MS - 1);
    expect(state.due()).toBe(false);
    wait(1);
    expect(state.due()).toBe(true);
  });

  it('is hosted while at least one page draws its own line', () => {
    const state = create();
    expect(state.hosted()).toBe(false);
    const first = TestBed.createComponent(OwnLinePage);
    const second = TestBed.createComponent(OwnLinePage);
    expect(state.hosted()).toBe(true);
    first.destroy();
    expect(state.hosted()).toBe(true);
    second.destroy();
    expect(state.hosted()).toBe(false);
  });

  it('cancels the quiet time when destroyed', () => {
    accountId.set('account-1');
    const state = create();
    to('pending');
    TestBed.resetTestingModule();
    vi.advanceTimersByTime(QUIET_DROP_MS);
    expect(state.due()).toBe(false);
  });

  it('cancels the hold when destroyed', () => {
    const state = create();
    graceActive.set(true);
    to('pending');
    graceActive.set(false);
    TestBed.resetTestingModule();
    vi.advanceTimersByTime(HOLD_MS);
    expect(state.due()).toBe(false);
  });
});
