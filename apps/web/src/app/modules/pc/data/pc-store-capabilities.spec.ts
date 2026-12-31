import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { PcSharing } from './pc-sharing';
import { PcStoreCapabilities } from './pc-store-capabilities';
import {
  PC_CLICK_V2_CAPABILITY,
  PC_CLIPBOARD_CAPABILITY,
  PC_HIBERNATE_CAPABILITY,
  PC_KEY_V2_CAPABILITY,
  PC_LID_CAPABILITY,
  PC_MEDIA_STATE_CAPABILITY,
  PC_POWER_CANCEL_CAPABILITY,
  PC_POWER_V2_CAPABILITY,
  PC_TARGET_CAPABILITY,
  PC_TEXT_V2_CAPABILITY,
  PC_TEXT_V3_CAPABILITY,
  PC_VOLUME_CAPABILITY,
  PC_ZOOM_CAPABILITY,
} from './pc-types';

class TestPcStoreCapabilities extends PcStoreCapabilities {}

function setup(initial: readonly string[] = []) {
  const declared = signal<readonly string[]>(initial);
  const availability = { capabilities: declared.asReadonly() };
  const visible = signal<readonly string[] | null>(null);
  const sharing = {
    limit: vi.fn((capabilities: readonly string[]) => visible() ?? capabilities),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: availability },
      { provide: PcSharing, useValue: sharing },
    ],
  });
  return {
    store: TestBed.runInInjectionContext(() => new TestPcStoreCapabilities()),
    declared,
    visible,
    sharing,
  };
}

describe('PcStoreCapabilities', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('starts empty and reports every capability as unsupported', () => {
    const { store } = setup();

    expect(store.capabilities()).toEqual([]);
    expect(store.supportsKeyV2()).toBe(false);
    expect(store.supportsTextV2()).toBe(false);
    expect(store.supportsTextV3()).toBe(false);
    expect(store.supportsTarget()).toBe(false);
    expect(store.supportsClickV2()).toBe(false);
    expect(store.supportsZoom()).toBe(false);
    expect(store.supportsPowerV2()).toBe(false);
    expect(store.supportsHibernate()).toBe(false);
    expect(store.supportsLid()).toBe(false);
    expect(store.supportsPowerCancel()).toBe(false);
    expect(store.supportsNowPlaying()).toBe(false);
    expect(store.supportsClipboard()).toBe(false);
    expect(store.supportsVolume()).toBe(false);
  });

  it('reports each declared capability and requires power v2 for hibernate', () => {
    const capabilities = [
      PC_KEY_V2_CAPABILITY,
      PC_TEXT_V2_CAPABILITY,
      PC_TEXT_V3_CAPABILITY,
      PC_TARGET_CAPABILITY,
      PC_CLICK_V2_CAPABILITY,
      PC_ZOOM_CAPABILITY,
      PC_POWER_V2_CAPABILITY,
      PC_HIBERNATE_CAPABILITY,
      PC_LID_CAPABILITY,
      PC_POWER_CANCEL_CAPABILITY,
      PC_MEDIA_STATE_CAPABILITY,
      PC_CLIPBOARD_CAPABILITY,
      PC_VOLUME_CAPABILITY,
    ];
    const { store } = setup(capabilities);

    expect(store.capabilities()).toEqual(capabilities);
    expect(store.supportsKeyV2()).toBe(true);
    expect(store.supportsTextV2()).toBe(true);
    expect(store.supportsTextV3()).toBe(true);
    expect(store.supportsTarget()).toBe(true);
    expect(store.supportsClickV2()).toBe(true);
    expect(store.supportsZoom()).toBe(true);
    expect(store.supportsPowerV2()).toBe(true);
    expect(store.supportsHibernate()).toBe(true);
    expect(store.supportsLid()).toBe(true);
    expect(store.supportsPowerCancel()).toBe(true);
    expect(store.supportsNowPlaying()).toBe(true);
    expect(store.supportsClipboard()).toBe(true);
    expect(store.supportsVolume()).toBe(true);
  });

  it('does not report hibernate when power v2 is missing', () => {
    const { store } = setup([PC_HIBERNATE_CAPABILITY]);

    expect(store.supportsHibernate()).toBe(false);
  });

  it('reacts to capability updates and limits shared capabilities', () => {
    const { store, declared, visible, sharing } = setup([
      PC_KEY_V2_CAPABILITY,
      PC_CLIPBOARD_CAPABILITY,
    ]);

    expect(store.supportsKeyV2()).toBe(true);
    expect(store.supportsClipboard()).toBe(true);
    expect(sharing.limit).toHaveBeenCalledWith([PC_KEY_V2_CAPABILITY, PC_CLIPBOARD_CAPABILITY]);

    visible.set([PC_CLIPBOARD_CAPABILITY]);
    expect(store.capabilities()).toEqual([PC_CLIPBOARD_CAPABILITY]);
    expect(store.supportsKeyV2()).toBe(false);
    expect(store.supportsClipboard()).toBe(true);

    declared.set([PC_KEY_V2_CAPABILITY]);
    expect(store.capabilities()).toEqual([PC_CLIPBOARD_CAPABILITY]);
    visible.set(null);
    expect(store.capabilities()).toEqual([PC_KEY_V2_CAPABILITY]);
    expect(store.supportsKeyV2()).toBe(true);
    expect(store.supportsClipboard()).toBe(false);
  });
});
