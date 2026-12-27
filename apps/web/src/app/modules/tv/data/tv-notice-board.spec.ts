import { EnvironmentInjector, createEnvironmentInjector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionNoticeState } from '../../../core/session/session-notice-state';
import {
  type NoticeClaim,
  type NoticeContent,
  type NoticeId,
  type NoticeLevel,
  TvNoticeBoard,
} from './tv-notice-board';

const notice = (level: NoticeLevel, label: string = level): NoticeContent => ({
  level,
  label,
  detail: `${label}.`,
});

describe('TvNoticeBoard', () => {
  let board: TvNoticeBoard;

  /** An owner with a life of its own, as a component has. */
  const owner = () => createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
  const claim = (id: NoticeId, first: NoticeClaim = null) => {
    const life = owner();
    const content = signal<NoticeClaim>(first);
    const mayDraw = life.runInContext(() => board.claim(id, content));
    return { content, mayDraw, leave: () => life.destroy() };
  };

  beforeEach(() => {
    board = TestBed.inject(TvNoticeBoard);
  });

  it('draws nothing and holds nobody back while no owner has something to say', () => {
    const toast = claim('toast');
    const wake = claim('wake');

    expect(board.current()).toBeNull();
    expect(board.overPanel()).toBe(false);
    expect(toast.mayDraw()).toBe(true);
    expect(wake.mayDraw()).toBe(true);
  });

  it('puts the most urgent level first, whatever the place in the list', () => {
    // Each more urgent notice comes from an owner further down the list.
    const owners = [
      claim('pairing', notice('info')),
      claim('toast', notice('progress')),
      claim('wake', notice('error')),
      claim('session', notice('action')),
    ];

    const drawn = owners.reverse().map(({ content }) => {
      const level = board.current()?.level;
      content.set(null);
      return level;
    });

    expect(drawn).toEqual(['action', 'error', 'progress', 'info']);
    expect(board.current()).toBeNull();
  });

  it('breaks a tie inside one level by the list, not by who claimed first', () => {
    const slow = claim('slow', notice('error', 'slow'));
    const toast = claim('toast', notice('error', 'toast'));

    expect(board.current()?.label).toBe('toast');
    expect(toast.mayDraw()).toBe(true);
    expect(slow.mayDraw()).toBe(false);
  });

  it('lets an open panel speak before anything more urgent on the page below it', () => {
    claim('permission-sheet', notice('action'));
    const panel = claim('panel', notice('info', 'panel'));

    expect(board.current()?.label).toBe('panel');
    expect(board.overPanel()).toBe(true);

    panel.content.set(null);

    expect(board.current()?.level).toBe('action');
    expect(board.overPanel()).toBe(false);
  });

  it('shows a waiting notice when its turn comes and never one that stopped being true', () => {
    const first = claim('pairing', notice('error', 'first'));
    const stale = claim('toast', notice('error', 'stale'));
    claim('slow', notice('error', 'last'));

    stale.content.set(null);
    expect(board.current()?.label).toBe('first');
    first.content.set(null);

    expect(board.current()?.label).toBe('last');
  });

  it('draws no notice while an owner shows its own dialog, which counts as an action', () => {
    const error = claim('pairing', notice('error'));
    const dialog = claim('permission-note', 'dialog');

    expect(board.current()).toBeNull();
    expect(dialog.mayDraw()).toBe(true);
    expect(error.mayDraw()).toBe(false);

    dialog.content.set(null);

    expect(board.current()?.level).toBe('error');
    expect(error.mayDraw()).toBe(true);
  });

  it('forgets only the claim of the owner that left, even when two share a place', () => {
    const old = claim('toast', notice('info', 'old'));
    claim('toast', notice('info', 'new'));

    old.leave();

    expect(board.current()?.label).toBe('new');
  });

  it('keeps the strip of the app out while at least one page draws the line', () => {
    const strip = TestBed.inject(SessionNoticeState);
    const state = () => [board.hosted(), strip.hosted()];
    const [first, second] = [owner(), owner()];
    expect(state()).toEqual([false, false]);

    first.runInContext(() => board.host());
    second.runInContext(() => board.host());
    first.destroy();
    expect(state()).toEqual([true, true]);

    second.destroy();
    expect(state()).toEqual([false, false]);
  });
});
