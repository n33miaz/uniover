import type { DestroyRef } from '@angular/core';
import { LEAVING_GRACE_MS, UPDATE_CACHE_CLEAR_TIMEOUT_MS } from './pwa-update-options';

/**
 * Quando a pessoa sai da página (endereço novo, recarga), o navegador aborta os pedaços de código ainda em voo e eles
 * falham com a mesma mensagem de um arquivo que sumiu, antes mesmo do `pagehide` (o `beforeunload` vem primeiro). Isso
 * não é casca velha: recuperar nesse momento mandaria a página de volta ao endereço de antes e atropelaria a navegação
 * da pessoa. Se a página volta do cache de voltar/avançar (`persisted`), ela está viva de novo.
 */
export class PageLeaving {
  /** A página já saiu de cena (`pagehide`): a pessoa está indo para outro endereço, então nenhuma recuperação a segura aqui. */
  gone = false;
  /**
   * Quando a saída começou (`beforeunload`, que pode ser desistida). Enquanto não vier `pagehide` nem `pageshow`, toda
   * falha de pedaço passa pela confirmação da casca velha; nos primeiros `LEAVING_GRACE_MS` ela ainda espera pelo `pagehide`.
   */
  private since: number | null = null;
  /**
   * A confirmação em andamento (uma só, compartilhada pelas falhas da mesma saída; a rota da última vale). Fica de pé
   * até o `pagehide`, o `pageshow` ou uma navegação concluída a derrubarem; quem a perdeu não age mais.
   */
  private grace: { target: string | undefined; timer: number | undefined } | undefined;

  constructor(
    private readonly win: Window,
    /** Os scripts de módulo da casca aberta. */
    private readonly bootScripts: readonly string[],
    destroyRef: DestroyRef,
    private readonly withTimeout: <T>(promise: Promise<T>, ms: number) => Promise<T | undefined>,
    /** A recuperação em si, para quando a casca está confirmadamente velha. */
    private readonly recover: (target: string | undefined) => void,
  ) {
    const starting = () => (this.since = Date.now());
    const left = () => {
      this.gone = true;
      this.cancelGrace();
    };
    const back = (event: Event) => {
      if (!(event as PageTransitionEvent).persisted) return;
      this.gone = false;
      this.since = null;
      this.cancelGrace();
    };
    win.addEventListener('beforeunload', starting);
    win.addEventListener('pagehide', left);
    win.addEventListener('pageshow', back);
    destroyRef.onDestroy(() => {
      win.removeEventListener('beforeunload', starting);
      win.removeEventListener('pagehide', left);
      win.removeEventListener('pageshow', back);
      this.cancelGrace();
    });
  }

  /** Há uma saída começada (`beforeunload`) e ainda não desfeita. */
  get started(): boolean {
    return this.since !== null;
  }

  cancelGrace(): void {
    if (this.grace?.timer !== undefined) this.win.clearTimeout(this.grace.timer);
    this.grace = undefined;
  }

  /**
   * Uma falha de pedaço com uma saída só começada (`beforeunload`): nos primeiros `LEAVING_GRACE_MS` espera o `pagehide`;
   * passado o prazo (ou se ele já passou), só recupera depois de confirmar com a rede que a casca está mesmo velha, para
   * uma saída lenta nunca ser atropelada. Várias falhas reaproveitam a mesma confirmação.
   */
  confirmBeforeRecovering(target: string | undefined): void {
    if (this.grace) {
      this.grace.target = target;
      return;
    }
    const grace = { target, timer: undefined as number | undefined };
    this.grace = grace;
    const run = () => {
      grace.timer = undefined;
      if (this.grace !== grace) return;
      const left = this.graceLeft();
      if (left > 0) {
        grace.timer = this.win.setTimeout(run, left);
        return;
      }
      void this.shellIsStale().then((stale) => {
        if (stale && this.grace === grace && !this.gone) {
          this.grace = undefined;
          this.recover(grace.target);
        } else if (this.grace === grace) {
          this.grace = undefined;
        }
      });
    };
    run();
  }

  /** Quanto falta dos primeiros `LEAVING_GRACE_MS` de uma saída começada (`beforeunload`), em que o `pagehide` ainda é esperado. */
  private graceLeft(): number {
    if (this.since === null) return 0;
    return Math.max(0, this.since + LEAVING_GRACE_MS - Date.now());
  }

  /**
   * Confirma, com a rede, que a casca aberta é velha: algum script de módulo do HTML original (o nome dele carrega o hash
   * de todo o resto) já não existe no servidor. Barato (um HEAD por script, com prazo curto); sem resposta (sem rede,
   * prazo, erro do servidor, método recusado) não há confirmação e a página não recarrega: nunca por palpite.
   */
  private async shellIsStale(): Promise<boolean> {
    const win = this.win;
    if (typeof win.fetch !== 'function' || this.bootScripts.length === 0) return false;
    const gone = async (src: string): Promise<boolean> => {
      try {
        const response = await win.fetch(src, { method: 'HEAD', cache: 'no-store' });
        if (response.status === 404 || response.status === 410) return true;
        // Servidor que devolve a página para qualquer endereço: um script que vira HTML também sumiu.
        return response.ok && (response.headers.get('content-type') ?? '').startsWith('text/html');
      } catch {
        return false;
      }
    };
    const verdict = await this.withTimeout(
      Promise.all(this.bootScripts.map(gone)).then((all) => all.some(Boolean)),
      UPDATE_CACHE_CLEAR_TIMEOUT_MS,
    );
    return verdict === true;
  }
}
