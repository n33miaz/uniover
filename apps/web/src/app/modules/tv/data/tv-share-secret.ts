import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { isPublicScreen } from '../../../core/auth/public-screens';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';

/** O endereço da tela que aceita o link, sempre sem o segredo: é o que fica no histórico e no `next` do login. */
export const SHARE_JOIN_PATH = '/tv/convite';

/** As telas por onde a pessoa passa até aceitar: a do link, as de entrada e a pergunta do nome. */
function onTheWay(url: string): boolean {
  const path = url.split(/[?#]/)[0];
  return path === SHARE_JOIN_PATH || path === '/boas-vindas' || isPublicScreen(path);
}

/**
 * O segredo do link que compartilha uma TV, enquanto a pessoa entra na conta. Só existe na memória desta página, nunca em
 * armazenamento do navegador: toda entrada do app (senha, QR, pergunta do nome) navega sem recarregar. Enquanto ele espera,
 * nenhuma recarga automática acontece (`UnsavedWork`). Sai com a resposta definitiva ou quando a pessoa vai para outra tela;
 * recarregar a página também o perde, e aí a tela pede para abrir o link de novo.
 */
@Injectable({ providedIn: 'root' })
export class TvShareSecret {
  #secret: string | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(
      inject(UnsavedWork).register(() => this.#secret !== null, 'secret'),
    );
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event instanceof NavigationEnd && !onTheWay(event.urlAfterRedirects)) this.forget();
      });
  }

  keep(secret: string): void {
    this.#secret = secret;
  }

  read(): string | null {
    return this.#secret;
  }

  forget(): void {
    this.#secret = null;
  }
}
