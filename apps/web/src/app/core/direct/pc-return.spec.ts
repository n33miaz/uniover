import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import { PcReturn } from './pc-return';

/** The keys as `PcHttp` builds them: the account, then the PC it named, if any. */
const ANY = 'account:';
const NAMED = 'account:pc-desk';

const DESK = { agentId: 'pc-desk', online: true };
const NOTEBOOK = { agentId: 'pc-notebook', online: true };
const PC = {
  available: true,
  online: true,
  agentId: DESK.agentId,
  capabilities: ['pc.rtc.v1'],
  pcs: [DESK],
};
const UNKNOWN = { available: false, online: false, capabilities: [] };

describe('PcReturn', () => {
  let comeback: PcReturn;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
    comeback = new PcReturn();
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ['nothing', undefined],
    ['a null', null],
    ['text', 'offline'],
    ['a number', 0],
    ['an empty object', {}],
    ['an online flag that is not a boolean', { ...UNKNOWN, online: 'false' }],
  ])('passes %s through and keeps what it had seen', (_, answer) => {
    comeback.settle(ANY, PC);
    expect(comeback.settle(ANY, answer)).toBe(answer);
    expect(comeback.waiting).toBe(false);
    expect(comeback.settle(ANY, UNKNOWN)).toBe(PC);
  });

  it('counts the quiet time from the first unknown answer, and stops waiting on its own', () => {
    comeback.settle(ANY, PC);
    vi.setSystemTime(5_000);
    expect(comeback.settle(ANY, UNKNOWN)).toBe(PC);
    vi.setSystemTime(5_000 + QUIET_DROP_MS - 1);
    expect(comeback.settle(ANY, UNKNOWN)).toBe(PC);
    expect(comeback.waiting).toBe(true);
    vi.setSystemTime(5_000 + QUIET_DROP_MS);
    expect(comeback.waiting).toBe(false);
    expect(comeback.settle(ANY, UNKNOWN)).toBe(UNKNOWN);
  });

  it('gives a later drop its own quiet time after the PC came back', () => {
    comeback.settle(ANY, PC);
    comeback.settle(ANY, UNKNOWN);
    vi.setSystemTime(QUIET_DROP_MS - 1);
    comeback.settle(ANY, PC);
    vi.setSystemTime(3 * QUIET_DROP_MS);
    expect(comeback.settle(ANY, UNKNOWN)).toBe(PC);
    expect(comeback.waiting).toBe(true);
  });

  it('keeps each key apart, and gives all of them up at once', () => {
    comeback.settle(ANY, PC);
    expect(comeback.settle('other:', UNKNOWN)).toBe(UNKNOWN);
    comeback.settle(NAMED, PC);
    comeback.settle(ANY, UNKNOWN);
    comeback.settle(NAMED, UNKNOWN);
    comeback.giveUp();
    expect(comeback.waiting).toBe(false);
    expect(comeback.settle(ANY, UNKNOWN)).toBe(UNKNOWN);
    expect(comeback.settle(NAMED, UNKNOWN)).toBe(UNKNOWN);
  });

  it('shows the list without the named PC, while still waiting for it', () => {
    const without = { ...UNKNOWN, pcs: [NOTEBOOK] };
    comeback.settle(NAMED, PC);
    expect(comeback.settle(NAMED, without)).toBe(without);
    expect(comeback.waiting).toBe(true);
    expect(comeback.settle(NAMED, UNKNOWN)).toBe(PC);
  });

  it.each([
    ['an empty list', []],
    ['a list that is not one', 'pc-notebook'],
  ])('holds the named PC against %s', (_, pcs) => {
    comeback.settle(NAMED, PC);
    expect(comeback.settle(NAMED, { ...UNKNOWN, pcs })).toBe(PC);
  });

  it('holds the PC in use against a list of others when none was named', () => {
    comeback.settle(ANY, PC);
    expect(comeback.settle(ANY, { ...UNKNOWN, pcs: [NOTEBOOK] })).toBe(PC);
  });

  it('takes another PC at once while the one in use is still listed as connected', () => {
    const other = { ...PC, agentId: NOTEBOOK.agentId, pcs: [NOTEBOOK, DESK] };
    comeback.settle(ANY, PC);
    expect(comeback.settle(ANY, other)).toBe(other);
    expect(comeback.waiting).toBe(false);
  });

  it.each([
    ['listed as off', [{ ...DESK, online: false }]],
    ['listed among broken entries', [null, 'pc-desk']],
    ['not listed at all', undefined],
  ])('waits for the PC in use when another answers and it is %s', (_, pcs) => {
    comeback.settle(ANY, PC);
    expect(comeback.settle(ANY, { ...PC, agentId: NOTEBOOK.agentId, pcs })).toBe(PC);
    expect(comeback.waiting).toBe(true);
  });

  it('takes an answer that names no PC as the same one', () => {
    const unnamed = { available: true, online: true, capabilities: ['pc.rtc.v1'] };
    comeback.settle(ANY, PC);
    expect(comeback.settle(ANY, unnamed)).toBe(unnamed);
    expect(comeback.waiting).toBe(false);
  });

  it.each([
    ['no capabilities', undefined],
    ['capabilities that are not a list', 'pc.rtc.v1'],
  ])('waits when a connected PC answers with %s', (_, capabilities) => {
    comeback.settle(ANY, PC);
    expect(comeback.settle(ANY, { ...PC, capabilities })).toBe(PC);
  });

  it('does not wait for capabilities a PC never declared', () => {
    const bare = { ...PC, capabilities: [] };
    comeback.settle(ANY, bare);
    const again = { ...bare };
    expect(comeback.settle(ANY, again)).toBe(again);
    expect(comeback.waiting).toBe(false);
  });
});
