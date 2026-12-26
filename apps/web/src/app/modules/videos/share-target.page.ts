import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, type ParamMap, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { canUseModule } from '../../core/auth/guest-home';
import { SessionState } from '../../core/session/session-state';
import {
  SHARE_WITHOUT_LINK,
  clearPendingShare,
  peekPendingShare,
  stashPendingPcText,
  stashPendingShare,
} from './pending-share-storage';
import type { RawSharePayload } from './video-inbox.model';

/** O que foi compartilhado, como um texto só: o link entra se o texto já não o traz, e o título só quando está sozinho. */
function textOf({ url, text, title }: RawSharePayload): string {
  const parts = [text, url && text?.includes(url) ? null : url];
  return parts.filter((part) => part?.trim()).join('\n') || (title?.trim() ?? '');
}

/**
 * Ponto de entrada do Web Share Target do PWA (`/videos/compartilhar`).
 *
 * Recebe os parâmetros de compartilhamento do Android Chrome (`url`, `text`, `title`).
 * Com um link, guarda a intenção nesta aba; quem ainda não entrou passa pelo login e volta aqui com o id dela (`?share=`),
 * e a rota da caixa confere o papel antes de gravar. Um texto sem link não serve aos Vídeos: o dono escolhe se ele vai
 * para o PC. O convidado não tem a caixa: tudo o que ele compartilha pode ir para o PC, se ele usa um, e nada dele fica guardado.
 */
@Component({
  selector: 'app-share-target-page',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (text(); as shared) {
      <main class="share-choice ui-rise" [attr.data-screen-ready]="'videos'">
        <h1 i18n="@@videos.share.choice-title">Enviar este texto para o PC?</h1>
        <textarea
          class="ui-input"
          readonly
          rows="5"
          aria-label="Texto compartilhado"
          i18n-aria-label="@@videos.share.choice-text"
          [value]="shared"
        ></textarea>
        @if (guest()) {
          <p i18n="@@videos.share.choice-hint-guest">
            Ele abre na área de transferência do PC, e só sai daqui quando você tocar em enviar.
          </p>
        } @else {
          <p i18n="@@videos.share.choice-hint">
            O texto não tem link. Ele abre na área de transferência do PC, e só sai daqui quando
            você tocar em enviar.
          </p>
        }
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
    } @else if (nowhere()) {
      <main class="share-choice ui-rise" [attr.data-screen-ready]="'videos'">
        <h1 i18n="@@videos.share.nowhere">Não há onde abrir isto aqui.</h1>
        <a class="ui-btn primary block" routerLink="/" replaceUrl i18n="@@videos.share.nowhere-home"
          >Ir para o Início</a
        >
      </main>
    } @else {
      <div class="share-landing" role="status" [attr.data-screen-ready]="'videos'">
        <span class="ui-spinner" aria-hidden="true"></span>
        <p i18n="@@videos.share.saving">Abrindo link compartilhado…</p>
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
      max-width: var(--col-read);
      padding: var(--space-6) var(--space-4);
    }
    h1 {
      font-size: var(--fs-title);
    }
    textarea {
      padding-block: var(--space-2);
      resize: vertical;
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
  /** O texto à espera da escolha da pessoa: só na memória desta tela. */
  protected readonly text = signal<string | null>(null);
  protected readonly notKept = signal(false);
  /** Quem compartilhou é um convidado; `nowhere`: e não usa um PC, então não há para onde mandar. */
  protected readonly guest = signal(false);
  protected readonly nowhere = signal(false);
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
    this.nowhere.set(false);
    const payload = {
      url: query.get('url'),
      text: query.get('text'),
      title: query.get('title'),
    };
    const waiting = query.get('share');
    // Nada é guardado antes de se saber quem compartilha: de um convidado não fica registro.
    await this.auth.init();
    if (attempt !== this.#attempt) return;
    const anonymous = this.auth.status() === 'anonymous';
    this.guest.set(!anonymous && this.session.role() === 'guest');
    if (this.guest()) return this.receiveFromGuest(attempt, payload, waiting);
    const id = waiting ?? stashPendingShare(payload);
    const text = payload.text;
    if (!id && text?.trim() && !anonymous && this.canUsePc())
      return this.show(attempt, () => this.text.set(text));
    const hasContent = Object.values(payload).some((value) => value?.trim());
    const share = id ?? (hasContent ? SHARE_WITHOUT_LINK : null);
    if (anonymous && share) {
      const back = this.auth.loginUrlTree(`/videos/compartilhar?share=${share}`);
      await this.router.navigateByUrl(back, { replaceUrl: true });
      return;
    }
    await this.router.navigate(['/videos'], { queryParams: { share }, replaceUrl: true });
  }

  /** O que esperou pelo login (`waiting`) sai do armazenamento aqui: ao convidado resta o PC, se ele usa um. */
  private async receiveFromGuest(
    attempt: number,
    payload: RawSharePayload,
    waiting: string | null,
  ): Promise<void> {
    const text = textOf((waiting && peekPendingShare(waiting)) || payload);
    if (waiting) clearPendingShare(waiting);
    const canUsePc = this.canUsePc();
    if (text && canUsePc) return this.show(attempt, () => this.text.set(text));
    if (!canUsePc && (text || waiting)) return this.show(attempt, () => this.nowhere.set(true));
    await this.router.navigateByUrl('/', { replaceUrl: true });
  }

  /** O conteúdo sai do endereço e do histórico antes de a tela responder, e ela fica aberta até a pessoa escolher. */
  private async show(attempt: number, reveal: () => void): Promise<void> {
    this.#asking = true;
    await this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
    if (attempt === this.#attempt) reveal();
  }

  /** Só com a conta e o papel conhecidos: na dúvida, o compartilhamento segue para os Vídeos. */
  private canUsePc(): boolean {
    const role = this.session.role();
    if (role === null || !this.session.accountId()) return false;
    return canUseModule(role, this.session.knownPermissions(), 'pc');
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
