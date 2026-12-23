import { TestBed } from '@angular/core/testing';
import { UniOverVolumeEvent } from '../../core/native/native-plugins';
import {
  HARDWARE_VOLUME_KEY,
  HardwareVolume,
  HardwareVolumeChoice,
  VolumeDirection,
} from './hardware-volume';

/** The app's bridge as the page sees it: one listener list and the last state asked for. */
function fakePlugin() {
  const listeners = new Set<(event: UniOverVolumeEvent) => void>();
  return {
    listeners,
    press: (event: UniOverVolumeEvent) => listeners.forEach((listener) => listener(event)),
    setEnabled: vi
      .fn<(options: { enabled: boolean; repeatMs?: number }) => Promise<unknown>>()
      .mockResolvedValue(undefined),
    addListener: vi.fn((_name: 'volumeKey', listener: (event: UniOverVolumeEvent) => void) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    }),
  };
}

function fakeDocument(plugin: object | null) {
  const doc = new EventTarget() as EventTarget & { visibilityState: string; defaultView: object };
  doc.visibilityState = 'visible';
  doc.defaultView = plugin ? { Capacitor: { Plugins: { UniOverVolume: plugin } } } : {};
  const show = (state: 'visible' | 'hidden') => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  return { doc: doc as unknown as Document, show };
}

describe('HardwareVolume', () => {
  let plugin: ReturnType<typeof fakePlugin>;
  let onKey: ReturnType<typeof vi.fn<(key: VolumeDirection, repeat: boolean) => void>>;

  beforeEach(() => {
    plugin = fakePlugin();
    onKey = vi.fn<(key: VolumeDirection, repeat: boolean) => void>();
  });

  it('does nothing without the bridge', () => {
    const { doc, show } = fakeDocument(null);
    const volume = new HardwareVolume(doc, onKey);
    expect(volume.supported).toBe(false);
    volume.start();
    show('hidden');
    show('visible');
    volume.stop();
    expect(onKey).not.toHaveBeenCalled();
  });

  it('asks for nothing before start', () => {
    const volume = new HardwareVolume(fakeDocument(plugin).doc, onKey);
    expect(volume.supported).toBe(true);
    expect(plugin.setEnabled).not.toHaveBeenCalled();
    expect(plugin.addListener).not.toHaveBeenCalled();
  });

  it('listens before asking for the buttons, and asks once', () => {
    const volume = new HardwareVolume(fakeDocument(plugin).doc, onKey, 300);
    volume.start();
    volume.start();
    expect(plugin.setEnabled.mock.calls).toEqual([[{ enabled: true, repeatMs: 300 }]]);
    expect(plugin.addListener.mock.invocationCallOrder[0]).toBeLessThan(
      plugin.setEnabled.mock.invocationCallOrder[0],
    );
  });

  it('delivers the two buttons and says which presses are repeats', () => {
    new HardwareVolume(fakeDocument(plugin).doc, onKey).start();
    plugin.press({ key: 'up', repeat: false });
    plugin.press({ key: 'down', repeat: true });
    expect(onKey.mock.calls).toEqual([
      ['up', false],
      ['down', true],
    ]);
  });

  it('ignores an event it does not know', () => {
    new HardwareVolume(fakeDocument(plugin).doc, onKey).start();
    plugin.press({ key: 'mute', repeat: false } as unknown as UniOverVolumeEvent);
    expect(onKey).not.toHaveBeenCalled();
  });

  it('gives the buttons back on stop', () => {
    const { doc, show } = fakeDocument(plugin);
    const volume = new HardwareVolume(doc, onKey);
    volume.start();
    volume.stop();
    expect(plugin.setEnabled).toHaveBeenLastCalledWith({ enabled: false });
    expect(plugin.listeners.size).toBe(0);
    show('hidden');
    show('visible');
    expect(plugin.setEnabled).toHaveBeenCalledTimes(2);
  });

  it('gives the buttons back while the page is hidden and takes them again', () => {
    const { doc, show } = fakeDocument(plugin);
    new HardwareVolume(doc, onKey).start();
    show('hidden');
    expect(plugin.setEnabled).toHaveBeenLastCalledWith({ enabled: false });
    expect(plugin.listeners.size).toBe(0);
    show('visible');
    expect(plugin.setEnabled).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }));
    expect(plugin.listeners.size).toBe(1);
  });

  it('waits for the page to show when it starts hidden', () => {
    const { doc, show } = fakeDocument(plugin);
    show('hidden');
    new HardwareVolume(doc, onKey).start();
    expect(plugin.setEnabled).not.toHaveBeenCalled();
    show('visible');
    expect(plugin.setEnabled).toHaveBeenCalledTimes(1);
  });

  it('survives an app that refuses', async () => {
    plugin.setEnabled.mockRejectedValue(new Error('refused'));
    const volume = new HardwareVolume(fakeDocument(plugin).doc, onKey);
    volume.start();
    volume.stop();
    await Promise.resolve();
    expect(plugin.listeners.size).toBe(0);
  });
});

describe('HardwareVolumeChoice', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('is on by default', () => {
    expect(TestBed.inject(HardwareVolumeChoice).enabled()).toBe(true);
  });

  it('is remembered on the device', () => {
    TestBed.inject(HardwareVolumeChoice).set(false);
    expect(localStorage.getItem(HARDWARE_VOLUME_KEY)).toBe('off');
    TestBed.resetTestingModule();
    const next = TestBed.inject(HardwareVolumeChoice);
    expect(next.enabled()).toBe(false);
    next.set(true);
    TestBed.resetTestingModule();
    expect(TestBed.inject(HardwareVolumeChoice).enabled()).toBe(true);
  });

  it('still changes for this visit when the storage refuses', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    const choice = TestBed.inject(HardwareVolumeChoice);
    choice.set(false);
    expect(choice.enabled()).toBe(false);
  });
});
