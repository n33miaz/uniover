import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../../core/api/generated/schema';
import { problemOf } from '../../../core/auth/api-problem';
import { APP_CONFIG } from '../../../core/config/app-config';
import { agentErrorOf } from './pc-failure';

/** A PC named to the person: the one to wake, or the connected one that sends the packet. */
export interface WakePc {
  readonly id: string;
  readonly name: string;
}

/** `ok` means the packet left: only the PC connecting proves that it woke up. */
export interface WakeOutcome {
  readonly ok: boolean;
  readonly message: string;
}

/** Agent code for its own hourly limit of packets, lower than the one of the API. */
const WAKE_RATE_LIMITED_CODE = 'wake_rate_limited';

/** Wakes a PC that is off through another connected PC of the same account (administrator only, ADR 0027). */
@Injectable({ providedIn: 'root' })
export class PcWakeApi {
  private readonly http = inject(HttpClient);

  async wake(target: WakePc, helper: WakePc): Promise<WakeOutcome> {
    const body: components['schemas']['AgentWakeRequest'] = { helperId: helper.id };
    const url = `${APP_CONFIG.apiBase}/v1/devices/agents/${encodeURIComponent(target.id)}/wake`;
    try {
      await firstValueFrom(this.http.post(url, body));
      return {
        ok: true,
        message: $localize`:@@pc.wake.sent:Pedido enviado. Se ${target.name}:pc: ligar, aparece aqui em alguns minutos. Pode ser preciso entrar no Windows.`,
      };
    } catch (error) {
      return { ok: false, message: wakeRefusal(error, target.name, helper.name) };
    }
  }
}

function wakeRefusal(error: unknown, pc: string, helper: string): string {
  const problem = problemOf(error);
  if (problem?.isNetwork) return $localize`:@@pc.error.network:Sem conexão com o servidor.`;
  if (problem?.status === 401) {
    return $localize`:@@pc.error.session:Sua sessão expirou. Entre de novo.`;
  }
  if (problem?.status === 403) {
    return $localize`:@@pc.wake.forbidden:Só o administrador pode ligar um PC por aqui.`;
  }
  if (problem?.status === 404) {
    return $localize`:@@pc.wake.not-found:Um dos dois PCs não está mais na sua conta.`;
  }
  if (problem?.status === 429 || agentErrorOf(error) === WAKE_RATE_LIMITED_CODE) {
    return $localize`:@@pc.wake.rate-limited:Muitos pedidos na última hora. Espere um pouco e tente de novo.`;
  }
  switch (problem?.kind) {
    case 'already-online':
      return $localize`:@@pc.wake.already-online:${pc}:pc: já está ligado. Espere o controle conectar.`;
    case 'wake-address-missing':
      return $localize`:@@pc.wake.address-missing:${pc}:pc: ainda não informou como ser ligado pela rede. Desta vez, ligue no botão do PC.`;
    case 'wake-other-account':
      return $localize`:@@pc.wake.other-account:Os dois PCs precisam ser da mesma conta.`;
    case 'agent-offline':
      return $localize`:@@pc.wake.helper-offline:${helper}:helper: não está mais conectado. Nada foi enviado.`;
    case 'agent-timeout':
      return $localize`:@@pc.wake.helper-timeout:${helper}:helper: não respondeu a tempo. Espere um pouco antes de tentar de novo.`;
    case 'agent-outdated':
      return $localize`:@@pc.wake.helper-outdated:${helper}:helper: não pode ligar outro PC: atualize o programa nele.`;
    default:
      return $localize`:@@pc.wake.failed:${helper}:helper: não conseguiu enviar o pedido. Tente de novo.`;
  }
}
