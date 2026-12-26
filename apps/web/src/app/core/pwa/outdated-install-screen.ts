import { DOCUMENT } from '@angular/common';
import { Component, DestroyRef, ElementRef, effect, inject, viewChild } from '@angular/core';
import { OutdatedInstall } from './outdated-install';
import { REINSTALL_PATH, reinstallLink } from './reinstall-link';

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
                <ng-container i18n="@@pwa.outdated.android"
                  >Toque no botão para abrir o navegador. Depois, desinstale o UniOver antigo e
                  instale o novo por lá.</ng-container
                >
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
              <a
                class="ui-btn primary block"
                [href]="android"
                [attr.target]="android === reinstall ? '_blank' : null"
                i18n="@@pwa.outdated.install"
                >Instalar a Versão Nova</a
              >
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
                <ng-container i18n="@@pwa.outdated.android-help"
                  >Para desinstalar, toque e segure o ícone antigo na tela inicial e escolha
                  Desinstalar. Se o navegador não abrir, abra nele {{ replacing }}.</ng-container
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
  protected readonly android = this.doc.defaultView
    ? reinstallLink(this.doc.defaultView)
    : REINSTALL_PATH;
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

  /** On top of everything. The back gesture may close a dialog without asking: it comes back here. */
  protected raise(): void {
    const dialog = this.dialog()?.nativeElement;
    if (dialog && !dialog.open) dialog.showModal();
  }
}
