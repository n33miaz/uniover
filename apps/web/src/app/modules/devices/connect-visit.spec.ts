import { TestBed } from '@angular/core/testing';
import { ConnectVisit, VISIT_KEY, readVisit } from './connect-visit';

const saved = (over: object = {}) =>
  JSON.stringify({ phase: 'install', startedAt: 10, userId: 'u1', pc: null, at: 100, ...over });

describe('readVisit', () => {
  it('gives back the saved step until it is too old', () => {
    expect(readVisit(saved(), 150, 60)?.phase).toBe('install');
    expect(readVisit(saved(), 161, 60)).toBeNull();
  });

  it.each([
    ['nothing', null],
    ['broken text', '{'],
    ['an unknown step', saved({ phase: 'toString' })],
    ['connected without a computer', saved({ phase: 'connected' })],
  ])('starts over with %s', (_name, raw) => {
    expect(readVisit(raw, 100, 60)).toBeNull();
  });
});

const SALA = { id: 'pc-1', name: 'PC da Sala' };

describe('ConnectVisit', () => {
  const create = () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [ConnectVisit] });
    return TestBed.inject(ConnectVisit);
  };
  beforeEach(() => sessionStorage.clear());

  it('never shows the computer of one account to another, not even after a reload', () => {
    const visit = create();
    visit.begin('open');
    visit.belongsTo('u1');
    visit.connected(SALA);
    const reloaded = create();
    reloaded.belongsTo('u1');
    expect(reloaded.pc()?.name).toBe('PC da Sala');
    reloaded.belongsTo('u2');
    expect(reloaded.pc()).toBeNull();
    expect(reloaded.phase()).toBe('start');
    expect(sessionStorage.getItem(VISIT_KEY)).not.toContain('PC da Sala');
  });

  it('starts over for another account, but goes on when the same one comes back', () => {
    const visit = create();
    visit.belongsTo('u1');
    visit.begin('open');
    visit.next();
    visit.next();
    expect(visit.belongsTo(null)).toBe(false);
    expect(visit.belongsTo('u1')).toBe(false);
    expect(visit.phase()).toBe('approve');
    visit.belongsTo(null);
    expect(visit.belongsTo('u2')).toBe(true);
    expect(visit.phase()).toBe('start');
  });

  it('keeps the steps taken without an account when the person signs in, whoever was here before', () => {
    const visit = create();
    visit.belongsTo('u1');
    visit.begin('open');
    visit.belongsTo(null);
    visit.restart();
    visit.begin('open');
    expect(visit.belongsTo('u2')).toBe(false);
    expect(visit.phase()).toBe('open');
  });

  it('can always go back from an approved computer', () => {
    const visit = create();
    visit.begin('open');
    visit.approved(SALA);
    const reloaded = create();
    expect(reloaded.pc()).toEqual(SALA);
    expect(reloaded.canGoBack()).toBe(true);
    reloaded.back();
    expect(reloaded.phase()).toBe('approve');
  });

  it('still counts from the first try when the approved computer had not connected', () => {
    vi.useFakeTimers({ now: 1_000 });
    const visit = create();
    visit.begin('open');
    visit.approved(SALA);
    vi.setSystemTime(9_000);
    visit.restart();
    visit.begin('open');
    expect(visit.startedAt()).toBe(1_000);
    expect(visit.pc()).toBeNull();
    visit.connected(SALA);
    visit.restart();
    visit.begin('open');
    expect(visit.startedAt()).toBe(9_000);
    vi.useRealTimers();
  });

  it('only a long enough absence counts, and only while downloading or opening', () => {
    const visit = create();
    visit.begin('download');
    expect(visit.returned(200)).toBe(false);
    expect(visit.returned(2_000)).toBe(true);
    expect(visit.returned(2_000)).toBe(true);
    expect(visit.phase()).toBe('install');
    expect(visit.returned(60_000)).toBe(false);
  });

  it('keeps the step, but not the computer, for the account that comes after a change asked here', () => {
    const visit = create();
    visit.belongsTo('u1');
    visit.begin('open');
    visit.approved(SALA);
    visit.back();
    visit.release();
    visit.belongsTo(null);
    const back = create();
    expect(back.belongsTo('u2')).toBe(false);
    expect(back.phase()).toBe('approve');
    expect(back.pc()).toBeNull();
  });
});
