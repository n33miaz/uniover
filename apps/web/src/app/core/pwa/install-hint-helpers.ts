import { DOCUMENT } from '@angular/common';
import { InjectionToken, inject } from '@angular/core';
import { SCOPED_MODULE_SLUGS } from '../modules/module-slugs';
import { InstallEnvInput, readInstallEnv } from './install-env';
import { InstallScope } from './install-hint-memory';
import { moduleScopeOf } from './module-head.service';

/** Identifica o atalho que iniciou a janela; o escopo da URL pode mudar dentro do PWA da raiz. */
export const APP_LAUNCH_PARAM = 'uniover_app';

/** Chave da janela que abriu pelo atalho da tela de início (só existe nesta sessão). */
export const APP_WINDOW_KEY = 'uniover.app-window';

/** Gera o código de uso único que liga um pedido de instalação à recarga que o solicitou. */
export function newIntentToken(): string {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  }
}

/** Quanto esperar o pedido do navegador depois de uma carga pedida para instalar, antes de abrir a folha assim mesmo (ms). */
export const INSTALL_OFFER_WAIT_MS = 2500;

/** Troca de página inteira; os testes trocam por um espião (o jsdom não navega). */
export const INSTALL_NAVIGATE = new InjectionToken<(url: string) => void>('INSTALL_NAVIGATE', {
  providedIn: 'root',
  factory: () => {
    const win = inject(DOCUMENT).defaultView;
    return (url) => win?.location.assign(url);
  },
});

/** O ambiente do aparelho; os testes trocam este valor por um agente de usuário conhecido. */
export const INSTALL_ENV = new InjectionToken<InstallEnvInput>('INSTALL_ENV', {
  providedIn: 'root',
  factory: () => readInstallEnv(inject(DOCUMENT).defaultView),
});

/** De qual app é um caminho: o escopo do primeiro segmento, ou a raiz quando não é um módulo com manifest. */
export function scopeOfPath(path: string): InstallScope {
  return moduleScopeOf(path) ?? 'root';
}

/** O endereço de partida de cada app, sem a barra final: a janela que abre nele sem marcador é, com segurança, deste app. */
export function isStartPath(scope: InstallScope, pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return path === (scope === 'root' ? '/' : `/${scope}`);
}

/**
 * Depois de "Agora não" (ou de a folha automática abrir, ver `openAuto`) ela não volta sozinha por este tempo (30 dias), e só
 * no navegador: dentro do app instalado nunca abre sozinha.
 */
export const INSTALL_HINT_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

/** Chave da sessão (some ao fechar a aba): a folha automática já abriu, em qualquer app, e não repete até a sessão acabar. */
export const INSTALL_HINT_SESSION_KEY = 'uniover.install-hint.session';

/** Quanto esperar a resposta da conta antes de seguir só com a memória do aparelho (ms). */
export const INSTALL_HINT_SYNC_TIMEOUT_MS = 6000;

/** Os apps que a dica conhece: a raiz e cada módulo com manifest próprio. */
export const ALL_SCOPES: readonly InstallScope[] = ['root', ...SCOPED_MODULE_SLUGS];

/** Lê se a folha automática já abriu nesta sessão; vale falso quando o armazenamento falha ou está bloqueado. */
export function readSessionShown(win: Window | null): boolean {
  try {
    return win?.sessionStorage?.getItem(INSTALL_HINT_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}
