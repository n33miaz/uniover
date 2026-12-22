import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionState } from '../session/session-state';
import { PC_LEAVE_TIMEOUT_MS, PcChoice, pcChoiceStorageKey } from './pc-choice';

const DESK = { id: 'pc-desk', name: 'Desk' };
const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook' };

function setup(account: string | null = 'a') {
  const accountId = signal<string | null>(account);
  TestBed.configureTestingModule({
    providers: [{ provide: SessionState, useValue: { accountId: accountId.asReadonly() } }],
  });
  return { accountId, choice: TestBed.inject(PcChoice) };
}

describe('PcChoice', () => {
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('starts with nothing chosen and survives a reload', () => {
    const first = setup();
    expect(first.choice.id()).toBeNull();
    first.choice.choose(NOTEBOOK);
    TestBed.resetTestingModule();
    expect(setup().choice.current()).toEqual(NOTEBOOK);
  });

  it('keeps one choice per account and never lends it to another one', () => {
    const { accountId, choice } = setup();
    choice.choose(NOTEBOOK);
    accountId.set('b');
    expect(choice.id()).toBeNull();
    choice.choose(DESK);
    accountId.set('a');
    expect(choice.id()).toBe(NOTEBOOK.id);
    accountId.set(null);
    expect(choice.id()).toBeNull();
    choice.choose(DESK);
    expect(choice.id()).toBeNull();
  });

  it('ignores a stored value that is not a choice', () => {
    for (const raw of ['{', '7', '{"id":""}', '{"id":3,"name":"x"}']) {
      localStorage.setItem(pcChoiceStorageKey('a'), raw);
      expect(setup().choice.id()).toBeNull();
      TestBed.resetTestingModule();
    }
  });

  it('lets the previous PC go while it is still the chosen one, and only then changes', () => {
    const { choice } = setup();
    choice.choose(DESK);
    const scope = choice.scope();
    const seen: (string | null)[] = [];
    choice.onLeave(() => {
      throw new Error('a broken listener');
    });
    const off = choice.onLeave(() => {
      seen.push(choice.id());
    });
    choice.choose(NOTEBOOK);
    expect(seen).toEqual([DESK.id]);
    expect(choice.id()).toBe(NOTEBOOK.id);
    expect(choice.scope()).not.toBe(scope);
    expect(choice.leaving).toBeNull();
    off();
    choice.choose(DESK);
    expect(seen).toHaveLength(1);
  });

  it('only stores the PC that is already in use, or the one already chosen', () => {
    const { choice } = setup();
    const left = vi.fn();
    choice.onLeave(left);
    const scope = choice.scope();
    choice.choose(DESK, { samePc: true });
    choice.choose({ ...DESK, name: 'Renamed' });
    expect(left).not.toHaveBeenCalled();
    expect(choice.scope()).toBe(scope);
    expect(choice.current()?.name).toBe('Renamed');
  });

  it('waits for the releases, but a PC that is off does not hold the change', async () => {
    vi.useFakeTimers();
    const { choice } = setup();
    let release: () => void = () => undefined;
    choice.onLeave(() => new Promise<void>((resolve) => (release = resolve)));
    choice.choose(DESK);
    expect(choice.leaving).not.toBeNull();
    release();
    await choice.leaving;
    expect(choice.leaving).toBeNull();

    choice.choose(NOTEBOOK);
    await vi.advanceTimersByTimeAsync(PC_LEAVE_TIMEOUT_MS - 1);
    expect(choice.leaving).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(choice.leaving).toBeNull();
  });

  it('forgets a removed PC and says which one until it is dismissed or replaced', () => {
    const { accountId, choice } = setup();
    choice.forget();
    expect(choice.removed()).toBeNull();

    choice.choose(NOTEBOOK);
    choice.forget();
    expect(choice.id()).toBeNull();
    expect(choice.removed()).toEqual(NOTEBOOK);
    expect(localStorage.getItem(pcChoiceStorageKey('a'))).toBeNull();
    choice.dismissRemoved();
    expect(choice.removed()).toBeNull();

    choice.choose(NOTEBOOK);
    choice.forget();
    accountId.set('b');
    expect(choice.removed()).toBeNull();
  });
});
