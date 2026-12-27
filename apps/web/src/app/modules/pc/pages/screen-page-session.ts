import { inject } from '@angular/core';
import { type DirectSignaling, gatherDirectIce } from '../../../core/direct/direct-channel';
import { DirectScreenSign } from '../../../core/direct/direct-screen-sign';
import type { TelemetryTransport } from '../../../core/telemetry/client-telemetry';
import {
  IMAGE_SILENCE_MS,
  MAX_WIDTH,
  MIN_WIDTH,
  START_TIMEOUT_MS,
  type ScreenConnectionState,
  type ScreenFrameView,
  type ScreenLink,
} from '../data/screen-connection-state';
import { type ScreenFailureCause, offerFailureCause } from '../data/screen-failure';
import {
  ScreenFrameLoop,
  ScreenViewerFrameAssembler,
  parseViewerMessage,
  type ScreenMonitor,
  type ScreenViewerFrame,
} from '../data/screen-viewer';
import { arrangementChanged, chooseMonitor, expectedFrameSize } from './screen-page-helpers';

/** What the session reads from the page and what it hands back; each is read at the time of use. */
export interface ScreenSessionSources {
  readonly state: ScreenConnectionState;
  readonly signaling: Pick<DirectSignaling, 'offer' | 'close'>;
  /** The selected monitor, from the last list the PC sent. */
  readonly current: () => ScreenMonitor | null;
  /** The page is on show: hidden, the frames wait. */
  readonly visible: () => boolean;
  /** The screen is the area on show: otherwise the frames come at the slow pace. */
  readonly active: () => boolean;
  /** The PC sends only the blocks that changed when the request names the image on show. */
  readonly blocks: () => boolean;
  /** The image on show no longer matches the PC: a pending touch and the zoom go away. */
  readonly resetView: () => void;
  readonly paint: (
    link: ScreenLink,
    frame: ScreenViewerFrame,
    view: ScreenFrameView,
  ) => Promise<void>;
  /** The session dropped: the page decides between a notice, a pause and a failure. */
  readonly lost: (link: ScreenLink, cause: ScreenFailureCause) => void;
  /** The session failed; `null` when it did not come to exist. */
  readonly fail: (
    link: ScreenLink | null,
    cause: ScreenFailureCause,
    transport?: TelemetryTransport,
  ) => void;
  /** The PC took the offer: the time of the session is running. */
  readonly accepted: (link: ScreenLink) => void;
  /** The owner stopped the view on the PC. */
  readonly stopped: () => void;
}

/**
 * One screen session with the PC: opens it (offer, answer and authorization), follows what the PC sends and closes it.
 * When to open, and what a drop means for the page, stay with the page.
 */
export class ScreenPageSession {
  /** Built in a field of the page, so the injection context is there. */
  private readonly sign = inject(DirectScreenSign);

  constructor(private readonly sources: ScreenSessionSources) {}

  async open(
    factory: () => RTCPeerConnection,
    parentSessionId: string,
    preferredMonitorId: number | null,
    /** Opens behind what is on show, which only changes when the PC answers in the new session. */
    behind = false,
  ): Promise<void> {
    const { state, signaling } = this.sources;
    if (!behind) {
      state.phase.set('connecting');
      state.viewState.set('ok');
      state.failure.set(null);
    }
    let step: ScreenFailureCause = 'setup';
    let offering = false;
    let link: ScreenLink | null = null;
    let connection: RTCPeerConnection | null = null;
    try {
      connection = factory();
      const channel = connection.createDataChannel('screen', { ordered: true });
      channel.binaryType = 'arraybuffer';
      // Of the agent that takes this offer: another one, later, does not serve this session.
      const blocks = this.sources.blocks();
      const active: ScreenLink = {
        connection,
        channel,
        assembler: new ScreenViewerFrameAssembler(),
        loop: new ScreenFrameLoop({
          send: (text) => {
            try {
              channel.send(text);
            } catch (error) {
              this.sources.lost(active, 'request-send');
              throw error;
            }
          },
          view: (reset) => {
            const monitor = this.sources.current();
            if (!monitor) return null;
            const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, monitor.width));
            const base = blocks && !reset ? active.shown : undefined;
            active.requested = { view: { monitor, layout: state.layout() }, width, base };
            return { monitor: monitor.id, width, base };
          },
          onTimeout: () => this.sources.lost(active, 'frame-timeout'),
          rttMs: () => this.sign.rttMs,
        }),
        parentSessionId,
        sessionId: null,
        painting: false,
        preferredMonitorId,
      };
      const mine = () => !active.ended && (state.link === active || state.standby === active);
      link = active;
      if (behind) state.standby = active;
      else {
        state.link = active;
        state.monitorId.set(preferredMonitorId);
      }
      this.listen(active);
      step = 'local-offer';
      await connection.setLocalDescription(await connection.createOffer());
      await gatherDirectIce(connection);
      if (!mine()) return;
      const sdp = connection.localDescription?.sdp;
      if (!sdp) throw new Error('oferta ausente');
      // Da falha do pedido só o tipo estável é lido: nada do corpo, da oferta ou do token vai para a tela ou o registro.
      offering = true;
      const answer = await signaling.offer(sdp, {
        scopes: ['screen'],
        tvId: null,
        parentSessionId,
      });
      offering = false;
      if (!mine()) {
        void signaling.close(answer.sessionId, true).catch(() => undefined);
        return;
      }
      active.sessionId = answer.sessionId;
      step = 'scope-missing';
      if (!answer.scopes.includes('screen')) throw new Error('escopo de tela ausente');
      // O PC conta os 90 s da sessão a partir da oferta aceita, não do primeiro `s.mon`: a margem vale desde já.
      this.sources.accepted(active);
      channel.addEventListener(
        'open',
        () => {
          if (!mine()) return;
          try {
            channel.send(JSON.stringify({ k: 'auth', token: answer.token }));
          } catch {
            this.sources.fail(active, 'auth-send');
          }
        },
        { once: true },
      );
      step = 'remote-answer';
      await connection.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    } catch (error) {
      // Its channel was replaced, and another session is opening on the present one.
      if (link?.ended) return;
      if (!link) connection?.close();
      if (offering) this.sources.fail(link, offerFailureCause(error), 'cloud');
      else this.sources.fail(link, step);
    }
  }

  /** The direct channel under it dropped, the PC keeps the session for the next one, and its image still arrives. */
  outlivesChannel(link: ScreenLink): boolean {
    const heardAt = link.heardAt ?? 0;
    return (
      !link.ended &&
      this.sign.outlives(link.parentSessionId) &&
      heardAt > this.sign.changedAt &&
      Date.now() - heardAt <= IMAGE_SILENCE_MS
    );
  }

  /** Whether the channel `next` is of the PC this session shows; `null` when one of the two is not known. */
  samePc(link: ScreenLink, next: string): boolean | null {
    return this.sign.samePc(link.parentSessionId, next);
  }

  /** The view closed on purpose: a direct channel that drops later has no image to keep. */
  forgetImage(): void {
    this.sign.forget(this);
  }

  /** Closes the open session here and on the server; what stays on screen is up to the page. */
  close(link: ScreenLink): void {
    this.sources.state.link = null;
    this.dropStandby();
    this.closeRetired();
    this.dispose(link);
  }

  /** Gives up on the session opening behind the one on show. */
  dropStandby(): void {
    const { state } = this.sources;
    const standby = state.standby;
    state.standby = null;
    if (standby) this.dispose(standby);
  }

  /** The new session painted: the one it replaced can go. */
  closeRetired(): void {
    const { state } = this.sources;
    const retired = state.retiring;
    state.retiring = null;
    if (retired) this.dispose(retired);
  }

  /** The PC answered in the session opened behind: it takes over, and the image on show stays until it paints. */
  private promote(link: ScreenLink): void {
    const { state } = this.sources;
    const old = state.link;
    state.standby = null;
    state.link = link;
    if (old) {
      old.loop.stop();
      clearTimeout(old.watchdog);
      clearTimeout(old.renew);
      state.retiring = old;
    }
    if (state.monitorId() === null) state.monitorId.set(link.preferredMonitorId);
    state.phase.set('connecting');
    state.viewState.set('ok');
    state.failure.set(null);
  }

  private dispose(link: ScreenLink): void {
    clearTimeout(link.watchdog);
    clearTimeout(link.renew);
    clearTimeout(link.limit);
    link.loop.stop();
    link.channel.close();
    link.connection.close();
    if (link.sessionId !== null) {
      void this.sources.signaling.close(link.sessionId, true).catch(() => undefined);
    }
  }

  private listen(link: ScreenLink): void {
    const { state, lost } = this.sources;
    link.channel.addEventListener('close', () => lost(link, 'channel-closed'));
    link.channel.addEventListener('error', () => lost(link, 'channel-error'));
    link.connection.addEventListener('connectionstatechange', () => {
      // `disconnected` é passageiro (o próprio WebRTC se recupera): só `failed` encerra.
      if (link.connection.connectionState === 'failed') lost(link, 'connection-failed');
    });
    link.channel.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
      if (state.standby === link) this.promote(link);
      if (state.link !== link) return;
      // Every piece counts, not only a whole frame: a large one takes seconds on a slow path.
      link.heardAt = Date.now();
      this.sign.heard(link.parentSessionId, this);
      try {
        this.receive(link, data);
      } catch {
        lost(link, 'invalid-message');
      }
    });
    link.watchdog = setTimeout(() => lost(link, 'start-timeout'), START_TIMEOUT_MS);
  }

  private receive(link: ScreenLink, data: unknown): void {
    const { state } = this.sources;
    if (typeof data !== 'string') {
      const requested = link.requested;
      if (!(data instanceof ArrayBuffer) || link.painting || !requested) {
        throw new Error('quadro inválido');
      }
      // Dentro do pedido em andamento, o PC pode anunciar outro arranjo antes de capturar.
      const monitor = state.monitors().find((item) => item.id === requested.view.monitor.id);
      if (!monitor) throw new Error('monitor do quadro indisponível');
      const frame = link.assembler.push(
        data,
        expectedFrameSize(requested.width, monitor),
        requested.base,
      );
      if (frame) {
        link.painting = true;
        // O toque aguarda o quadro de um pedido feito com o novo arranjo.
        void this.sources
          .paint(link, frame, requested.view)
          .catch(() => this.sources.fail(link, 'frame-paint'));
      }
      return;
    }
    const message = parseViewerMessage(data);
    switch (message.k) {
      case 's.mon': {
        // O PC manda a lista de monitores assim que a sessão autoriza, sem esperar pedido: é o sinal de que está pronto.
        const before = this.sources.current();
        const beforeLayout = state.layout();
        const chosen = chooseMonitor(message.monitors, state.monitorId());
        state.monitors.set(message.monitors);
        state.monitorId.set(chosen.id);
        state.layout.set(message.layout);
        if (state.phase() !== 'live') {
          clearTimeout(link.watchdog);
          state.phase.set('live');
          // Hidden, the frames wait for the page to come back.
          if (this.sources.visible()) link.loop.start();
        } else {
          // Se o monitor do pedido em andamento (não o selecionado) sumiu, o PC o descartou sem responder: ele é dado
          // como perdido.
          const requestedMonitorId = link.requested?.view.monitor.id;
          const gone =
            requestedMonitorId !== undefined &&
            !message.monitors.some((item) => item.id === requestedMonitorId);
          // Outra impressão é outro arranjo, mesmo com o monitor de mesmo número e tamanho (dois iguais, o primeiro desligado).
          if (arrangementChanged({ gone, beforeLayout, layout: message.layout, before, chosen })) {
            // Um toque que esperava o segundo e o zoom eram do quadro antigo: um clique atrasado cairia no lugar errado.
            this.sources.resetView();
            // O pedido em andamento termina antes; o próximo já leva o monitor e o tamanho novos.
            link.loop.restart(gone);
          }
        }
        break;
      }
      case 's.same':
        if (state.viewState() === 'locked') state.viewState.set('ok');
        link.loop.answered(!this.sources.active());
        break;
      case 's.cur':
        state.cursor.set(message.cursor);
        break;
      case 's.state':
        // O estado chega sem ser pedido (a cada mudança) e não responde a nenhum `s.get`: não mexe no laço. Bloqueada,
        // o PC fecha a sessão logo depois e `lost` mostra o aviso como fase própria, não como falha.
        state.viewState.set(message.state);
        // O dono parou no PC: nada de renovar. Pode chegar antes do `s.mon` (a renovação de uma visualização já parada).
        if (message.state === 'stopped') this.sources.stopped();
        break;
    }
  }
}
