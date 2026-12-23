import { HttpErrorResponse } from '@angular/common/http';
import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { status } from '../pc-test-kit';
import { PcApi } from './pc-api';
import { PcArmed } from './pc-armed';
import { CANCELLED } from './pc-failure';
import { PcInput } from './pc-input';
import { DOWN_TIMEOUT_MS, PcStore } from './pc-store';

const DESK = { id: 'pc-desk', name: 'Desk' };
const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook' };
const LEFT_DESK = { keepalive: true, pc: DESK.id };

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function signIn(id: string) {
  TestBed.inject(SessionState).setUser({
    id,
    email: `${id}@example.com`,
    displayName: id,
    role: 'owner',
  });
}

/** A store controlling the desk, with the notebook to change to. */
function setup() {
  const capabilities = [
    'pc.key.v2',
    'pc.media.state.v1',
    'pc.clipboard.v1',
    'pc.volume.v1',
    'pc.pointer.zoom.v1',
  ];
  const api = {
    pointer: vi.fn(() => Promise.resolve()),
    click: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
    key: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
    keyRelease: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
    text: vi.fn<(text: string) => Promise<void>>(() => Promise.resolve()),
    power: vi.fn<(...args: unknown[]) => Promise<string | null>>(() => Promise.resolve(null)),
    launch: vi.fn(() => Promise.resolve()),
    nowPlaying: vi.fn(() => Promise.resolve({})),
    readClipboard: vi.fn(() => Promise.resolve('')),
    volume: vi.fn<(change: object) => Promise<void>>(() => Promise.resolve()),
    zoom: vi.fn<(steps: number) => Promise<void>>(() => Promise.resolve()),
  };
  const current = signal<PcStatus | null>(status({ capabilities }));
  TestBed.configureTestingModule({
    providers: [
      { provide: PcApi, useValue: api },
      {
        provide: PcAvailability,
        useFactory: () => {
          const choice = TestBed.inject(PcChoice);
          return {
            status: current.asReadonly(),
            apps: () => [],
            capabilities: () => current()?.capabilities ?? [],
            volume: () => null,
            readsStarted: () => 0,
            lastRead: () => 0,
            power: () => null,
            inUse: computed(() => choice.id()),
            refresh: vi.fn(() => Promise.resolve(true)),
          };
        },
      },
    ],
  });
  signIn('person');
  const choice = TestBed.inject(PcChoice);
  choice.choose(DESK);
  const store = TestBed.inject(PcStore);
  TestBed.tick();
  const refresh = vi.mocked(TestBed.inject(PcAvailability).refresh);
  return { api, store, choice, refresh };
}

describe('PcStore on a change of PC', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('releases the held button on the previous PC, not on the new one', async () => {
    const { api, store, choice } = setup();
    await store.startDrag();
    expect(store.dragging()).toBe(true);
    api.click.mockClear();

    choice.choose(NOTEBOOK);
    TestBed.tick();
    await choice.leaving;

    expect(api.click.mock.calls).toEqual([['LEFT', 'UP', LEFT_DESK]]);
    expect(store.dragging()).toBe(false);
  });

  it('a late volume failure of the previous PC does not drop the one asked on the new PC', async () => {
    const { api, store, choice } = setup();
    const hung = deferred();
    api.volume.mockReturnValueOnce(hung.promise);
    void store.setVolume({ level: 20 });
    await flush();
    void store.setVolume({ level: 25 });
    choice.choose(NOTEBOOK);
    TestBed.tick();
    void store.setVolume({ level: 70 });

    hung.reject(new HttpErrorResponse({ status: 504 }));
    await flush();

    expect(api.volume.mock.calls).toEqual([[{ level: 20 }], [{ level: 70 }]]);
    expect(store.volume()?.level).toBe(70);
    expect(store.notice()).toBeNull();
  });

  it('a late zoom failure of the previous PC does not drop the pinch made on the new PC', async () => {
    const { api, store, choice } = setup();
    const hung = deferred();
    api.zoom.mockReturnValueOnce(hung.promise);
    store.zoomPointer(2);
    await flush();
    store.zoomPointer(5);
    choice.choose(NOTEBOOK);
    TestBed.tick();
    store.zoomPointer(3);

    hung.reject(new HttpErrorResponse({ status: 504 }));
    await flush();

    expect(api.zoom.mock.calls).toEqual([[2], [3]]);
  });

  it('a level that waited for the previous PC is never sent to the new one', async () => {
    const { api, store, choice } = setup();
    const slow = deferred();
    api.volume.mockReturnValueOnce(slow.promise);
    void store.setVolume({ level: 20 });
    await flush();
    void store.setVolume({ level: 25 });
    choice.choose(NOTEBOOK);

    slow.resolve();
    await flush();

    expect(api.volume.mock.calls).toEqual([[{ level: 20 }]]);
  });

  it('releases the held keys on the previous PC', async () => {
    const { api, store, choice } = setup();
    await store.holdKey('ALT');

    choice.choose(NOTEBOOK);
    TestBed.tick();
    await choice.leaving;

    expect(api.keyRelease.mock.calls).toEqual([['ALT', LEFT_DESK]]);
    expect(store.heldKeys()).toEqual([]);
  });

  it('sends nothing to the previous PC when it holds nothing', async () => {
    const { api, choice } = setup();
    choice.choose(NOTEBOOK);
    TestBed.tick();
    await choice.leaving;
    expect(api.click).not.toHaveBeenCalled();
    expect(api.keyRelease).not.toHaveBeenCalled();
  });

  it('waits for a press on its way, then releases it on the PC that got it', async () => {
    const { api, store, choice } = setup();
    const down = deferred();
    api.click.mockImplementationOnce(() => down.promise);
    const dragging = store.startDrag();
    await flush();

    choice.choose(NOTEBOOK);
    TestBed.tick();
    await flush();
    expect(api.click).toHaveBeenCalledTimes(1);

    down.resolve();
    await dragging;
    await choice.leaving;
    expect(api.click.mock.calls.slice(1)).toEqual([['LEFT', 'UP', LEFT_DESK]]);
    expect(store.dragging()).toBe(false);
  });

  it('releases on the previous PC a press that lands after everyone stopped waiting for it', async () => {
    const { api, store, choice } = setup();
    vi.useFakeTimers();
    const down = deferred();
    api.click.mockImplementationOnce(() => down.promise);
    void store.startDrag();
    await vi.advanceTimersByTimeAsync(0);
    choice.choose(NOTEBOOK);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(DOWN_TIMEOUT_MS + 5_000);
    api.click.mockClear();

    down.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.click.mock.calls).toEqual([['LEFT', 'UP', { pc: DESK.id }]]);
  });

  it('repeats a release that failed, and stops when the person signs out', async () => {
    const { api, store, choice } = setup();
    await store.holdKey('ALT');
    vi.useFakeTimers();
    api.keyRelease.mockRejectedValue(new HttpErrorResponse({ status: 504 }));
    choice.choose(NOTEBOOK);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.keyRelease).toHaveBeenCalledTimes(1);

    signIn('another');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.keyRelease).toHaveBeenCalledTimes(1);
  });

  it('never sends to the new PC a text that was waiting for the previous one', async () => {
    const { api, store, choice } = setup();
    const first = deferred();
    api.text.mockImplementationOnce(() => first.promise);
    void store.sendText('one');
    const second = store.sendText('two');
    await flush();

    // No effect has run yet: the queue itself has to notice.
    choice.choose(NOTEBOOK);
    first.resolve();

    expect(await second).toBe(CANCELLED);
    expect(api.text.mock.calls).toEqual([['one']]);
  });

  it('never sends to the new PC a click that waited for a movement of the previous one', async () => {
    const { api, store, choice } = setup();
    const move = deferred();
    api.pointer.mockImplementationOnce(() => move.promise);
    store.movePointer(10, 0, 16);
    const clicking = store.click('LEFT');
    await flush();

    choice.choose(NOTEBOOK);
    move.resolve();

    expect(await clicking).toBe(CANCELLED);
    expect(api.click).not.toHaveBeenCalled();
  });

  it('a late failure of the previous PC shows nothing and reads nothing again', async () => {
    const { api, store, choice, refresh } = setup();
    const launch = deferred();
    api.launch.mockImplementationOnce(() => launch.promise);
    const launching = store.launch('notes');

    choice.choose(NOTEBOOK);
    TestBed.tick();
    launch.reject(new HttpErrorResponse({ status: 409, error: { type: '/problems/pc-offline' } }));

    expect(await launching).toBe(CANCELLED);
    expect(store.notice()).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('drops a late clipboard text and a late track of the previous PC', async () => {
    const { api, store, choice } = setup();
    const text = deferred<string>();
    const track = deferred<object>();
    api.readClipboard.mockImplementationOnce(() => text.promise);
    api.nowPlaying.mockImplementationOnce(() => track.promise);
    const reading = store.readClipboard();
    const playing = store.nowPlaying();

    choice.choose(NOTEBOOK);
    TestBed.tick();
    text.resolve('secret of the desk');
    track.resolve({ title: 'song of the desk' });

    expect(await reading).toEqual({ ok: false, failure: CANCELLED });
    expect(await playing).toBeNull();
  });

  it('reads the state again when the chosen PC is not found', async () => {
    const { api, store, refresh } = setup();
    api.launch.mockRejectedValueOnce(new HttpErrorResponse({ status: 404 }));
    await store.launch('notes');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('clears the armed keys and what was still being typed', async () => {
    const { api, choice } = setup();
    const armed = TestBed.inject(PcArmed);
    const input = TestBed.inject(PcInput);
    TestBed.tick();
    armed.toggle('CTRL');
    const first = deferred();
    api.key.mockImplementationOnce(() => first.promise);
    input.sendKey('A', []);
    input.sendKey('B', []);
    await flush();

    choice.choose(NOTEBOOK);
    TestBed.tick();
    first.resolve();
    await flush();

    expect(armed.armed().size).toBe(0);
    expect(input.pending).toBe(0);
    expect(api.key).toHaveBeenCalledTimes(1);
  });
});
