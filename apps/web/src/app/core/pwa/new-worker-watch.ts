/**
 * Calls `onNewWorker` when `registration` holds a worker newer than the one in control: one already waiting, or one that
 * finishes installing. `watched` keeps the workers already being followed, so a second registration does not follow them again.
 */
export function watchNewWorker(
  container: ServiceWorkerContainer,
  registration: ServiceWorkerRegistration,
  watched: WeakSet<ServiceWorker>,
  onNewWorker: () => void,
): void {
  // "Versão nova" é um worker que não é o que comanda a página, com outro já no comando. Sem controlador é a primeira
  // instalação (não há versão anterior a trocar); e o worker que já assumiu a página (`controller === worker`) é a
  // versão atual, mesmo que o aviso da instalação dele chegue depois de ele ter assumido.
  const isNewer = (worker: ServiceWorker): boolean => {
    const controller = container.controller;
    return controller !== null && controller !== worker;
  };
  const checkWaiting = () => {
    if (registration.waiting && isNewer(registration.waiting)) onNewWorker();
  };
  const watchInstalling = () => {
    const incoming = registration.installing;
    if (!incoming || watched.has(incoming)) return;
    watched.add(incoming);
    const checkInstalled = () => {
      if (incoming.state === 'installed' && isNewer(incoming)) onNewWorker();
    };
    incoming.addEventListener('statechange', checkInstalled);
    // The installing worker can finish before updatefound listeners are attached.
    checkInstalled();
  };
  registration.addEventListener('updatefound', watchInstalling);
  // register() may resolve after updatefound, so inspect both states already in progress.
  watchInstalling();
  checkWaiting();
}
