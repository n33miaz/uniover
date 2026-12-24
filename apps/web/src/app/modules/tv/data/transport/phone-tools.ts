import { Injectable, inject } from '@angular/core';
import type {
  UniOverTvCleanup,
  UniOverTvLivreRequest,
  UniOverTvLivreState,
} from '../../../../core/native/native-plugins';
import { phoneCommandFailure, phoneErrorCode } from './phone-errors';
import { type PhoneTv, PhoneTvs } from './phone-tvs';

export type PhoneTool = 'cleanup' | 'livre';

/**
 * The long tasks the app does by itself on a TV that accepted this phone by its debugging port. The PC keeps them while it
 * is on, because it holds the list of apps to spare and the way back of what it changed: the screens ask here only
 * without it. A task that failed is never handed to the PC, since part of it may be done.
 */
@Injectable({ providedIn: 'root' })
export class PhoneTools {
  private readonly phones = inject(PhoneTvs);

  /** The app may have something to answer; in a browser nothing here is worth waiting for. */
  get present(): boolean {
    return this.phones.present;
  }

  /** The TV, when it lets this phone do the task. The session of the remote may be closed: the task has its own way. */
  find(tool: PhoneTool, tvId: string | null | undefined): PhoneTv | null {
    const tv = this.phones.find(tvId);
    return tv?.features.includes(tool) ? tv : null;
  }

  /** The same, on a page that opened without the remote: the TV is opened first, once. */
  async reach(tool: PhoneTool, tvId: string | null): Promise<PhoneTv | null> {
    await this.phones.start();
    if (this.phones.find(tvId)?.tried === false) await this.phones.open(tvId);
    return this.find(tool, tvId);
  }

  /** The phone talks to the TV now, whatever the TV lets it do. */
  reaches(tvId: string | null): boolean {
    return this.phones.find(tvId)?.status.reachable === true;
  }

  /** Fails in the shape of the API answers. */
  async cleanup(tv: PhoneTv, closeApps: boolean): Promise<UniOverTvCleanup> {
    try {
      return await this.phones.plugin()!.cleanup!({ id: tv.nativeId, closeApps });
    } catch (error) {
      throw phoneCommandFailure(phoneErrorCode(error));
    }
  }

  /** Fails with the closed code of the app. */
  livre(tv: PhoneTv, request: UniOverTvLivreRequest): Promise<UniOverTvLivreState> {
    return this.phones.plugin()!.livre!({ id: tv.nativeId, ...request });
  }
}
