import { Injectable, inject } from '@angular/core';
import { firstValueFrom, type Observable } from 'rxjs';
import type { components } from '../../../core/api/generated/schema';
import { PcHttp, type PcRequestOptions } from '../../../core/direct/pc-http';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { PcDirect, DirectNotSent, type DirectCommandType } from './pc-direct';
import { OPERATION_HEADER, newOperationId } from './pc-operation';
import { type PcPowerSchedule, parsePcPowerSchedule } from './pc-power-schedule';
import {
  PC_TEXT_MAX_ERASE,
  clampClickGap,
  clampKeyRepeat,
  clampVolumeLevel,
  clampZoomSteps,
  clickNeedsV2,
  keyNeedsV2,
  textEditHasLines,
  textEditNeedsV2,
  type PcClickButton,
  type PcClickOptions,
  type PcFocusTarget,
  type PcHoldableKey,
  type PcKey,
  type PcKeyOptions,
  playbackStatusOf,
  PC_POWER_CANCEL_CAPABILITY,
  type PcLidChange,
  type PcLidState,
  type PcMediaAction,
  type PcModifier,
  type PcNowPlaying,
  type PcPowerAction,
  type PcTextEdit,
  type PcVolumeChange,
} from './pc-types';

type NowPlayingResponse = components['schemas']['PcNowPlaying'];
type ClipboardResponse = components['schemas']['PcClipboardText'];
type ClipboardWriteRequest = components['schemas']['PcClipboardWriteRequest'];
type LidResponse = components['schemas']['PcLidState'];
type PowerRequest = components['schemas']['PcPowerRequest'];
type PowerScheduled = components['schemas']['PcPowerScheduled'];

/** How a release leaves: `keepalive` outlives the page; `pc` names the PC being left instead of the chosen one. */
export interface PcReleaseOptions {
  readonly keepalive?: boolean;
  readonly pc?: string;
}

function releaseOptions({ keepalive, pc }: PcReleaseOptions): PcReleaseOptions {
  return { ...(keepalive ? { keepalive } : {}), ...(pc !== undefined ? { pc } : {}) };
}

/**
 * Cliente da API do controle do PC. Todo pedido sai pelo `PcHttp`, que diz à API qual é o PC escolhido. Nenhum comando passa pela fila offline: controle é em tempo real, e um movimento ou uma
 * tecla executados depois seriam piores que nenhum. Toda chamada responde 204 quando o PC executou.
 *
 * Os comandos de entrada (movimento, clique, tecla, texto, mídia) saem pelo canal direto (`PcDirect`) quando ele está
 * aberto e a nuvem não tem nada em voo; senão, e sempre que o canal não puder levar o comando, saem pela API como sempre.
 * O que já saiu no canal e não foi respondido nunca é reenviado pela nuvem (o resultado é incerto, como o `504` dela).
 * Energia e favoritos só existem pela nuvem. Quem chama não sabe por onde o comando foi.
 */
@Injectable({ providedIn: 'root' })
export class PcApi {
  private readonly http = inject(PcHttp);
  private readonly direct = inject(PcDirect);
  private readonly availability = inject(PcAvailability);

  /**
   * Cada pedido de clique, tecla, texto e mídia pela nuvem leva um `seq` de um contador só (ver `PcDirect.nextCloudSeq`): é o
   * marcador que o canal direto declara ao agente na troca de caminho.
   *
   * `seq` (do movimento) numera os pedidos de movimento (crescente): vários saem ao mesmo tempo e o agente usa o número para reconhecer
   * o que chega fora de ordem (diagnóstico; o movimento é relativo e todos são aplicados). O sinal de vida não leva.
   */
  async pointer(dx: number, dy: number, scrollX = 0, scrollY = 0, seq?: number): Promise<void> {
    if (this.direct.canUse()) {
      try {
        // O canal leva o TOTAL acumulado: a resposta é imediata (não há o que esperar) e a mensagem perdida se cobre sozinha.
        this.direct.sendPointer(dx, dy, scrollX, scrollY);
        return;
      } catch (error) {
        if (!(error instanceof DirectNotSent)) throw error;
      }
    }
    const body: Record<string, number> = { dx, dy };
    if (scrollX !== 0) body['scrollX'] = scrollX;
    if (scrollY !== 0) body['scrollY'] = scrollY;
    if (seq !== undefined) body['seq'] = seq;
    // The scroll is a touch too: sent again by the browser, it must not roll twice. A move is high rate and goes without.
    const scrolls = scrollX !== 0 || scrollY !== 0;
    await this.cloud(scrolls ? this.commandPost('pointer', body) : this.http.post('pointer', body));
  }

  /**
   * `keepalive` deixa o navegador terminar o pedido mesmo com a página fechando (é o que solta o botão apertado em
   * `pagehide`). Só tem efeito com o `fetch`, que é o que o app usa; sem ele o pedido segue como qualquer outro.
   *
   * `modifiers` e `gapMs` são da `pc.click.v2` (só para `CLICK` e `DOUBLE`): o corpo só os leva quando valem alguma coisa, e quem
   * chama só os passa a um PC que declarou `pc.click.v2` (nem o canal direto nem a nuvem entendem a v2 num agente anterior).
   */
  async click(
    button: PcClickButton,
    action?: 'CLICK' | 'DOUBLE' | 'DOWN' | 'UP',
    options: PcReleaseOptions & PcClickOptions = {},
  ): Promise<void> {
    const body: Record<string, unknown> = action ? { button, action } : { button };
    if (options.modifiers?.length) body['modifiers'] = options.modifiers;
    const gapMs = clampClickGap(options.gapMs);
    if (gapMs > 0) body['gapMs'] = gapMs;
    const type = clickNeedsV2(options) ? 'pc.click.v2' : 'pc.click.v1';
    // O `keepalive` é da página que está morrendo: só a nuvem termina um pedido depois dela.
    if (this.mayUseDirect(options) && (await this.viaDirect(type, body))) return;
    await this.cloud(
      this.commandPost('click', { ...body, ...this.numbered() }, releaseOptions(options)),
    );
  }

  /**
   * O corpo só leva `repeat` e `action` quando mudam alguma coisa: um toque comum sai igual ao de sempre, e a API manda a v1
   * ao agente. `repeat` e `action` são da `pc.key.v2`; com um agente anterior a ela a API responde 409 `pc-key-unsupported`.
   */
  async key(
    key: PcKey,
    modifiers: readonly PcModifier[] = [],
    options: PcKeyOptions = {},
  ): Promise<void> {
    const body: Record<string, unknown> = { key };
    if (modifiers.length) body['modifiers'] = modifiers;
    const repeat = clampKeyRepeat(options.repeat);
    if (repeat > 1) body['repeat'] = repeat;
    if (options.action !== undefined && options.action !== 'PRESS') body['action'] = options.action;
    if (options.target !== undefined) body['target'] = options.target;
    // No canal o agente entende a v2 sempre; a v1 só quando o pedido cabe nela (como a API faz).
    if (
      this.direct.canUse() &&
      (await this.viaDirect(keyNeedsV2(key, options) ? 'pc.key.v2' : 'pc.key.v1', body))
    )
      return;
    await this.cloud(this.commandPost('key', { ...body, ...this.numbered() }));
  }

  /**
   * Solta um modificador que o app segurou (`DOWN`). Rota própria, com limite próprio: a soltura nunca espera na fila dos
   * apertos nem é recusada por eles. `keepalive` deixa o navegador terminar o pedido mesmo com a página fechando.
   */
  async keyRelease(key: PcHoldableKey, options: PcReleaseOptions = {}): Promise<void> {
    if (this.mayUseDirect(options) && (await this.viaDirect('pc.key.v2', { key, action: 'UP' })))
      return;
    await this.cloud(
      this.commandPost('key/release', { key, ...this.numbered() }, releaseOptions(options)),
    );
  }

  /** `target`: só digita com este programa na frente (quem chama só o manda a um PC que declarou `pc.target.v1`). */
  async text(text: string, target?: PcFocusTarget): Promise<void> {
    const body: Record<string, unknown> = target === undefined ? { text } : { text, target };
    if (this.direct.canUse() && (await this.viaDirect('pc.text.v1', body))) return;
    await this.cloud(this.commandPost('text', { ...body, ...this.numbered() }));
  }

  /**
   * Uma edição do campo (apagar, digitar e apertar uma tecla) num pedido só. O corpo só leva o que há: apagar e a tecla do fim
   * são da `pc.text.v2` (quem chama só a usa com um PC que declarou `pc.text.v2`); texto puro sai como sempre, pela v1.
   */
  async edit(edit: PcTextEdit): Promise<void> {
    const body: Record<string, unknown> = {};
    const erase = Math.max(0, Math.min(PC_TEXT_MAX_ERASE, Math.trunc(edit.erase ?? 0)));
    if (erase > 0) body['erase'] = erase;
    if (edit.text) body['text'] = edit.text;
    if (edit.key !== undefined) body['key'] = edit.key;
    const type = textEditHasLines(edit)
      ? 'pc.text.v3'
      : textEditNeedsV2({ ...edit, erase })
        ? 'pc.text.v2'
        : 'pc.text.v1';
    if (this.direct.canUse() && (await this.viaDirect(type, body))) return;
    await this.cloud(this.commandPost('text', { ...body, ...this.numbered() }));
  }

  async media(action: PcMediaAction, steps = 1): Promise<void> {
    const body = steps > 1 ? { action, steps } : { action };
    if (this.direct.canUse() && (await this.viaDirect('pc.media.v1', body))) return;
    await this.cloud(this.commandPost('media', { ...body, ...this.numbered() }));
  }

  /**
   * O zoom da pinça: `steps` cliques de roda com o Ctrl apertado (positivo aproxima), de -12 a 12 e nunca zero. Mensagem nova, sem v1:
   * quem chama só a usa com um PC que declarou `pc.pointer.zoom.v1`. Sem passos (zero) nada sai.
   */
  async zoom(steps: number): Promise<void> {
    const clamped = clampZoomSteps(steps);
    if (clamped === 0) return;
    const body = { steps: clamped };
    if (this.direct.canUse() && (await this.viaDirect('pc.pointer.zoom.v1', body))) return;
    await this.cloud(this.commandPost('zoom', { ...body, ...this.numbered() }));
  }

  /**
   * O volume absoluto: o nível (0 a 100) e/ou o mudo, sem alternar. Mensagem nova, sem v1: quem chama só a usa com um PC que declarou
   * `pc.volume.v1`. Um pedido sem nada a mudar não sai.
   */
  async volume(change: PcVolumeChange): Promise<void> {
    const body: Record<string, unknown> = {};
    if (change.level !== undefined) body['level'] = clampVolumeLevel(change.level);
    if (change.muted !== undefined) body['muted'] = change.muted;
    if (Object.keys(body).length === 0) return;
    if (this.direct.canUse() && (await this.viaDirect('pc.volume.v1', body))) return;
    await this.cloud(this.commandPost('volume', { ...body, ...this.numbered() }));
  }

  /**
   * Suspender e desligar só valem com `confirm: true`: a API recusa sem ele. Desligar e reiniciar devolvem o identificador da
   * contagem aceita (`null` numa API anterior, que não o devolve); o cancelamento com `countdownId` só atinge essa contagem.
   * Sem `pc.power.cancel.v1` a folha de desligar e reiniciar avisa do fechamento forçado; com ela não avisa, e o pedido diz isso
   * (`forcedCloseWarned: false`) para a API não o entregar a um agente que já não a declara.
   */
  async power(
    action: PcPowerAction,
    confirm = false,
    countdownId?: string,
  ): Promise<string | null> {
    const reply = await this.requestPower(action, {
      ...(confirm ? { confirm: true } : {}),
      ...(countdownId !== undefined ? { countdownId } : {}),
    });
    const id: unknown = reply?.countdownId;
    return typeof id === 'string' && id.length > 0 ? id : null;
  }

  /**
   * Agenda o desligamento (já confirmado na folha) para daqui a `delaySeconds`, só para um PC que declarou `pc.power.schedule.v1`.
   * Devolve o que o PC aceitou, com a hora marcada; `null` se a resposta não a trouxe.
   */
  async schedulePowerOff(delaySeconds: number): Promise<PcPowerSchedule | null> {
    return parsePcPowerSchedule(
      await this.requestPower('SHUTDOWN', { confirm: true, delaySeconds }),
    );
  }

  private async requestPower(
    action: PcPowerAction,
    fields: Partial<PowerRequest>,
  ): Promise<PowerScheduled | null> {
    const unwarned =
      (action === 'SHUTDOWN' || action === 'RESTART') &&
      this.availability.capabilities().includes(PC_POWER_CANCEL_CAPABILITY);
    const body: Partial<PowerRequest> = {
      action,
      ...(unwarned ? { forcedCloseWarned: false } : {}),
      ...fields,
    };
    // Always names the PC the screen shows: the default of the API may have moved since the last reading.
    const pc = this.availability.inUse() ?? undefined;
    return (await this.cloud(this.commandPost('power', body, { pc }))) as PowerScheduled | null;
  }

  /**
   * O que o PC faz ao fechar a tampa: sem `change` só lê; com ela troca os lados que vieram e devolve o que ficou valendo. Só
   * para um PC que declarou `pc.power.lid.v1`.
   */
  async lid(change?: PcLidChange): Promise<PcLidState> {
    const { ac, dc } = (await this.cloud(
      change === undefined
        ? this.http.get<LidResponse>('power/lid')
        : this.commandPost('power/lid', change),
    )) as LidResponse;
    return { ac, dc } as PcLidState;
  }

  async launch(appId: string): Promise<void> {
    await this.cloud(this.commandPost(`apps/${encodeURIComponent(appId)}/launch`, null));
  }

  /**
   * O que o Windows diz estar tocando. Só pela nuvem: o agente lê a sessão de mídia do sistema e responde antes do resultado. Só
   * leitura, e quem chama só pergunta a um PC que declarou `pc.media.state.v1`.
   */
  async nowPlaying(): Promise<PcNowPlaying> {
    const body = (await this.cloud(
      this.http.get<NowPlayingResponse>('now-playing'),
    )) as NowPlayingResponse;
    return {
      status: playbackStatusOf(body.status),
      title: body.title,
      artist: body.artist,
      app: body.app,
    };
  }

  /**
   * O texto da área de transferência do PC (vazio quando não há texto). Pode ser uma senha: quem chama o mostra e o esquece, sem
   * guardar. Só pela nuvem, e só para um PC que declarou `pc.clipboard.v1`.
   */
  async readClipboard(): Promise<string> {
    const body = (await this.cloud(this.commandPost('clipboard/read', null))) as ClipboardResponse;
    return body.text;
  }

  /** Troca o texto da área de transferência do PC (quem chama já conferiu com `clipboardTextFits`). */
  async writeClipboard(text: string): Promise<void> {
    const body: ClipboardWriteRequest = { text };
    await this.cloud(this.commandPost('clipboard/write', body));
  }

  /**
   * Manda o comando pelo canal direto, se ele pode levá-lo agora: `true` se o PC o executou (a resposta do agente), `false`
   * se nada saiu e a nuvem deve levar. Falha de verdade (recusa do agente, resposta que não veio) sobe como erro, no
   * mesmo formato da nuvem.
   */
  private async viaDirect(
    type: DirectCommandType,
    body: Record<string, unknown>,
  ): Promise<boolean> {
    // Um agente que não listou a mensagem no `ready` do canal não a entende: a nuvem leva (a API manda a v1 ou recusa na borda).
    if (!this.direct.canUse() || !this.direct.accepts(type)) return false;
    try {
      await this.direct.command(type, body);
      return true;
    } catch (error) {
      if (error instanceof DirectNotSent) return false;
      throw error;
    }
  }

  /** The channel belongs to the chosen PC and dies with the page: a release for another PC, or for later, goes by the API. */
  private mayUseDirect(options: PcReleaseOptions): boolean {
    return !options.keepalive && options.pc === undefined && this.direct.canUse();
  }

  /** O número do próximo pedido da nuvem e a época desta página: o agente só os compara juntos. */
  private numbered(): { seq: number; epoch: string } {
    return { seq: this.direct.nextCloudSeq(), epoch: this.direct.cloudEpoch };
  }

  /**
   * O pedido de comando pela nuvem (tudo menos o movimento do mouse) leva o código da operação em `X-Operation-Id`, um por toque:
   * a API o repassa ao agente, os dois registram o mesmo código (só tipo, caminho e durações, nunca o conteúdo) e o agente faz uma
   * vez só o pedido que o navegador repete sozinho (com o mesmo código) quando a conexão acaba sem resposta. O movimento é de alta
   * taxa e fica de fora.
   */
  private commandPost(
    path: string,
    body: unknown,
    options: Pick<PcRequestOptions, 'keepalive' | 'pc'> = {},
  ): Observable<unknown> {
    return this.http.post(path, body, {
      ...options,
      headers: { [OPERATION_HEADER]: newOperationId() },
    });
  }

  /** O pedido da nuvem, contado como em voo: o canal só assume quando nenhum está no ar (nada passa na frente de nada). */
  private cloud(request: Observable<unknown>): Promise<unknown> {
    return this.direct.trackCloud(firstValueFrom(request));
  }
}
