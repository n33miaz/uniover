import { computed, inject, signal } from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability, type PcVolumeLevel } from '../../../core/modules/pc-availability';
import { PcApi } from './pc-api';
import type { PcFailure } from './pc-failure';
import { clampVolumeLevel, type PcVolumeChange } from './pc-types';

/**
 * How long after a command that changes the volume the state of the PC is read again: the agent tells the new level as soon as
 * Windows applies the key, and the read right after shows the right number. Several commands in a row become a single read.
 */
export const VOLUME_REFRESH_MS = 450;

/** What the volume needs from the store that owns it. */
export interface PcStoreVolumeHost {
  /** The agent knows the absolute volume (`pc.volume.v1`). */
  readonly supported: () => boolean;
  readonly canSend: () => boolean;
  /** Drops what belonged to the previous account or PC, if it changed. */
  readonly syncAccount: () => void;
  /** Puts a request in the input queue of the store, in the order of the touches. */
  readonly queueInput: (call: () => Promise<void>) => Promise<PcFailure | null>;
}

/**
 * The volume of the PC for `PcStore`: the level to show, the one waiting to leave and the read that confirms it.
 *
 * Created by the store, in its injection context.
 */
export class PcStoreVolume {
  private readonly api = inject(PcApi);
  private readonly availability = inject(PcAvailability);
  private readonly choice = inject(PcChoice);

  constructor(private readonly host: PcStoreVolumeHost) {}

  /** The level the screen asked for and the PC has not confirmed in a state read yet (what the finger left on the slider). */
  private readonly asked = signal<PcVolumeLevel | null>(null);
  /** How many status reads had left when the PC accepted `asked`; `null` while it has not. */
  private readonly acceptedAt = signal<number | null>(null);
  /** `asked` until a read that left after the PC accepted it arrives, whoever asked for that read. */
  private readonly expected = computed<PcVolumeLevel | null>(() => {
    const accepted = this.acceptedAt();
    const confirmed = accepted !== null && this.availability.lastRead() > accepted;
    return confirmed ? null : this.asked();
  });
  /**
   * The current volume of the PC: what it told (read again with the state), or what the screen just asked for until the read
   * confirms it. `null` with an agent that does not know the absolute volume, or with no read yet: the screen makes up no number.
   */
  readonly level = computed<PcVolumeLevel | null>(() =>
    this.host.supported() ? (this.expected() ?? this.availability.volume()) : null,
  );

  /** The absolute volume waiting to leave (the last level and the last mute asked): one request at a time, the newest wins. */
  private pending: PcVolumeChange | null = null;
  private running = false;
  private refreshTimer: number | null = null;

  /** Shows the change at once and sends it, or leaves it waiting for the request in flight. The store checked it can be sent. */
  set(change: PcVolumeChange): Promise<PcFailure | null> {
    const level = change.level === undefined ? undefined : clampVolumeLevel(change.level);
    if (level === undefined && change.muted === undefined) return Promise.resolve(null);
    this.pending = {
      level: level ?? this.pending?.level,
      muted: change.muted ?? this.pending?.muted,
    };
    const shown = this.level();
    this.acceptedAt.set(null);
    this.asked.set({
      level: level ?? shown?.level ?? 0,
      muted: change.muted ?? shown?.muted ?? false,
    });
    return this.running ? Promise.resolve(null) : this.run();
  }

  /** The account or the PC changed: what was asked belonged to the previous one. */
  discard(): void {
    this.pending = null;
    this.asked.set(null);
  }

  /**
   * Reads the state of the PC again shortly (the agent tells the new level when the volume changes, by any path). With
   * `keepAsked` what the screen asked for stays until this read, or another one made after the PC accepted the request, arrives
   * (`expected`); without it (the volume keys, where the new level is not the one the screen had asked for) the old request is
   * forgotten now.
   */
  scheduleRefresh(keepAsked = false): void {
    if (!keepAsked) this.asked.set(null);
    if (!this.host.supported()) return;
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      void this.availability.refresh();
    }, VOLUME_REFRESH_MS);
  }

  private async run(): Promise<PcFailure | null> {
    this.running = true;
    let failure: PcFailure | null = null;
    try {
      while (this.pending !== null && this.host.canSend()) {
        const scope = this.choice.scope();
        failure = await this.host.queueInput(() => {
          const change = this.pending;
          this.pending = null;
          return change === null ? Promise.resolve() : this.api.volume(change);
        });
        this.host.syncAccount(); // what waited for the previous PC is dropped; what is left was asked on the current one
        if (failure !== null && this.choice.scope() === scope) {
          this.asked.set(null); // what the screen asked for did not arrive: back to what the PC told
          return failure;
        }
      }
      if (this.pending !== null) this.asked.set(null); // the PC went away before the last level left
    } finally {
      this.pending = null;
      this.running = false;
    }
    if (failure !== null) return failure;
    this.acceptedAt.set(this.availability.readsStarted());
    this.scheduleRefresh(true);
    return null;
  }
}
