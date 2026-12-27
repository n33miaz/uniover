import { signal } from '@angular/core';
import { GuestInviteTvs } from './guest-invite-tvs';
import { AccountTv } from './people-api';
import { TV_MODULE, applyModel } from './people-permissions';

const tv = (id: string, extra: Partial<AccountTv> = {}) =>
  ({ id, name: id.toUpperCase(), own: true, isDefault: false, ...extra }) as AccountTv;

const TVS = [tv('a'), tv('b', { isDefault: true }), tv('c', { own: false })];
const TV_CONTROL = applyModel([], 'tv-control');

describe('GuestInviteTvs', () => {
  function setup(read: () => Promise<readonly AccountTv[]> = async () => TVS) {
    const permissions = signal<readonly string[]>([TV_MODULE, 'other']);
    return { permissions, tvs: new GuestInviteTvs({ tvs: read }, permissions) };
  }

  it('presets the default TV only for the TV control model', async () => {
    const { permissions, tvs } = setup();
    await tvs.load();
    expect(tvs.shared()).toEqual([]);

    permissions.set(TV_CONTROL);

    expect(tvs.shared()).toEqual(['b']);
    expect(tvs.own().map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('restores the preset when entering TV control with nothing chosen', async () => {
    const { permissions, tvs } = setup();
    await tvs.load();
    tvs.choose([]);

    tvs.permissionsChanging(TV_CONTROL);
    permissions.set(TV_CONTROL);

    expect(tvs.shared()).toEqual(['b']);
  });

  it('shares only own chosen TVs and none without the TV module', async () => {
    const { permissions, tvs } = setup();
    await tvs.load();
    tvs.choose(['a', 'c']);
    expect(tvs.shared()).toEqual(['a']);

    permissions.set(['other']);

    expect(tvs.shared()).toEqual([]);
  });

  it('keeps the list already read when reading it again fails', async () => {
    let fail = true;
    const { tvs } = setup(async () => {
      if (fail) throw new Error('offline');
      return TVS;
    });
    expect(tvs.settled()).toBe(false);
    await tvs.load();
    expect(tvs.unavailable()).toBe(true);
    expect(tvs.settled()).toBe(true);

    fail = false;
    await tvs.load();
    fail = true;
    await tvs.load();

    expect(tvs.unavailable()).toBe(false);
    expect(tvs.own().length).toBe(2);
  });
});
