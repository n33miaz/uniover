import { Injectable, InjectionToken, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { DEVICE_KEYS } from '../auth/device-keys';
import type { DirectScope } from './direct-messages';
import { PcHttp } from './pc-http';
import { namesPeer, withPeerProof } from './peer-proof';

/** Quanto a coleta de candidatos pode levar antes de a oferta sair com o que já há. */
export const GATHER_TIMEOUT_MS = 2_000;

/** A resposta do `POST /pc/rtc/offer`. */
export interface DirectAnswer {
  readonly sessionId: string;
  readonly sdp: string;
  readonly token: string;
  /** O que a API concedeu ao canal; uma API de antes não diz, e então é só o PC. */
  readonly scopes: readonly DirectScope[];
  /** O PC da própria pessoa em que o canal abriu; ausente num canal só da TV ou com uma API de antes. */
  readonly agentId?: string;
}

/** O que a oferta pede: os escopos e, com o da TV, qual TV (sem ela a API usa a única que a conta vê). */
export interface DirectOfferRequest {
  readonly parentSessionId?: string;
  readonly scopes: readonly DirectScope[];
  readonly tvId: string | null;
}

/**
 * A fábrica do `RTCPeerConnection`: `null` onde o navegador não tem WebRTC (o WebKit dos testes, um app antigo). Sem
 * servidor de terceiros (`iceServers` vazio): nenhum STUN de ninguém, nenhum IP público na oferta.
 */
export const PC_RTC_FACTORY = new InjectionToken<(() => RTCPeerConnection) | null>(
  'PC_RTC_FACTORY',
  {
    providedIn: 'root',
    factory: () =>
      typeof RTCPeerConnection === 'undefined'
        ? null
        : () => new RTCPeerConnection({ iceServers: [] }),
  },
);

/** A sinalização do canal direto: a oferta e o fechamento passam pela API autenticada. */
@Injectable({ providedIn: 'root' })
export class DirectSignaling {
  private readonly http = inject(PcHttp);
  private readonly deviceKeys = inject(DEVICE_KEYS);

  async offer(
    localSdp: string,
    request: DirectOfferRequest = { scopes: ['pc'], tvId: null },
  ): Promise<DirectAnswer> {
    const sdp = namesPeer(localSdp) ? await withPeerProof(localSdp, this.deviceKeys) : localSdp;
    // O pedido só do PC sai como sempre saiu (uma API anterior ao escopo o aceita); com a TV, leva os escopos e a TV.
    const payload: Record<string, unknown> =
      request.scopes.length === 1 && request.scopes[0] === 'pc'
        ? { sdp }
        : {
            sdp,
            scopes: [...request.scopes],
            ...(request.tvId !== null ? { tvId: request.tvId } : {}),
            ...(request.parentSessionId ? { parentSessionId: request.parentSessionId } : {}),
          };
    const namesPc = request.scopes.some((scope) => scope !== 'tv');
    const body = await firstValueFrom(this.http.offer<unknown>(payload, namesPc));
    const dto = body as Record<string, unknown> | null;
    if (
      !dto ||
      typeof dto['sessionId'] !== 'string' ||
      typeof dto['sdp'] !== 'string' ||
      typeof dto['token'] !== 'string'
    ) {
      throw new Error('resposta de oferta fora do formato');
    }
    const granted = Array.isArray(dto['scopes'])
      ? dto['scopes'].filter(
          (scope): scope is DirectScope =>
            scope === 'pc' || scope === 'tv' || scope === 'screen' || scope === 'files',
        )
      : ['pc' as const];
    return {
      sessionId: dto['sessionId'],
      sdp: dto['sdp'],
      token: dto['token'],
      scopes: granted,
      ...(typeof dto['agentId'] === 'string' ? { agentId: dto['agentId'] } : {}),
    };
  }

  async close(sessionId: string, keepalive = false): Promise<void> {
    await firstValueFrom(this.http.session(sessionId, 'close', null, keepalive));
  }
}

/** Espera a coleta de candidatos terminar (ou o prazo curto): a oferta sai inteira, sem depender de trickle. */
export function gatherDirectIce(connection: RTCPeerConnection): Promise<void> {
  if (connection.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, GATHER_TIMEOUT_MS);
    function done() {
      clearTimeout(timer);
      connection.removeEventListener('icegatheringstatechange', check);
      resolve();
    }
    function check() {
      if (connection.iceGatheringState === 'complete') done();
    }
    connection.addEventListener('icegatheringstatechange', check);
  });
}
