import { HttpClient } from '@angular/common/http';
import { Injectable, Injector, inject } from '@angular/core';
import type { components } from '../../../../core/api/generated/schema';
import { APP_CONFIG } from '../../../../core/config/app-config';
import type { TvDirectCommandType } from '../../../../core/direct/direct-channel';
import { TvDirect } from '../tv-direct';
import { TvJoined } from '../tv-joined';
import { TvPcBack } from '../tv-pc-back';
import { TvSelection } from '../tv-selection';
import { parsePowerOffOutcome, type TvPowerOffOutcome } from '../tv-types';
import type { TvCarrier, TvCommand } from './tv-carrier';
import { touchHeaders } from './tv-operation';

const BASE = `${APP_CONFIG.apiBase}/v1/tv`;

/**
 * The PC of the TV carries the command: by the direct channel when it can take keys and text now, otherwise by the API.
 * The HTTP client is only looked up at the call, so the screen opens where none was provided.
 */
@Injectable({ providedIn: 'root' })
export class AgentCarrier implements TvCarrier {
  private readonly injector = inject(Injector);
  private readonly selection = inject(TvSelection);
  private readonly joined = inject(TvJoined);
  private readonly direct = inject(TvDirect);
  private readonly pcBack = inject(TvPcBack);

  carries(): boolean {
    return true;
  }

  async send(command: TvCommand, tvId: string | null): Promise<TvPowerOffOutcome | null> {
    const outcome = await this.carry(command, tvId);
    // The command of a TV left behind says nothing about the PC of the one in use.
    if (tvId === this.selection.tvId()) this.pcBack.tell();
    return outcome;
  }

  private async carry(command: TvCommand, tvId: string | null): Promise<TvPowerOffOutcome | null> {
    switch (command.kind) {
      case 'key': {
        // O canal leva a tecla (e o agente a põe na MESMA fila das teclas da nuvem); `false` é "nada saiu": a nuvem leva. Sem o canal o
        // pedido da nuvem sai na hora, sem esperar nada.
        const { key } = command;
        const body: components['schemas']['SendKeyRequest'] = { key, direction: null };
        await this.stream('tv.key.v3', { key }, 'keys', body, tvId);
        return null;
      }
      case 'text': {
        const body: components['schemas']['SendTextRequest'] = { text: command.text };
        await this.stream('tv.text.v1', { text: command.text }, 'text', body, tvId);
        return null;
      }
      case 'launch':
        await this.post(`shortcuts/${encodeURIComponent(command.id)}/launch`, null, tvId);
        return null;
      case 'settings': {
        const body: components['schemas']['OpenSettingsRequest'] = { screen: command.screen };
        await this.post('settings/open', body, tvId);
        return null;
      }
      case 'power-off': {
        const body: components['schemas']['PowerOffRequest'] | null = command.safe
          ? { mode: 'safe' }
          : null;
        return parsePowerOffOutcome(await this.post('power/off', body, tvId));
      }
    }
  }

  private async stream(
    type: TvDirectCommandType,
    message: Record<string, unknown>,
    path: string,
    body: unknown,
    tvId: string | null,
  ): Promise<void> {
    // The channel belongs to the TV in use: a command that began for another one goes by the API.
    if (tvId === this.selection.tvId() && this.direct.canUse()) {
      if (await this.direct.command(type, message)) return;
    }
    await this.direct.trackCloud(this.post(path, body, tvId));
  }

  private post(path: string, body: unknown, tvId: string | null): Promise<unknown> {
    return this.joined.send(
      this.injector.get(HttpClient).post<unknown>(`${BASE}/${path}`, body, {
        headers: touchHeaders(),
        ...(tvId ? { params: { tvId } } : {}),
      }),
    );
  }
}
