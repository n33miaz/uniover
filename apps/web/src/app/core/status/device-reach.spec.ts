import { controllableTv } from '../../modules/tv/data/tv-hidden';
import type { TvSummary } from '../../modules/tv/data/tv-types';
import type { PcStatus } from '../modules/pc-availability';
import { type DeviceReadings, pcAnswers, reachOf, tvAnswers } from './device-reach';

const PC: PcStatus = { available: true, online: true, apps: [], capabilities: [], volume: null };
const reach = (readings: Partial<DeviceReadings>) =>
  reachOf({ pcs: [], tvs: [], phone: [], ...readings });

describe('tvAnswers', () => {
  it.each([
    ['ready', true],
    ['tv_off', true],
    ['tv_sleep', true],
    ['tv_unresponsive', false],
    ['pc_offline', false],
  ])('with the PC on, a TV with the link %s answers: %s', (state, answers) =>
    expect(tvAnswers({ items: [{ id: 'a', online: true, link: { version: 1, state } }] })).toEqual([
      { id: 'a', answers },
    ]),
  );

  it.each(['ready', 'tv_off', 'tv_standby', 'tv_sleep'])(
    'the link %s is worth more than an online flag that lags',
    (state) =>
      expect(
        tvAnswers({ items: [{ id: 'a', online: false, link: { version: 1, state } }] }),
      ).toEqual([{ id: 'a', answers: true }]),
  );

  it.each(['ready', 'tv_off', 'tv_standby', 'tv_sleep', 'tv_unresponsive', 'pc_offline'] as const)(
    'agrees with the TV picker on the link %s, whatever the online flag says',
    (state) => {
      for (const online of [true, false])
        expect(tvAnswers({ items: [{ id: 'a', online, link: { version: 1, state } }] })).toEqual([
          { id: 'a', answers: controllableTv({ online, link: state } as TvSummary) },
        ]);
    },
  );

  it.each([
    { version: 1, state: 'unknown' },
    { version: 1, state: 'new_state' },
    { version: 2, state: 'ready' },
    { version: 2, state: 'pc_offline' },
    null,
  ])('leaves it to the online flag when the link %j gives no verdict', (link) => {
    for (const online of [true, false])
      expect(tvAnswers({ items: [{ id: 'a', online, link }] })).toEqual([
        { id: 'a', answers: online },
      ]);
  });

  it('says nothing about a TV that only a phone reaches, or that does not say', () =>
    expect(
      tvAnswers({ items: [{ id: 'a', online: false, appOnly: true }, { id: 'b' }, null, {}] }),
    ).toEqual([
      { id: 'a', answers: null },
      { id: 'b', answers: null },
    ]));

  it.each([null, 'x', {}, { items: 1 }])('is null for %j', (body) =>
    expect(tvAnswers(body)).toBeNull(),
  );
});

describe('pcAnswers', () => {
  it('takes every PC of the account, own and shared', () =>
    expect(
      pcAnswers({
        ...PC,
        online: false,
        pcs: [
          { name: 'A', online: false, current: true },
          { name: 'B', online: true, current: false, shared: true },
        ],
      }),
    ).toEqual([false, true]));

  it('takes the one PC of an answer without the list', () => expect(pcAnswers(PC)).toEqual([true]));

  it('never counts the PC of somebody else nearby', () =>
    expect(pcAnswers({ ...PC, available: false, online: false, nearby: ['X'] })).toEqual([]));

  it('is null before the first reading', () => expect(pcAnswers(null)).toBeNull());
});

describe('reachOf', () => {
  it('one that answers is enough, even with something not read', () =>
    expect(reach({ pcs: [false, true], tvs: null })).toEqual({
      agent: 'online',
      agentLinked: true,
      pcs: { online: 1, total: 2 },
      tvs: { online: 0, total: 0 },
    }));

  it('is off only when everything was read and nothing answers', () => {
    expect(reach({ pcs: [false], tvs: null }).agent).toBe('unknown');
    expect(reach({ pcs: null, tvs: [{ id: 'a', answers: false }] }).agent).toBe('unknown');
    expect(reach({ pcs: [false], tvs: [{ id: 'a', answers: false }] }).agent).toBe('offline');
  });

  it('is not known while some device cannot be told and none answers', () => {
    const unseen = { id: 'a', answers: null };
    expect(reach({ pcs: [false], tvs: [unseen] })).toEqual({
      agent: 'unknown',
      agentLinked: true,
      pcs: { online: 0, total: 1 },
      tvs: { online: 0, total: 1 },
    });
    expect(reach({ tvs: [unseen, { id: 'b', answers: false }] }).agent).toBe('unknown');
    expect(reach({ pcs: [false], phone: [{ tvId: null, answers: null }] }).agent).toBe('unknown');
  });

  it('is not known when nobody can tell of any device', () =>
    expect(reach({ tvs: [{ id: 'a', answers: null }] })).toMatchObject({
      agent: 'unknown',
      agentLinked: true,
    }));

  it('has nothing linked without PCs and TVs', () =>
    expect(reach({})).toEqual({ agent: 'unknown', agentLinked: false }));

  it('counts a TV told by the PC and by the phone once, and the phone is enough', () =>
    expect(
      reach({ tvs: [{ id: 'a', answers: false }], phone: [{ tvId: 'a', answers: true }] }).tvs,
    ).toEqual({ online: 1, total: 1 }));

  it('the PC goes on being enough when the phone is not connected', () =>
    expect(
      reach({ tvs: [{ id: 'a', answers: true }], phone: [{ tvId: 'a', answers: null }] }).agent,
    ).toBe('online'));

  it('ignores a TV of the phone that the account no longer sees', () =>
    expect(reach({ phone: [{ tvId: 'gone', answers: true }] }).agentLinked).toBe(false));

  it('counts a TV that only this phone has, and a linked one with no list', () => {
    expect(reach({ phone: [{ tvId: null, answers: true }] }).agent).toBe('online');
    expect(reach({ tvs: null, phone: [{ tvId: 'a', answers: true }] }).agent).toBe('online');
  });
});
