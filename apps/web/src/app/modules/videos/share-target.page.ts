import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, type ParamMap, Router } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { canUseModule } from '../../core/auth/guest-home';
import { SessionState } from '../../core/session/session-state';
import { SHARE_WITHOUT_LINK, stashPendingPcText, stashPendingShare } from './pending-share-storage';

/**
 * Ponto de entrada do Web Share Target do PWA (`/videos/compartilhar`).
 *
 * Recebe os parâmetros de compartilhamento do Android Chrome (`url`, `text`, `title`).
 * Com um link, guarda a intenção nesta aba; a rota da caixa cuida do login e da permissão antes de gravar.
 * Um texto sem link não serve aos Vídeos: quem tem o módulo do PC escolhe se ele vai para lá.
 */
@Component({
  selector: 'app-share-target-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (text(); as shared) {
      <main class="share-choice" [attr.data-screen-ready]="'videos'">
        <h1 i18n="@@videos.share.choice-title">Enviar este texto para o PC?</h1>
        <textarea
          readonly
          rows="5"
          aria-label="Texto compartilhado"
          i18n-aria-label="@@videos.share.choice-text"
          [value]="shared"
        ></textarea>
        <p i18n="@@videos.share.choice-hint">
          O texto não tem link. Ele abre na área de transferência do PC, e só sai daqui quando você
          tocar em enviar.
        </p>
        @if (notKept()) {
          <p class="ui-notice bad" role="alert" i18n="@@videos.share.choice-not-kept">
            O navegador não deixou guardar o texto. Copie o texto e cole na área de transferência do
            PC.
          </p>
        }
        <button
          type="button"
          class="ui-btn primary block"
          [attr.data-action]="'pc'"
          (click)="sendToPc(shared)"
        >
          <span i18n="@@videos.share.choice-pc">Enviar para o PC</span>
        </button>
        <button type="button" class="ui-btn block" [attr.data-action]="'cancel'" (click)="cancel()">
          <span i18n="@@videos.share.choice-cancel">Cancelar</span>
        </button>
      </main>
    } @else {
      <div class="share-landing" role="status" [attr.data-screen-ready]="'videos'">
        <div class="spinner" aria-hidden="true"></div>
        <p i18n="@@videos.share.saving">Salvando link compartilhado…</p>
      </div>
    }
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100dvh;
      background-color: var(--a-bg);
      color: var(--a-ink);
    }
    .share-landing {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: var(--space-4);
      padding: var(--space-6);
      text-align: center;
    }
    .share-choice {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      box-sizing: border-box;
      width: 100%;
      max-width: 480px;
      padding: var(--space-6) var(--space-4);
    }
    h1 {
      font-size: var(--fs-title);
    }
    textarea {
      box-sizing: border-box;
      width: 100%;
      padding: var(--space-2) var(--space-3);
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      background: var(--a-surface);
      color: var(--a-ink);
      font: inherit;
      resize: vertical;
    }
    textarea:focus-visible {
      outline: 3px solid var(--a-accent);
      outline-offset: 2px;
    }
    .spinner {
      width: 32px;
      height: 32px;
      border: 3px solid var(--a-line);
      border-top-color: var(--a-accent);
      border-radius: var(--radius-pill);
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }
    p:not(.ui-notice) {
      font-size: var(--fs-body);
      color: var(--a-ink2);
      margin: 0;
    }
  `,
})
export class ShareTargetPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly session = inject(SessionState);
  /** O texto sem link à espera da escolha da pessoa: só na memória desta tela. */
  protected readonly text = signal<string | null>(null);
  protected readonly notKept = signal(false);
  /** O compartilhamento atual: a espera de um anterior não mexe mais na tela. */
  #attempt = 0;
  #asking = false;

  constructor() {
    // O app instalado pode receber outro compartilhamento com a pergunta aberta: só a query muda, e a tela acompanha.
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((query) => {
      // A emissão vazia que vem de tirar o texto do endereço não é um compartilhamento.
      if (this.#asking && query.keys.length === 0) return;
      void this.receive(query);
    });
  }

  private async receive(query: ParamMap): Promise<void> {
    const attempt = ++this.#attempt;
    this.#asking = false;
    this.text.set(null);
    this.notKept.set(false);
    const payload = {
      url: query.get('url'),
      text: query.get('text'),
      title: query.get('title'),
    };
    const id = stashPendingShare(payload);
    if (!id && payload.text?.trim()) {
      await this.auth.init();
      if (attempt !== this.#attempt) return;
      if (this.canUsePc()) {
        // O texto sai do endereço e do histórico antes da pergunta, que fica aberta até a pessoa escolher.
        this.#asking = true;
        await this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
        if (attempt === this.#attempt) this.text.set(payload.text);
        return;
      }
    }
    const hasContent = Object.values(payload).some((value) => value?.trim());
    const share = id ?? (hasContent ? SHARE_WITHOUT_LINK : null);
    await this.router.navigate(['/videos'], { queryParams: { share }, replaceUrl: true });
  }

  /** Só com a conta e a permissão conhecidas: na dúvida, o compartilhamento segue para os Vídeos. */
  private canUsePc(): boolean {
    if (this.auth.status() === 'anonymous' || !this.session.accountId()) return false;
    const role = this.session.role();
    const permissions = this.session.knownPermissions();
    if (role === 'owner') return true;
    return role !== null && permissions !== null && canUseModule(role, permissions, 'pc');
  }

  protected async sendToPc(text: string): Promise<void> {
    const accountId = this.session.accountId();
    if (!accountId || !stashPendingPcText(text, accountId)) {
      this.notKept.set(true);
      return;
    }
    await this.router.navigateByUrl('/pc/area-de-transferencia', { replaceUrl: true });
  }

  protected async cancel(): Promise<void> {
    await this.router.navigateByUrl('/', { replaceUrl: true });
  }
}
