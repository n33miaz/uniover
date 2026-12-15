import { PathLocationStrategy } from '@angular/common';
import { Injectable } from '@angular/core';
import { SCOPED_MODULE_SLUGS } from '../modules/module-slugs';

const MODULE_ROOT = new RegExp(`^/(?:${SCOPED_MODULE_SLUGS.join('|')})(?=$|[?#])`);

/**
 * Põe a barra final na raiz de um módulo com app próprio: `/tv` vira `/tv/` (com a consulta e o fragmento intactos).
 *
 * Os manifests dos módulos têm `scope` `/` (ADR 0038), mas um app instalado antes disso guarda o escopo antigo (`/tv/`,
 * `/treino/`, `/pc/`) até o navegador o atualizar (Android) ou o ícone ser adicionado de novo (iOS), e o navegador só
 * considera dentro do app o endereço que começa com o escopo. O roteador do Angular escreve as raízes sem a barra (`/tv`),
 * e aí esse app trataria a tela como fora dele: mostraria a barra de endereço e a notificação do navegador em cima do app
 * instalado. Com a barra, a raiz do módulo também tem um endereço só, o mesmo do `start_url`. Subpáginas (`/tv/livre`) não
 * mudam.
 */
export function withScopeSlash(url: string): string {
  return url.replace(MODULE_ROOT, (root) => `${root}/`);
}

/**
 * O mesmo `PathLocationStrategy` do Angular, só com a barra final nas raízes dos módulos ao escrever no histórico e nos
 * `href`. A leitura não muda: o `Location` tira a barra final, então o roteador continua vendo `/tv`.
 */
@Injectable()
export class ScopePathLocationStrategy extends PathLocationStrategy {
  override prepareExternalUrl(internal: string): string {
    return withScopeSlash(super.prepareExternalUrl(internal));
  }
}
