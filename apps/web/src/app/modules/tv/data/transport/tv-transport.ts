import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { TvSelection } from '../tv-selection';
import type { TvPowerOffOutcome } from '../tv-types';
import { AgentCarrier } from './agent-carrier';
import { NativeCarrier } from './native-carrier';
import { phoneCommandFailure } from './phone-errors';
import { isPhoneTv } from './phone-tvs';
import { type TvCommand, type TvCommandKind, TvNotSent } from './tv-carrier';

/**
 * Who carries a command to the TV in use: the phone when it reaches the TV, otherwise the PC of the TV. A command goes
 * to one of them. It moves to the PC only when the phone says that nothing was sent; one with an uncertain end is never
 * repeated.
 */
@Injectable({ providedIn: 'root' })
export class TvTransport {
  private readonly selection = inject(TvSelection);
  private readonly native = inject(NativeCarrier);
  private readonly agent = inject(AgentCarrier);

  /** The phone would take this command now. */
  carriesByPhone(kind: TvCommandKind): boolean {
    return this.native.carries(kind, this.selection.tvId());
  }

  async send(command: TvCommand): Promise<TvPowerOffOutcome | null> {
    // The TV of the tap, even if the person picks another one while the phone tries.
    const tvId = this.selection.tvId();
    const onlyPhone = isPhoneTv(tvId);
    if (this.native.carries(command.kind, tvId)) {
      try {
        return await this.native.send(command, tvId);
      } catch (error) {
        if (!(error instanceof TvNotSent)) throw error;
        if (onlyPhone) throw error.failure;
      }
    } else if (onlyPhone) {
      throw phoneCommandFailure('unsupported');
    }
    try {
      return await this.agent.send(command, tvId);
    } catch (error) {
      // The PC was only the second way: that it is off is not why a TV of this phone did not answer.
      const pcOff = error instanceof HttpErrorResponse && error.status === 503;
      throw pcOff && this.native.owns(command.kind, tvId)
        ? phoneCommandFailure('unreachable')
        : error;
    }
  }
}
