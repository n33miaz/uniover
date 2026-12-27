import { watchNewWorker } from './new-worker-watch';
import { UPDATE_CHECK_RETRY_MS, UPDATE_CHECK_THROTTLE_MS } from './pwa-update-options';
import { registerServiceWorker } from './register-sw';

/** Registers the service worker and searches for a new version of it. */
export class UpdateSearch {
  registration: ServiceWorkerRegistration | undefined;
  private registering = false;
  private lastUpdateCheckAt: number | null = null;
  private checkRetryTimer: number | undefined;
  private readonly watchedWorkers = new WeakSet<ServiceWorker>();

  constructor(
    private readonly enabled: boolean,
    private readonly destroyed: () => boolean,
    private readonly onNewWorker: () => void,
  ) {}

  cancelRetry(win: Window): void {
    win.clearTimeout(this.checkRetryTimer);
  }

  async register(win: Window): Promise<void> {
    if (this.registering || this.registration) return;
    this.registering = true;
    let registration: ServiceWorkerRegistration | undefined;
    try {
      registration = await registerServiceWorker(win, this.enabled);
    } catch {
      // A rede pode estar indisponível na abertura; os eventos de conexão tentam novamente sem afetar a tela.
      return;
    } finally {
      this.registering = false;
    }
    if (!registration || this.destroyed()) return;
    this.registration = registration;
    watchNewWorker(win.navigator.serviceWorker, registration, this.watchedWorkers, () =>
      this.onNewWorker(),
    );
    // Busca de versão nova já na entrada: o registro de um worker já ativo não busca nada sozinho (a primeira instalação, sim).
    if (registration.active) {
      this.search(win, registration);
    }
    // Pede armazenamento durável para o navegador não limpar a casca e os dados locais por falta de uso.
    void win.navigator.storage?.persist?.().catch(() => undefined);
  }

  /** Registra quando ainda não há worker; depois disso, pede uma atualização no máximo uma vez por minuto. */
  check(win: Window): void {
    if (!this.registration) {
      void this.register(win);
      return;
    }
    const now = Date.now();
    if (this.lastUpdateCheckAt !== null && now - this.lastUpdateCheckAt < UPDATE_CHECK_THROTTLE_MS)
      return;
    this.search(win, this.registration);
  }

  /** Busca a versão nova. Uma busca que falhou não conta para o intervalo mínimo: repete logo, com a aba à vista. */
  search(win: Window, registration: ServiceWorkerRegistration): void {
    this.lastUpdateCheckAt = Date.now();
    registration.update().catch(() => {
      if (this.destroyed()) return;
      this.lastUpdateCheckAt = null;
      // Sem rede, o evento `online` é quem busca de novo.
      if (this.checkRetryTimer !== undefined || win.navigator.onLine === false) return;
      this.checkRetryTimer = win.setTimeout(() => {
        this.checkRetryTimer = undefined;
        if (win.document.visibilityState === 'visible') this.check(win);
      }, UPDATE_CHECK_RETRY_MS);
    });
  }
}
