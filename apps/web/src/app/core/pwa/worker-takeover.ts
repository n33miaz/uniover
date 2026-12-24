/** Quanto se espera a instalação de um worker novo quando nenhum estava esperando (a rede pode ser lenta). */
export const UPDATE_INSTALL_TIMEOUT_MS = 8_000;
/** Quanto se espera o worker novo assumir a página depois do pedido; passado isso, recarrega mesmo assim. */
export const UPDATE_ACTIVATE_TIMEOUT_MS = 8_000;

/** Resolve com o valor da promessa ou, passado o prazo, com `undefined`. */
type WithTimeout = <T>(promise: Promise<T>, ms: number) => Promise<T | undefined>;

/**
 * Faz o worker novo assumir a página. Com um worker esperando, pede a troca e espera o `controllerchange`; sem nenhum,
 * pede uma busca e espera a instalação. Cada espera tem prazo: se o worker não responde, devolve `false`. Um worker que
 * vira `redundant` no meio do pedido (outro deploy chegou e o substituiu) não é sucesso: o ciclo recomeça uma vez com o
 * que estiver esperando. Devolve `true` só quando a página passou a ser controlada pelo worker novo ou quando não há
 * nada mais novo para ativar.
 */
export async function takeOverNewWorker(
  win: Window | null,
  registration: ServiceWorkerRegistration | undefined,
  withTimeout: WithTimeout,
): Promise<boolean> {
  if (!win || !registration) return true;
  const container = win.navigator.serviceWorker;
  const controllerBefore = container.controller;
  for (let attempt = 0; attempt < 2; attempt++) {
    const waiting =
      registration.waiting ??
      (await withTimeout(findNewWorker(registration), UPDATE_INSTALL_TIMEOUT_MS));
    // Sem nada instalado e nada instalando: não há versão mais nova. Instalando ainda, passado o prazo: não deu tempo.
    if (!waiting) return !registration.installing;
    // Os ouvintes entram antes da mensagem: o worker pode assumir antes de o `postMessage` voltar.
    const outcome = whenActivated(container, waiting);
    try {
      waiting.postMessage({ type: 'SKIP_WAITING' });
    } catch {
      // O worker pode ter terminado entre a leitura e a mensagem; o prazo abaixo cobre.
    }
    const result = await withTimeout(outcome, UPDATE_ACTIVATE_TIMEOUT_MS);
    if (result === 'taken') return true;
    if (result === undefined) return false;
    // `redundant`: o substituto já pode ter assumido sozinho.
    if (container.controller !== controllerBefore) return true;
  }
  return false;
}

/** Pede a busca de uma versão nova e devolve o worker instalado, se houve um. */
async function findNewWorker(
  registration: ServiceWorkerRegistration,
): Promise<ServiceWorker | undefined> {
  try {
    await registration.update();
  } catch {
    // Sem rede, sem versão nova: segue com o que houver.
  }
  if (registration.waiting) return registration.waiting;
  const installing = registration.installing;
  if (!installing) return undefined;
  return new Promise((resolve) => {
    const check = () => {
      if (installing.state === 'installed') resolve(registration.waiting ?? installing);
      else if (installing.state === 'redundant') resolve(undefined);
    };
    installing.addEventListener('statechange', check);
    check();
  });
}

/**
 * Resolve `taken` quando o worker passou a controlar a página (ou, o que dá no mesmo, terminou de ativar) e `redundant`
 * quando ele foi descartado antes disso (um worker mais novo o substituiu).
 */
function whenActivated(
  container: ServiceWorkerContainer,
  worker: ServiceWorker,
): Promise<'taken' | 'redundant'> {
  return new Promise((resolve) => {
    const done = (outcome: 'taken' | 'redundant') => {
      container.removeEventListener('controllerchange', onControl);
      worker.removeEventListener('statechange', onState);
      resolve(outcome);
    };
    const onControl = () => done('taken');
    const onState = () => {
      if (worker.state === 'activated') done('taken');
      else if (worker.state === 'redundant') done('redundant');
    };
    container.addEventListener('controllerchange', onControl);
    worker.addEventListener('statechange', onState);
    onState();
  });
}
