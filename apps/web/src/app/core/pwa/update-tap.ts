import { signal } from '@angular/core';
import type { UpdateConfirmation } from './pwa-update-helpers';
import { UPDATE_WRITES_WAIT_MS } from './pwa-update-options';
import type { TimeLimit } from './stale-worker-cleanup';
import { OTHER_TABS_ANSWER_TIMEOUT_MS, askOtherTabs } from './tab-busy';
import { otherTabsMayBeOpen } from './open-tabs';
import type { UnsavedWork } from './unsaved-work';

const WRITES_POLL_MS = 100;

/** What happens between the tap on the notice and the swap: waits for writes and asks before losing work. */
export class UpdateTap {
  /** Decidindo o que fazer com o toque (esperando escritas, perguntando às outras abas). */
  deciding = false;
  /** O toque no aviso com trabalho não salvo (nesta aba ou noutra) abre a confirmação antes de recarregar. */
  readonly confirmingUpdate = signal<UpdateConfirmation | null>(null);
  /** O toque está decidindo (esperando escritas, perguntando às outras abas): o botão mostra "Atualizando…" sem o esqueleto. */
  readonly updateDeciding = signal(false);

  constructor(
    private readonly win: Window | null,
    private readonly unsaved: UnsavedWork,
    private readonly limit: TimeLimit,
    private readonly applying: () => boolean,
    private readonly clearError: () => void,
    private readonly proceed: () => void,
  ) {}

  /**
   * O toque no aviso. Antes de ativar o worker novo (que muda TODAS as abas e tira o precache antigo):
   * - texto digitado ou editor sujo nesta aba: pede confirmação (`mine`);
   * - escritas em voo: espera até `UPDATE_WRITES_WAIT_MS` terminarem, sem perguntar, e confere de novo se a espera trouxe texto
   *   não salvo de volta (um salvamento que falhou);
   * - outra aba com trabalho não salvo (pergunta por `BroadcastChannel`, ~500 ms; quem não responde conta como limpa): pede
   *   confirmação (`other-tab`);
   * - o treino aberto não pede nada: a sessão fica gravada no aparelho.
   * Sem nada disso, atualiza direto. Durante a decisão o botão fica em "Atualizando…" (`updateDeciding`), sem o esqueleto de
   * página inteira e sem piscar. Devolve a promessa da decisão (a troca em si não é esperada).
   */
  applyUpdate(): Promise<void> {
    if (this.applying() || this.deciding) return Promise.resolve();
    return this.decideTap();
  }

  private async decideTap(): Promise<void> {
    const win = this.win;
    this.deciding = true;
    this.updateDeciding.set(true);
    this.clearError();
    let ask: UpdateConfirmation | null = null;
    try {
      if (this.unsaved.needsConfirmation()) {
        ask = 'mine';
      } else {
        if (this.unsaved.isWriting()) {
          await this.waitForWrites(win);
          if (this.unsaved.needsConfirmation()) ask = 'mine';
        }
        // Uma aba só (pelo bloqueio compartilhado) dispensa a pergunta e os 500 ms dela.
        if (
          !ask &&
          win &&
          (await otherTabsMayBeOpen(win, this.limit)) &&
          (await askOtherTabs(win, OTHER_TABS_ANSWER_TIMEOUT_MS))
        ) {
          ask = 'other-tab';
        }
        // A página segue usável durante a decisão: confere de novo logo antes de trocar.
        if (!ask && this.unsaved.needsConfirmation()) ask = 'mine';
      }
    } finally {
      this.deciding = false;
    }
    if (ask) {
      this.updateDeciding.set(false);
      this.confirmingUpdate.set(ask);
      return;
    }
    this.proceed();
  }

  /** Espera as escritas em voo acabarem (confere a cada 100 ms), no máximo `UPDATE_WRITES_WAIT_MS`. */
  private async waitForWrites(win: Window | null): Promise<void> {
    if (!win) return;
    const until = Date.now() + UPDATE_WRITES_WAIT_MS;
    while (this.unsaved.isWriting() && Date.now() < until) {
      await new Promise<void>((resolve) => win.setTimeout(resolve, WRITES_POLL_MS));
    }
  }

  /**
   * A pessoa confirmou o diálogo. Aceitou perder o texto digitado, não um pedido que ainda está saindo: espera as escritas em
   * voo terminarem (no máximo `UPDATE_WRITES_WAIT_MS`) antes de trocar a casca. Devolve a promessa dessa espera.
   */
  async confirmUpdate(): Promise<void> {
    if (this.applying() || this.deciding) return;
    // O que estava sujo quando a pessoa aceitou: ela aceitou perder isso, não o que ficar sujo durante a espera.
    const acceptedDirty = new Set(this.unsaved.dirtySources());
    this.confirmingUpdate.set(null);
    this.deciding = true;
    this.updateDeciding.set(true);
    try {
      await this.waitForWrites(this.win);
    } finally {
      this.deciding = false;
    }
    // Se durante a espera algo novo ficou sujo (um editor que não estava sujo quando a pessoa aceitou), pergunta de novo.
    if (this.unsaved.dirtySources().some((source) => !acceptedDirty.has(source))) {
      this.updateDeciding.set(false);
      this.confirmingUpdate.set('mine');
      return;
    }
    this.proceed();
  }

  /** A pessoa preferiu continuar o que estava fazendo. */
  cancelUpdate(): void {
    this.confirmingUpdate.set(null);
  }
}
