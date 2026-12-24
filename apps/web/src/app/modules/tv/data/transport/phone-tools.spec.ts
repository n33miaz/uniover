import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import { tvSupports } from '../tv-types';
import {
  CLEANED,
  type FakeTvPlugin,
  REACHABLE,
  createFakeTvPlugin,
  nativeError,
} from './fake-tv-plugin';
import { PhoneTools } from './phone-tools';
import { PhoneTvs, phoneTvsStorageKey } from './phone-tvs';

describe('PhoneTools', () => {
  let plugin: FakeTvPlugin;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: null }));
    plugin = createFakeTvPlugin();
    plugin.has('n1');
    plugin.wake.mockResolvedValue({ ...REACHABLE, adb: 'granted' });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
  });

  afterEach(() => {
    plugin.remove();
    localStorage.clear();
  });

  it('is nothing in a browser', async () => {
    const tools = TestBed.inject(PhoneTools);
    expect(tools.present).toBe(false);
    expect(await tools.reach('cleanup', 'phone:n1')).toBeNull();
  });

  it('opens the TV once to know if it lets this phone do the task', async () => {
    plugin.install();
    const tools = TestBed.inject(PhoneTools);
    expect(tools.find('cleanup', 'phone:n1')).toBeNull();
    expect((await tools.reach('cleanup', 'phone:n1'))?.nativeId).toBe('n1');
    expect((await tools.reach('livre', 'phone:n1'))?.nativeId).toBe('n1');
    expect(plugin.wake).toHaveBeenCalledTimes(1);
    expect(await tools.reach('cleanup', 'outra')).toBeNull();
  });

  it('is not offered before the TV accepts this phone, nor by an app without the task', async () => {
    plugin.wake.mockResolvedValue({ ...REACHABLE, adb: 'missing' });
    plugin.install();
    const tools = TestBed.inject(PhoneTools);
    expect(await tools.reach('cleanup', 'phone:n1')).toBeNull();
    plugin.state('n1', { adb: 'granted' });
    expect(tools.find('cleanup', 'phone:n1')).not.toBeNull();
    // Installing TV Livre may end the session of the remote: the debugging port is another one.
    plugin.state('n1', { adb: 'granted', reachable: false });
    expect(tools.find('livre', 'phone:n1')).not.toBeNull();
  });

  it('tells the menus what a TV only of this phone can do', async () => {
    plugin.install();
    await TestBed.inject(PhoneTools).reach('cleanup', 'phone:n1');
    const [tv] = TestBed.inject(PhoneTvs).deviceTvs();
    expect(tvSupports(tv, 'cleanup')).toBe(true);
    expect(tv.capabilities).toContain('tv.livre.v1');
    plugin.state('n1', { adb: 'missing' });
    const [without] = TestBed.inject(PhoneTvs).deviceTvs();
    expect(tvSupports(without, 'cleanup')).toBe(false);
    expect(without.capabilities).not.toContain('tv.livre.v1');
  });

  it('an older app offers neither', async () => {
    plugin.install();
    const plugins = (
      window as unknown as { Capacitor: { Plugins: { UniOverTv: Record<string, unknown> } } }
    ).Capacitor.Plugins;
    plugins.UniOverTv = { ...plugins.UniOverTv, cleanup: undefined, livre: undefined };
    const tools = TestBed.inject(PhoneTools);
    expect(await tools.reach('cleanup', 'phone:n1')).toBeNull();
    expect(await tools.reach('livre', 'phone:n1')).toBeNull();
  });

  it('asks the app by its own id and fails in the shape of the API', async () => {
    plugin.install();
    const tools = TestBed.inject(PhoneTools);
    const tv = (await tools.reach('cleanup', 'phone:n1'))!;
    expect(await tools.cleanup(tv, true)).toEqual(CLEANED);
    expect(plugin.cleanup).toHaveBeenCalledExactlyOnceWith({ id: 'n1', closeApps: true });
    plugin.cleanup.mockRejectedValue(nativeError('adb_unreachable'));
    await expect(tools.cleanup(tv, false)).rejects.toMatchObject({
      status: 502,
      error: { agentError: 'adb_unreachable' },
    });
  });
});
