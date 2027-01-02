import { TestBed } from '@angular/core/testing';
import { createFakeVacuumPlugin, nativeError, type FakeVacuumPlugin } from './fake-vacuum-plugin';
import { failureText } from './vacuum-errors';
import { VacuumStore } from './vacuum-store';
import { robotControls } from './vacuum-test-kit';
import { controlOf } from './vacuum-types';

const ROOM = { id: 'n1', family: 'tuya', name: 'Smart 700' };
const OTHER = { id: 'n2', family: 'tuya', name: 'Smart 900' };

interface State {
  controls: ReturnType<typeof robotControls>;
}

/** An answer that the test gives when it wants. */
function later<T>() {
  let answer!: (value: T) => void;
  let refuse!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => ([answer, refuse] = [resolve, reject]));
  return { promise, answer, refuse };
}

/** Lets every pending answer of the fake plugin run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

describe('VacuumStore', () => {
  let app: FakeVacuumPlugin;
  let store: VacuumStore;

  function install(...units: (typeof ROOM)[]) {
    app = createFakeVacuumPlugin(...units);
    app.install();
  }
  const unit = (id = 'n1') => store.units()?.find((one) => one.id === id);
  const value = (control: string, id = 'n1') => controlOf(unit(id), control)?.value;

  beforeEach(() => {
    install(ROOM);
    store = TestBed.inject(VacuumStore);
  });
  afterEach(() => app.remove());

  describe('the list of robots', () => {
    it('is unknown until the app tells it', async () => {
      expect(store.units()).toBeNull();
      await store.open();
      expect(store.units()?.map(({ id, name }) => [id, name])).toEqual([['n1', 'Smart 700']]);
    });

    it('gives a name to each robot, with or without one from the app', async () => {
      install(ROOM, { ...ROOM, id: 'n2' }, { ...ROOM, id: 'n3', name: '' });
      await store.open();
      expect(store.units()?.map(({ name }) => name)).toEqual([
        'Smart 700',
        'Smart 700 (2)',
        'Robô',
      ]);
    });

    it('keeps what it knew when the app stops telling, until it tells again', async () => {
      await store.open();
      app.list.mockRejectedValueOnce(nativeError('busy'));
      await store.refresh();
      expect(store.failure()).toBe('busy');
      expect(unit()?.name).toBe('Smart 700');

      await store.refresh();
      expect(store.failure()).toBeNull();
    });

    it('takes a rejection without a code as a plain failure', async () => {
      app.info.mockRejectedValueOnce(new Error('boom'));
      await store.open();
      expect(store.failure()).toBe('failed');
      expect(store.units()).toBeNull();
    });
  });

  describe('without the app', () => {
    beforeEach(() => app.remove());

    it('says that it is unsupported instead of listing', async () => {
      await store.open();
      expect(store.failure()).toBe('unsupported');
      expect(store.units()).toBeNull();
    });

    it('refuses a search, a connection and a removal', async () => {
      await expect(async () => store.search()).rejects.toMatchObject({ code: 'unsupported' });
      await expect(store.connect('f1', { key: 'k' })).rejects.toMatchObject({
        code: 'unsupported',
      });
      expect(await store.forget('n1')).toBe(failureText('unsupported'));
    });
  });

  describe('reading', () => {
    it('asks a robot once while it has not answered, and again after', async () => {
      await store.open();
      const answer = later<State>();
      app.state.mockClear().mockReturnValueOnce(answer.promise);
      const first = store.read('n1');
      expect(store.read('n1')).toBe(first);
      expect(app.state).toHaveBeenCalledTimes(1);
      answer.answer({ controls: robotControls() });
      await first;

      await store.read('n1');
      expect(app.state).toHaveBeenCalledTimes(2);
    });

    it('keeps the failure of one robot apart from the state of another', async () => {
      install(ROOM, OTHER);
      app.state.mockImplementation(async ({ id }) => {
        if (id === 'n2') throw nativeError('unreachable');
        return { controls: robotControls() };
      });
      await store.open();
      expect([unit()?.failure, value('battery')]).toEqual([null, 82]);
      expect([unit('n2')?.failure, unit('n2')?.controls]).toEqual(['unreachable', null]);
    });

    it('forgets the old state and line when the page opens again', async () => {
      await store.open();
      store.command('n1', { control: 'locate' });
      await settle();
      const answer = later<State>();
      app.state.mockReturnValueOnce(answer.promise);

      const opening = store.open();
      expect(store.note()).toBeNull();
      expect(unit()?.controls).toBeNull();
      answer.answer({ controls: robotControls() });
      await opening;
      expect(value('battery')).toBe(82);
    });

    it('keeps the state and the line of a robot with a command on its way', async () => {
      await store.open();
      const answer = later<State>();
      app.command.mockReturnValueOnce(answer.promise);
      store.command('n1', { control: 'locate' });

      await store.open();
      expect(value('battery')).toBe(82);
      expect(store.note()).toEqual({ kind: 'sending', unit: 'n1' });
      answer.answer({ controls: robotControls() });
      await settle();
      expect(store.note()).toEqual({ kind: 'confirmed', unit: 'n1' });
    });

    it('shows that it is reading only when the person asked about a robot', async () => {
      app.state.mockRejectedValueOnce(nativeError('unreachable'));
      await store.open();
      const answer = later<State>();
      app.state.mockReturnValueOnce(answer.promise);

      const reading = store.again('n1');
      expect(store.note()).toEqual({ kind: 'reading', unit: 'n1' });
      expect(unit()?.failure).toBeNull();
      await settle();
      answer.answer({ controls: robotControls() });
      await reading;
      expect(store.note()).toBeNull();
      expect(value('battery')).toBe(82);

      const all = store.again();
      expect(store.note()).toBeNull();
      await all;
    });

    it('drops the old state and the reading line when asking again fails', async () => {
      await store.open();
      app.state.mockRejectedValueOnce(nativeError('unreachable'));

      const reading = store.again('n1');
      expect(store.note()).toEqual({ kind: 'reading', unit: 'n1' });
      expect(value('battery')).toBe(82);
      await reading;
      expect([unit()?.failure, unit()?.controls]).toEqual(['unreachable', null]);
      expect(store.note()).toBeNull();
    });
  });

  describe('commands', () => {
    beforeEach(() => store.open());

    it('waits for the reading on its way, keeping what was asked on top', async () => {
      const reading = later<State>();
      app.state.mockReturnValueOnce(reading.promise);
      void store.read('n1');
      store.command('n1', { control: 'suction', value: 'high' });
      await settle();
      expect(app.command).not.toHaveBeenCalled();

      app.command.mockReturnValueOnce(later<State>().promise);
      reading.answer({ controls: robotControls({ suction: 'low' }) });
      await settle();
      expect(app.command).toHaveBeenCalledExactlyOnceWith({
        id: 'n1',
        control: 'suction',
        value: 'high',
      });
      expect(value('suction')).toBe('high');
      expect(store.note()).toEqual({ kind: 'sending', unit: 'n1' });
    });

    it('does not read a robot that still owes an answer', async () => {
      app.command.mockReturnValueOnce(later<State>().promise);
      app.state.mockClear();
      store.command('n1', { control: 'locate' });
      await store.read('n1');
      expect(app.state).not.toHaveBeenCalled();
    });

    it('shows what the robot answered, not what was asked', async () => {
      app.command.mockResolvedValueOnce({ controls: robotControls({ suction: 'low' }) });
      store.command('n1', { control: 'suction', value: 'high' });
      expect(value('suction')).toBe('high');
      await settle();
      expect(value('suction')).toBe('low');
      expect(store.note()).toEqual({ kind: 'confirmed', unit: 'n1' });
    });

    it('keeps the state after a failure that does not lose the robot', async () => {
      app.command.mockRejectedValueOnce(nativeError('busy'));
      store.command('n1', { control: 'suction', value: 'high' });
      await settle();
      expect(store.note()).toEqual({
        kind: 'failed',
        unit: 'n1',
        control: 'suction',
        code: 'busy',
        text: failureText('busy'),
      });
      expect([unit()?.failure, value('suction')]).toEqual([null, 'medium']);
    });

    it.each(['unreachable', 'no_network', 'permission', 'not_paired', 'unknown_unit', 'not_known'])(
      'drops the state after %s',
      async (code) => {
        app.command.mockRejectedValueOnce(nativeError(code));
        store.command('n1', { control: 'locate' });
        await settle();
        expect([unit()?.failure, unit()?.controls]).toEqual([code, null]);
        expect(store.note()).toMatchObject({ kind: 'failed', code });
      },
    );

    it('takes a new command after a failed one', async () => {
      app.command.mockRejectedValueOnce(nativeError('uncertain'));
      store.command('n1', { control: 'locate' });
      await settle();
      store.command('n1', { control: 'dock' });
      await settle();
      expect(app.command).toHaveBeenLastCalledWith({ id: 'n1', control: 'dock' });
      expect(store.note()).toEqual({ kind: 'confirmed', unit: 'n1' });
    });
  });

  describe('search and connection', () => {
    it('gives one search to who asks meanwhile, and a new one after it fails', async () => {
      const search = later<{ units: [] }>();
      app.discover.mockReturnValueOnce(search.promise);
      const first = store.search();
      expect(store.search()).toBe(first);
      search.refuse(nativeError('no_network'));
      await expect(first).rejects.toMatchObject({ code: 'no_network' });

      expect(await store.search()).toHaveLength(1);
      expect(app.discover).toHaveBeenCalledTimes(2);
    });

    it('tells whether this app can read a project', () => {
      expect(store.readsProjects).toBe(true);
      app.install('connectByProject');
      expect(store.readsProjects).toBe(false);
    });

    it('gives the id of the connected robot and lists it before its state arrives', async () => {
      install();
      app.state.mockReturnValue(later<State>().promise);
      expect(await store.connect('f1', { key: 'k' })).toEqual({ id: 'n1' });
      expect(unit()?.controls).toBeNull();
      expect(app.state).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
    });

    it('gives the code of a refused connection and lists nothing again', async () => {
      app.connect.mockRejectedValueOnce(nativeError('not_paired'));
      expect(await store.connect('f1', { key: 'k' })).toEqual({ code: 'not_paired' });
      expect(app.list).not.toHaveBeenCalled();
    });
  });

  describe('forgetting', () => {
    beforeEach(async () => {
      install(ROOM, OTHER);
      await store.open();
    });

    it('drops the robot from the list', async () => {
      expect(await store.forget('n1')).toBeNull();
      expect(store.units()?.map(({ id }) => id)).toEqual(['n2']);
    });

    it('drops a robot that the app no longer knows', async () => {
      app.forget.mockRejectedValueOnce(nativeError('unknown_unit'));
      expect(await store.forget('n1')).toBeNull();
      expect(store.units()?.map(({ id }) => id)).toEqual(['n2']);
    });

    it('keeps the robot and says why it could not', async () => {
      app.forget.mockRejectedValueOnce(nativeError('busy'));
      expect(await store.forget('n1')).toBe(failureText('busy'));
      expect(store.units()).toHaveLength(2);
    });

    it('waits for the reading on its way', async () => {
      const reading = later<State>();
      app.state.mockReturnValueOnce(reading.promise);
      void store.read('n1');
      const forgetting = store.forget('n1');
      await settle();
      expect(app.forget).not.toHaveBeenCalled();
      reading.answer({ controls: robotControls() });
      expect(await forgetting).toBeNull();
      expect(app.forget).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
    });
  });
});
