import { InjectionToken, isDevMode } from '@angular/core';
import { tapNoticeRequested } from './pwa-update-helpers';

/** Liga o service worker só fora do modo de desenvolvimento; os testes trocam este valor. */
export const PWA_ENABLED = new InjectionToken<boolean>('PWA_ENABLED', {
  providedIn: 'root',
  factory: () => !isDevMode(),
});

/** Limpar caches não pode segurar a atualização: passado este prazo, segue para a recarga. */
export const UPDATE_CACHE_CLEAR_TIMEOUT_MS = 3_000;
export const UPDATE_CHECK_THROTTLE_MS = 60_000;
/** Uma busca que falhou (a rede ainda não voltou quando o app é reaberto) se repete depois deste tempo, com a aba à vista. */
export const UPDATE_CHECK_RETRY_MS = 5_000;
/** Com a aba à vista, a busca de versão nova se repete neste intervalo (a resposta é um 304 sem corpo quando nada mudou). */
export const UPDATE_POLL_MS = 60_000;
/**
 * Troca automática do worker novo (sem toque): liga e desliga a regra. Ligada, o worker que espera assume a página no
 * primeiro momento seguro (ver `PwaUpdateService.applyWhenIdle`); desligada, só o toque no aviso e a abertura a frio trocam.
 */
export const AUTO_APPLY_UPDATES = new InjectionToken<boolean>('AUTO_APPLY_UPDATES', {
  providedIn: 'root',
  factory: () => true,
});
/** Depois de uma troca automática, outra só vale passada esta janela: uma troca que não pega nunca vira laço de recarga. */
export const AUTO_APPLY_GUARD_MS = 2 * 60_000;
/**
 * Com a aba à vista numa tela só, o worker que espera é conferido de novo a cada intervalo destes (a troca não depende de
 * navegar nem de sair do app): assume no primeiro momento seguro.
 */
export const AUTO_APPLY_RETRY_MS = 3_000;
/** Com a aba à vista, a chegada e o intervalo acima só trocam depois de a pessoa ficar este tempo sem tocar nem rolar a tela. */
export const AUTO_APPLY_IDLE_MS = 10_000;
export const AUTO_APPLY_IDLE_WAIT_MS = new InjectionToken<number>('AUTO_APPLY_IDLE_WAIT_MS', {
  providedIn: 'root',
  factory: () => AUTO_APPLY_IDLE_MS,
});
/**
 * Uma navegação segurada por trabalho em curso abre sozinha quando o trabalho acaba, mas só até este tempo depois do toque.
 * Mais tarde, a recarga fica na tela atual: pular para uma tela tocada há minutos surpreenderia a pessoa.
 */
export const HELD_NAVIGATION_RESUME_MS = 60_000;
/** Ligada, a troca automática só acontece na tela inicial (as outras telas esperam a volta a ela). Desligada por padrão. */
export const AUTO_APPLY_HOME_ONLY = new InjectionToken<boolean>('AUTO_APPLY_HOME_ONLY', {
  providedIn: 'root',
  factory: () => false,
});
/**
 * Ligada, a troca automática só acontece com o app aberto numa janela só (a regra antiga). Desligada por padrão: no celular
 * cada app instalado do UniOver (o principal, o da TV, o do Treino) é uma janela que fica viva em segundo plano, e a regra
 * antiga deixava a versão nova esperando para sempre. Desligada, a troca pergunta às outras janelas se alguma tem trabalho em
 * curso: qualquer "ocupada" segura a troca; o silêncio (janela congelada em segundo plano) conta como livre, e essa janela,
 * ao voltar, recarrega sozinha com a tela limpa ou espera um momento seguro (`onControllerChange`).
 */
export const AUTO_APPLY_SINGLE_WINDOW_ONLY = new InjectionToken<boolean>(
  'AUTO_APPLY_SINGLE_WINDOW_ONLY',
  { providedIn: 'root', factory: () => tapNoticeRequested() },
);
/**
 * Ligada (padrão), o worker novo troca no instante em que chega, se o momento é seguro, com a aba à vista ou não: o mais
 * rápido possível. Desligada (a regra antiga), com a aba à vista a primeira conferência espera `AUTO_APPLY_RETRY_MS`.
 */
export const AUTO_APPLY_ON_ARRIVAL = new InjectionToken<boolean>('AUTO_APPLY_ON_ARRIVAL', {
  providedIn: 'root',
  factory: () => !tapNoticeRequested(),
});
/**
 * Ligada (padrão), abrir o app ou voltar a ele compara a página aberta com a do servidor e, se ela é velha, recarrega na hora,
 * sem esperar o worker novo baixar o precache inteiro (`reloadIfPageIsOld`).
 */
export const RELOAD_OLD_PAGE_ON_ENTRY = new InjectionToken<boolean>('RELOAD_OLD_PAGE_ON_ENTRY', {
  providedIn: 'root',
  factory: () => !tapNoticeRequested(),
});
/**
 * Ligada, a faixa de versão nova aparece (com o botão "Atualizar") enquanto a troca espera, e diz por que uma navegação não
 * aconteceu. Desligada por padrão: a atualização é totalmente automática e nunca aparece aviso nem diálogo de atualização.
 * Uma navegação que a casca velha não pôde fazer espera o trabalho em curso acabar e abre sozinha (`retryDeferred`).
 */
export const SHOW_UPDATE_NOTICE = new InjectionToken<boolean>('SHOW_UPDATE_NOTICE', {
  providedIn: 'root',
  factory: () => tapNoticeRequested(),
});
/**
 * Depois de uma atualização, quanto a casca nova tem para mostrar o primeiro conteúdo antes de recarregar de novo. Fica bem
 * acima da espera do guarda de entrada (3 s pela API, que pode estar acordando) mais o download dos pedaços da tela: uma rede
 * lenta não é defeito da casca, e recarregar não a acelera.
 */
export const FIRST_CONTENT_WATCHDOG_MS = 10_000;
/** A marca de "acabei de atualizar" só vale por este tempo (uma aba reaberta depois não é uma atualização). */
export const UPDATE_FLAG_MAX_AGE_MS = 60_000;
/** Depois de uma recuperação automática, outra só vale passada esta janela: nunca há laço de recarga. */
export const AUTO_RECOVERY_GUARD_MS = 60_000;
/**
 * Depois do `beforeunload`, uma falha de pedaço de código ainda pode ser só a navegação abortando a importação: a
 * recuperação espera este prazo pelo `pagehide` antes de valer (a saída pode ter sido desistida).
 */
export const LEAVING_GRACE_MS = 5000;
/** O toque espera, no máximo, este tempo as escritas em voo terminarem antes de recarregar (sem perguntar à pessoa). */
export const UPDATE_WRITES_WAIT_MS = 5_000;

/** Chaves do `sessionStorage` (por aba): a marca de atualização em curso e as guardas contra laço. */
export const UPDATE_REFRESHING_KEY = 'uniover.update.refreshing';
export const UPDATE_WATCHDOG_KEY = 'uniover.update.watchdog';
export const CHUNK_RECOVERY_KEY = 'uniover.update.chunk-recovery';
export const CONTROLLER_CHANGE_KEY = 'uniover.update.controller-change';
/**
 * Quando esta janela se recarregou pela última vez, por qualquer motivo. Uma abertura recarrega no máximo uma vez: outra
 * recarga por versão nova (página velha, worker novo, troca pedida por outra janela) espera a guarda.
 */
export const LAST_RELOAD_KEY = 'uniover.update.last-reload';
/**
 * Por aba de propósito (não `localStorage`): a troca de uma janela não segura a das outras. Fechar o navegador apaga a marca,
 * mas não abre laço: sem nenhuma janela aberta o worker esperando ativa sozinho, e a abertura a frio já nasce na versão nova.
 */
export const AUTO_APPLY_KEY = 'uniover.update.auto-apply';
/** Bloqueio compartilhado que cada aba segura enquanto vive: é como se sabe se há outra aba aberta. */
export const TAB_LOCK_NAME = 'uniover.tab';
