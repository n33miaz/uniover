import { type Activity, activityText, activityWhen } from './family-activity-words';

const item = (action: string, over: Partial<Activity> = {}): Activity => ({
  id: '1',
  module: action.startsWith('tv.') ? 'tv' : 'devices',
  action,
  outcome: 'success',
  occurredAt: '2026-12-09T15:00:00Z',
  actor: null,
  target: null,
  targetAccount: null,
  detail: null,
  ip: null,
  userAgent: null,
  ...over,
});

describe('the words of an activity', () => {
  it.each([
    ['tv.key', 'Controle da TV usado'],
    ['tv.text', 'Texto enviado à TV'],
    ['tv.app.launch', 'App aberto na TV'],
    ['tv.power-off', 'TV desligada'],
    ['tv.something-new', 'TV usada'],
    ['pc_lock', 'PC bloqueado'],
    ['something_new', 'PC usado'],
  ])('says %s as "%s", and never the code', (action, text) => {
    expect(activityText(item(action))).toBe(text);
  });

  it('says which PC, and never the raw target of a TV', () => {
    expect(activityText(item('pc_lock', { target: 'Mesa' }))).toBe('PC bloqueado: Mesa');
    expect(activityText(item('tv.key', { target: 'VOLUME_UP/short' }))).toBe(
      'Controle da TV usado',
    );
  });

  it('says when, close to now in words', () => {
    const now = new Date(2026, 11, 9, 18);
    expect(activityWhen(item('tv.key', { occurredAt: local(9, 14, 5) }), now)).toBe('Hoje, 14h05');
    expect(activityWhen(item('tv.key', { occurredAt: local(8, 23, 0) }), now)).toBe('Ontem, 23h');
    expect(activityWhen(item('tv.key', { occurredAt: local(1, 7, 30) }), now)).toBe('01/12, 7h30');
  });

  it('says that an order of the TV did not work', () => {
    const now = new Date(2026, 11, 9, 18);
    const failed = item('tv.power-off', { outcome: 'failure', occurredAt: local(9, 14, 5) });
    expect(activityWhen(failed, now)).toBe('Hoje, 14h05. Não funcionou');
  });
});

const local = (day: number, hour: number, minute: number) =>
  new Date(2026, 11, day, hour, minute).toISOString();
