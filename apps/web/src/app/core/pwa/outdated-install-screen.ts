import { DOCUMENT } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { isGoogleChrome } from './app-revision';
import { OutdatedInstall } from './outdated-install';
import { REINSTALL_PATH } from './reinstall-link';

export { OutdatedInstall } from './outdated-install';

/**
 * The one screen of an old installation. It is a modal dialog of the size of the window: the browser keeps everything under
 * it out of reach of touch, keyboard and screen readers, and it goes back on top of any dialog that opens later.
 */
@Component({
  selector: 'app-outdated-install-screen',
  template: `
    @if (outdated.shown(); as lock) {
      <dialog
        #dialog
        [attr.data-live-work]="'off'"
        aria-labelledby="outdated-title"
        aria-describedby="outdated-text"
        (cancel)="$event.preventDefault()"
        (close)="raise()"
      >
        <div class="content">
          <img src="/icons/icon-192.png" alt="" width="88" height="88" />
          <h1 id="outdated-title" i18n="@@pwa.outdated.title">O UniOver tem nome e ícone novos</h1>
          <p id="outdated-text">
            @switch (lock.kind) {
              @case ('android') {
                @if (chrome) {
                  <ng-container i18n="@@pwa.outdated.android-chrome"
                    >Quando o Chrome mostrar a mensagem que começa com "Revisar", toque em OK. Nunca
                    toque em Desinstalar app.</ng-container
                  >
                } @else {
                  <ng-container i18n="@@pwa.outdated.android-other"
                    >Quando o celular mostrar a mensagem de atualização do app, toque em OK ou
                    Atualizar. Nunca toque em Desinstalar.</ng-container
                  >
                }
              }
              @case ('ios') {
                <ng-container i18n="@@pwa.outdated.ios"
                  >Toque no botão para abrir o Safari. Depois, remova o UniOver antigo e adicione o
                  novo por lá.</ng-container
                >
              }
              @case ('computer') {
                <ng-container i18n="@@pwa.outdated.computer"
                  >Clique no botão para abrir o navegador. Depois, desinstale o UniOver antigo e
                  instale o novo por lá.</ng-container
                >
              }
              @case ('app') {
                <ng-container i18n="@@pwa.outdated.app"
                  >Atualize o app para continuar. Sua conta e as TVs pareadas ficam como
                  estão.</ng-container
                >
              }
            }
          </p>

          @switch (lock.kind) {
            @case ('android') {
              @if (tried()) {
                <div class="next" role="status">
                  <p i18n="@@pwa.outdated.android-still">
                    O app ainda é o antigo. Se você já tocou em OK, a troca é feita sozinha e pode
                    levar um dia, com o celular carregando no Wi-Fi. Se a mensagem não apareceu,
                    abra este endereço no navegador:
                  </p>
                  <code>{{ replacing }}</code>
                </div>
                <button
                  type="button"
                  class="ui-btn primary block"
                  (click)="copy()"
                  i18n="@@pwa.outdated.copy"
                >
                  Copiar Endereço
                </button>
                <p class="help" role="status">{{ copied() }}</p>
                <button
                  type="button"
                  class="ui-btn block"
                  (click)="outdated.later()"
                  i18n="@@pwa.outdated.later"
                >
                  Continuar por Agora
                </button>
              } @else {
                <button
                  type="button"
                  class="ui-btn primary block"
                  (click)="look()"
                  i18n="@@pwa.outdated.look"
                >
                  Verificar Agora
                </button>
              }
            }
            @case ('ios') {
              <a class="ui-btn primary block" [href]="safari" i18n="@@pwa.outdated.install"
                >Instalar a Versão Nova</a
              >
            }
            @case ('computer') {
              <a
                class="ui-btn primary block"
                [href]="reinstall"
                target="_blank"
                [attr.rel]="'noopener'"
                i18n="@@pwa.outdated.install"
                >Instalar a Versão Nova</a
              >
            }
            @case ('app') {
              @if (lock.url; as url) {
                <a
                  class="ui-btn primary block"
                  [href]="url"
                  target="_blank"
                  i18n="@@pwa.outdated.update"
                  >Baixar e Atualizar</a
                >
              }
            }
          }

          <p class="help">
            @switch (lock.kind) {
              @case ('android') {
                <ng-container i18n="@@pwa.outdated.android-accept-help"
                  >A mensagem aparece ao abrir o app pelo ícone, no máximo uma vez por dia. Sua
                  conta e seus ajustes continuam.</ng-container
                >
              }
              @case ('ios') {
                <ng-container i18n="@@pwa.outdated.ios-help"
                  >Para remover, toque e segure o ícone antigo e escolha Remover App. Se o botão não
                  abrir o Safari, abra nele {{ address }}.</ng-container
                >
              }
              @case ('computer') {
                <ng-container i18n="@@pwa.outdated.computer-help"
                  >Para desinstalar, abra o menu de três pontos desta janela e escolha Desinstalar.
                  No Safari do Mac, tire o ícone do Dock.</ng-container
                >
              }
              @case ('app') {
                @if (lock.url) {
                  <ng-container i18n="@@pwa.outdated.app-help"
                    >Quando o download terminar, abra o arquivo e toque em Atualizar.</ng-container
                  >
                } @else {
                  <ng-container i18n="@@pwa.outdated.app-address"
                    >Para baixar, abra {{ address }} no navegador do celular.</ng-container
                  >
                }
              }
            }
          </p>
        </div>
      </dialog>
    }
  `,
  styles: `
    dialog {
      position: fixed;
      inset: 0;
      width: 100%;
      max-width: none;
      height: 100%;
      max-height: none;
      margin: 0;
      border: 0;
      overflow-y: auto;
      padding: calc(var(--space-6) + env(safe-area-inset-top, 0px)) var(--gutter)
        calc(var(--space-6) + env(safe-area-inset-bottom, 0px));
      background: var(--a-bg);
      color: var(--a-ink);
    }
    dialog[open] {
      display: grid;
    }
    .content {
      width: 100%;
      max-width: 24rem;
      margin: auto;
      text-align: center;
    }
    img {
      border-radius: 22%;
    }
    h1 {
      margin: var(--space-5) 0 var(--space-3);
      font-size: var(--fs-display);
      line-height: 1.2;
      text-wrap: balance;
    }
    p {
      margin: 0 0 var(--space-6);
      line-height: 1.5;
    }
    .next p {
      margin-bottom: var(--space-3);
    }
    code {
      display: block;
      margin-bottom: var(--space-5);
      overflow-wrap: anywhere;
      user-select: all;
    }
    .help:empty {
      margin-top: var(--space-3);
    }
    .help + button {
      margin-top: var(--space-3);
    }
    .help {
      margin: var(--space-5) 0 0;
      font-size: var(--fs-small);
      overflow-wrap: anywhere;
      color: var(--a-ink2);
    }
  `,
})
export class OutdatedInstallScreen {
  protected readonly outdated = inject(OutdatedInstall);
  private readonly doc = inject(DOCUMENT);
  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly address = `${this.doc.location.host}/instalar`;
  protected readonly reinstall = REINSTALL_PATH;
  protected readonly replacing = this.doc.location.host + REINSTALL_PATH;
  /** The words of the message are only known for Chrome. */
  protected readonly chrome = !!this.doc.defaultView && isGoogleChrome(this.doc.defaultView);
  /** An attempt on Android that did not finish: the other ways show. */
  protected readonly tried = signal(false);
  protected readonly copied = signal('');
  /** Inside an app of the home screen an ordinary link stays in it; only Safari installs another one. */
  protected readonly safari = `x-safari-${this.doc.location.protocol}//${this.address}`;

  constructor() {
    effect(() => {
      if (this.dialog()) this.raise();
    });
    const win = this.doc.defaultView;
    if (!win) return;
    const opened = new win.MutationObserver((changes) => {
      const own = this.dialog()?.nativeElement;
      const other = changes.some(
        ({ target }) => target !== own && target instanceof win.HTMLDialogElement && target.open,
      );
      if (own && other) {
        own.close();
        this.raise();
      }
    });
    opened.observe(this.doc.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    inject(DestroyRef).onDestroy(() => opened.disconnect());
  }

  /** The next ways show at once: the answer of the site may take long, or never come. */
  protected look(): void {
    this.tried.set(true);
    void this.outdated.again();
  }

  protected async copy(): Promise<void> {
    try {
      const { clipboard } = this.doc.defaultView!.navigator;
      await clipboard.writeText(this.doc.location.origin + REINSTALL_PATH);
      this.copied.set($localize`:@@pwa.outdated.copied:Endereço copiado. Cole no navegador.`);
    } catch {
      this.copied.set(
        $localize`:@@pwa.outdated.copy-failed:Não deu para copiar. Toque e segure o endereço para copiar.`,
      );
    }
  }

  /** On top of everything. The back gesture may close a dialog without asking: it comes back here. */
  protected raise(): void {
    const dialog = this.dialog()?.nativeElement;
    if (dialog && !dialog.open) dialog.showModal();
  }
}
