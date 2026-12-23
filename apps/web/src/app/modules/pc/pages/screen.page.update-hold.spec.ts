import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DirectChannel } from '../../../core/direct/direct-channel';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { PcStore } from '../data/pc-store';
import { ScreenConnectionState } from '../data/screen-connection-state';
import { createFakePcStore } from '../pc-test-kit';
import { ScreenPage } from './screen.page';

describe('ScreenPage and app updates', () => {
  it('holds an automatic update only while the PC picture is on show', () => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: DirectChannel,
          useValue: {
            pcSessionId: signal('pc-session'),
            pcOfferRefusal: signal(null),
            renewing: signal(false),
          },
        },
        { provide: PcStore, useValue: createFakePcStore() },
      ],
    });
    const fixture = TestBed.createComponent(ScreenPage);
    const state = (
      fixture.componentInstance as unknown as { connectionState: ScreenConnectionState }
    ).connectionState;
    const work = TestBed.inject(UnsavedWork);
    expect(work.hasUnsaved()).toBe(false);
    state.phase.set('live');
    expect(work.hasUnsaved()).toBe(false);
    state.hasFrame.set(true);
    expect(work.reasons()).toEqual(['live']);
    state.phase.set('paused');
    expect(work.hasUnsaved()).toBe(false);
    fixture.destroy();
  });
});
