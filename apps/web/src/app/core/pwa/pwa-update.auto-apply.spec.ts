import { DestroyRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import {
  AUTO_APPLY_GUARD_MS,
  AUTO_APPLY_HOME_ONLY,
  AUTO_APPLY_IDLE_MS,
  AUTO_APPLY_RETRY_MS,
  HELD_NAVIGATION_RESUME_MS,
  LAST_RELOAD_KEY,
  AUTO_APPLY_KEY,
  AUTO_APPLY_ON_ARRIVAL,
  AUTO_APPLY_SINGLE_WINDOW_ONLY,
  AUTO_APPLY_UPDATES,
  AUTO_RECOVERY_GUARD_MS,
  PWA_ENABLED,
  PwaUpdateService,
  SHOW_UPDATE_NOTICE,
  TAB_LOCK_NAME,
  UPDATE_ACTIVATE_TIMEOUT_MS,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
  UPDATE_CHECK_RETRY_MS,
  UPDATE_POLL_MS,
  UPDATE_REFRESHING_KEY,
} from './pwa-update.service';
import { LIST_CLIENTS_TIMEOUT_MS } from './sw-clients';
import { SHELL_QUERY_TIMEOUT_MS } from './sw-shell';
import {
  OTHER_TABS_ANSWER_TIMEOUT_MS,
  OTHER_TABS_STRICT_TIMEOUT_MS,
  answerTabBusyQueries,
  askOtherTabsInUse,
} from './tab-busy';
import { installFakeMessageChannel } from './sw-clients-test-kit';
import { installFakeBroadcastChannel } from './tab-busy-test-kit';
import { UnsavedWork } from './unsaved-work';

class FakeWorker extends EventTarget {
  state = 'installed';
  /** Janelas do app que o worker diz existir (a desta aba entre elas); `null`: não responde à pergunta. */
  windows: number | null = 1;
  selfListed = true;
  /** A pergunta "quantas janelas existem" (a lista autoritativa do worker). */
  readonly asked = vi.fn();
  /** Só os pedidos de troca (`SKIP_WAITING`). */
  readonly skips = vi.fn();
  /** O que o worker diz quando a página pergunta se ele guarda os scripts dela; `null`: não responde. */
  servesShell: boolean | null = null;
  readonly shellAsked = vi.fn();

  postMessage(message: { type: string }, transfer?: unknown[]): void {
    if (message.type === 'SERVES_SHELL') {
      this.shellAsked(message);
      if (this.servesShell === null) return;
      (transfer?.[0] as { postMessage(data: unknown): void }).postMessage({
        type: 'SHELL',
        serves: this.servesShell,
      });
      return;
    }
    if (message.type !== 'LIST_CLIENTS') {
      this.skips(message);
      return;
    }
    this.asked();
    if (this.windows === null) return;
    (transfer?.[0] as { postMessage(data: unknown): void }).postMessage({
      type: 'CLIENTS',
      count: this.windows,
      selfListed: this.selfListed,
    });
  }
}

class FakeRegistration extends EventTarget {
  active: object | null = null;
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  update = vi.fn().mockResolvedValue(undefined);
  unregister = vi.fn().mockResolvedValue(true);
}

/** A regra antiga, que segue valendo por parâmetro. O padrão novo tem o bloco próprio no fim do arquivo. */
const LEGACY_RULES = [
  { provide: SHOW_UPDATE_NOTICE, useValue: true },
  { provide: AUTO_APPLY_SINGLE_WINDOW_ONLY, useValue: true },
  { provide: AUTO_APPLY_ON_ARRIVAL, useValue: false },
];

/** The wait for the new worker has expired and the steps after it had time to run. */
const ACTIVATE_WAIT_OVER_MS =
  UPDATE_ACTIVATE_TIMEOUT_MS + SHELL_QUERY_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS;

const flush = () => new Promise((resolve) => setTimeout(resolve));
/** A troca decide em passos assíncronos (abas, escritas): deixa todos correrem. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await flush();
}

/**
 * A troca automática do worker novo: sem toque e sem esperar a pessoa parar, mas só num momento seguro (próxima navegação ou
 * aba indo para segundo plano) e nunca sobre trabalho em curso, aqui ou noutra aba.
 */
describe('PwaUpdateService: troca automática do worker', () => {
  const realFetch = window.fetch;
  let restoreMessageChannel: () => void;

  beforeEach(() => {
    restoreMessageChannel = installFakeMessageChannel();
  });

  afterEach(() => {
    restoreMessageChannel();
    Object.defineProperty(window, 'fetch', { value: realFetch, configurable: true });
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
    Reflect.deleteProperty(window, 'caches');
    Reflect.deleteProperty(window.navigator, 'locks');
    sessionStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function stubLocks(held: number) {
    const locks = {
      request: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue({
        held: Array.from({ length: held }, () => ({ name: TAB_LOCK_NAME })),
        pending: [],
      }),
    };
    Object.defineProperty(window.navigator, 'locks', { value: locks, configurable: true });
  }

  /** Aba aberta sob um worker (`controller`) com outro esperando, como logo depois de um deploy. */
  function setup(
    options: {
      autoApply?: boolean;
      waiting?: boolean;
      controller?: object | null;
      homeOnly?: boolean;
      /** Um worker já ativo quando o registro resolve (o app já tinha sido aberto antes). */
      active?: boolean;
      /** A regra antiga (aviso à vista, troca só com uma janela, sem trocar na chegada); os testes antigos a usam. */
      legacy?: boolean;
      /** Swaps by itself only with the app open in a single window (`AUTO_APPLY_SINGLE_WINDOW_ONLY`), outside the old rule. */
      singleWindowOnly?: boolean;
    } = {},
  ) {
    const registration = new FakeRegistration();
    const waiting = new FakeWorker();
    if (options.waiting !== false) registration.waiting = waiting;
    if (options.active) registration.active = {};
    const container = Object.assign(new EventTarget(), {
      controller: options.controller === undefined ? {} : options.controller,
      register: vi.fn().mockResolvedValue(registration),
    });
    Object.defineProperty(window.navigator, 'serviceWorker', {
      value: container,
      configurable: true,
    });
    stubLocks(1);
    TestBed.configureTestingModule({
      providers: [
        { provide: PWA_ENABLED, useValue: true },
        { provide: AUTO_APPLY_UPDATES, useValue: options.autoApply ?? true },
        { provide: AUTO_APPLY_HOME_ONLY, useValue: options.homeOnly ?? false },
        ...(options.legacy === false ? [] : LEGACY_RULES),
        ...(options.singleWindowOnly
          ? [{ provide: AUTO_APPLY_SINGLE_WINDOW_ONLY, useValue: true }]
          : []),
      ],
    });
    const service = TestBed.inject(PwaUpdateService);
    service.start();
    return { registration, container, service, waiting, unsaved: TestBed.inject(UnsavedWork) };
  }

  function navigate(): void {
    (TestBed.inject(Router).events as unknown as Subject<unknown>).next(
      new NavigationEnd(1, '/a', '/a'),
    );
  }

  /** A abertura do app (a primeira navegação) não é um momento de troca. */
  async function booted() {
    const made = setup();
    await flush();
    navigate();
    await settle();
    return made;
  }

  function stubReload() {
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
    return reload;
  }

  function visibility(state: 'visible' | 'hidden') {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  }

  /** Deixa o worker novo assumir a página (o `controllerchange` que o navegador entrega depois do `SKIP_WAITING`). */
  async function takeOver(container: EventTarget) {
    container.dispatchEvent(new Event('controllerchange'));
    await settle();
  }

  describe('na próxima navegação concluída', () => {
    it('ignores the opening navigation and swaps on the next one, with the page clean', async () => {
      const { container, waiting, service } = await booted();
      const reload = stubReload();
      expect(waiting.skips).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(true);

      navigate();
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      await takeOver(container);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(AUTO_APPLY_KEY)).not.toBeNull();
    });

    it('does nothing when no worker is waiting', async () => {
      const made = setup({ waiting: false });
      await flush();
      navigate();
      navigate();
      await settle();
      expect(made.service.updateReady()).toBe(false);
      expect(made.waiting.skips).not.toHaveBeenCalled();
    });

    it('does nothing on the first install (no worker was in control before)', async () => {
      const made = setup({ controller: null });
      await flush();
      navigate();
      navigate();
      await settle();
      expect(made.waiting.skips).not.toHaveBeenCalled();
    });

    it('does nothing when the rule is switched off, leaving the tap and the cold open', async () => {
      const made = setup({ autoApply: false });
      await flush();
      navigate();
      navigate();
      await settle();
      expect(made.waiting.skips).not.toHaveBeenCalled();
      expect(made.service.updateReady()).toBe(true);
    });

    it('does not swap again inside the guard window, so a swap that did not take never loops', async () => {
      const { waiting } = await booted();
      sessionStorage.setItem(AUTO_APPLY_KEY, String(Date.now()));
      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
    });

    it('swaps again once the guard window has passed', async () => {
      const { waiting } = await booted();
      sessionStorage.setItem(AUTO_APPLY_KEY, String(Date.now() - AUTO_APPLY_GUARD_MS - 1));
      stubReload();
      navigate();
      await settle();
      expect(waiting.skips).toHaveBeenCalledTimes(1);
    });

    it('never retries by itself after an update that did not finish: only the tap on "Tentar de Novo" does', async () => {
      // A guarda da troca automática segura a primeira navegação: o pedido de troca vem só do toque.
      const { waiting, service } = await booted();
      const reload = stubReload();
      // A rede não responde: o worker novo não assume e o registro não pode ser desfeito.
      Object.defineProperty(window, 'fetch', {
        value: vi.fn().mockResolvedValue({ ok: false }),
        configurable: true,
      });
      sessionStorage.setItem(AUTO_APPLY_KEY, String(Date.now()));
      vi.useFakeTimers();
      await service.applyUpdate();
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(service.updateError()).toBe(true);
      expect(waiting.skips).toHaveBeenCalledTimes(1);

      // Passada a janela da guarda, nem a navegação nem a aba indo para o fundo pedem a troca de novo.
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS + 1);
      navigate();
      await vi.advanceTimersByTimeAsync(5_000);
      visibility('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(waiting.skips).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
      expect(service.updateError()).toBe(true);
    });
  });

  describe('com trabalho em curso nesta aba', () => {
    it('waits while an editor is dirty and swaps on the first navigation after it is clean', async () => {
      const { waiting, unsaved, service } = await booted();
      let dirty = true;
      unsaved.register(() => dirty);
      stubReload();

      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(true);
      expect(service.confirmingUpdate()).toBeNull();

      dirty = false;
      navigate();
      await settle();
      expect(waiting.skips).toHaveBeenCalledTimes(1);
    });

    it.each(['session', 'sync'] as const)('waits while the %s is in use', async (reason) => {
      const { waiting, unsaved } = await booted();
      let inUse = true;
      unsaved.register(() => inUse, reason);
      stubReload();

      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();

      inUse = false;
      navigate();
      await settle();
      expect(waiting.skips).toHaveBeenCalledTimes(1);
    });

    it('waits for a write in flight', async () => {
      const { waiting, unsaved } = await booted();
      const end = unsaved.beginRequest();
      stubReload();
      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
      end();
      navigate();
      await settle();
      expect(waiting.skips).toHaveBeenCalledTimes(1);
    });

    it('re-checks right before swapping: work that appears while asking the other tabs holds the swap', async () => {
      const { waiting, unsaved } = await booted();
      let busy = false;
      unsaved.register(() => busy);
      stubReload();
      // A consulta às outras abas é assíncrona (Web Locks): o trabalho aparece no meio dela.
      const query = vi.fn().mockImplementation(() => {
        busy = true;
        return Promise.resolve({ held: [{ name: TAB_LOCK_NAME }], pending: [] });
      });
      Object.defineProperty(window.navigator, 'locks', {
        value: { request: vi.fn().mockResolvedValue(undefined), query },
        configurable: true,
      });
      navigate();
      await settle();
      expect(query).toHaveBeenCalled();
      expect(waiting.skips).not.toHaveBeenCalled();
    });

    it('asks for the swap in the same task as the last check, so no work can start in between', async () => {
      const { waiting, unsaved } = await booted();
      // Each check schedules a microtask; it can only have run if something awaited between the check and the swap.
      let lastCheckSettled = true;
      unsaved.register(() => {
        lastCheckSettled = false;
        queueMicrotask(() => (lastCheckSettled = true));
        return false;
      });
      const settledAtSwap: boolean[] = [];
      waiting.skips.mockImplementation(() => settledAtSwap.push(lastCheckSettled));
      stubReload();
      navigate();
      await settle();
      expect(settledAtSwap).toEqual([false]);
    });
  });

  describe('com a aba indo para segundo plano', () => {
    it('swaps when the tab goes hidden and nothing is in progress', async () => {
      const { container, waiting } = await booted();
      const reload = stubReload();
      visibility('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      await takeOver(container);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('holds the swap while an editor is dirty even in the background', async () => {
      const { waiting, unsaved } = await booted();
      unsaved.register(() => true);
      visibility('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
    });

    it('does not swap at the moment the tab comes back to the foreground', async () => {
      const { waiting } = await booted();
      visibility('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
    });

    it('swaps right away when the new worker arrives while the tab is already in the background', async () => {
      visibility('hidden');
      const { waiting } = setup();
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });
  });

  describe('com outras abas abertas', () => {
    let restoreChannel: () => void;
    const stops: (() => void)[] = [];

    beforeEach(() => {
      restoreChannel = installFakeBroadcastChannel();
    });

    afterEach(() => {
      for (const stop of stops.splice(0)) stop();
      restoreChannel();
    });

    it('holds the swap when another tab has any work in progress, even one that never asks for confirmation', async () => {
      // A outra aba só tem um treino aberto: não pede confirmação (toque), mas a troca automática espera.
      stops.push(answerTabBusyQueries(window, (strict) => strict, 'tab-b'));
      const { waiting, service } = await booted();
      waiting.windows = 2;
      stubLocks(2);
      stubReload();

      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(true);
    });

    it('holds the swap with other tabs open even when each says it is free (one could start work before the swap)', async () => {
      stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
      stops.push(answerTabBusyQueries(window, () => false, 'tab-c'));
      const { waiting, service } = await booted();
      waiting.windows = 3;
      stubLocks(3);
      stubReload();

      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(true);
    });

    it('holds the swap when one of the other tabs stays silent (frozen in the background, or of an older version)', async () => {
      stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
      const { waiting, service } = await booted();
      // Três janelas existem, só uma outra responde.
      waiting.windows = 3;
      stubLocks(3);
      stubReload();

      navigate();
      await new Promise((resolve) => setTimeout(resolve, OTHER_TABS_STRICT_TIMEOUT_MS + 200));
      expect(waiting.skips).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(true);
    });

    it('holds the swap without BroadcastChannel when another tab is open', async () => {
      const { waiting } = await booted();
      waiting.windows = 2;
      Object.defineProperty(window, 'BroadcastChannel', { value: undefined, configurable: true });
      stubLocks(2);
      stubReload();

      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
    });

    it('holds the swap for a window of an older version that holds no tab lock and cannot answer: the worker sees it, the lock count does not', async () => {
      const { waiting, service } = await booted();
      // Só esta aba segura o bloqueio (a outra é de antes dele, com um formulário sujo), mas o worker conta duas janelas.
      waiting.windows = 2;
      stubLocks(1);
      stubReload();

      navigate();
      await new Promise((resolve) => setTimeout(resolve, OTHER_TABS_STRICT_TIMEOUT_MS + 200));
      expect(waiting.asked).toHaveBeenCalled();
      expect(waiting.skips).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(true);
    });

    it('uses the larger of the worker count and the lock count', async () => {
      const { waiting } = await booted();
      waiting.windows = 1;
      stubLocks(2);
      stubReload();

      navigate();
      await new Promise((resolve) => setTimeout(resolve, OTHER_TABS_STRICT_TIMEOUT_MS + 200));
      expect(waiting.skips).not.toHaveBeenCalled();
    });

    it('swaps with no Web Locks at all when the worker says this is the only window', async () => {
      const { waiting } = await booted();
      Reflect.deleteProperty(window.navigator, 'locks');
      stubReload();

      navigate();
      await settle();
      expect(waiting.skips).toHaveBeenCalledTimes(1);
    });

    it('holds the swap when the waiting worker does not answer (a version that does not understand the question), and the tap still goes through', async () => {
      const { waiting, service } = await booted();
      waiting.windows = null;
      stubReload();

      navigate();
      await new Promise((resolve) => setTimeout(resolve, LIST_CLIENTS_TIMEOUT_MS + 200));
      expect(waiting.asked).toHaveBeenCalled();
      expect(waiting.skips).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(true);

      await service.applyUpdate();
      expect(waiting.skips).toHaveBeenCalledTimes(1);
    });

    it('holds the swap when the worker does not list this window, since the count cannot be trusted', async () => {
      const { waiting } = await booted();
      waiting.selfListed = false;
      stubReload();

      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
    });

    it('holds the swap without MessageChannel, as nothing can ask the worker', async () => {
      const { waiting } = await booted();
      Reflect.deleteProperty(window, 'MessageChannel');
      stubReload();

      navigate();
      await settle();
      expect(waiting.asked).not.toHaveBeenCalled();
      expect(waiting.skips).not.toHaveBeenCalled();
    });
  });

  /**
   * O padrão: totalmente automático e sem aviso. O worker novo troca no instante em que chega, se nada está em curso aqui
   * nem em outra janela; outras janelas abertas (os outros apps instalados do UniOver, vivos em segundo plano no celular)
   * não seguram a troca por existir, só por estar ocupadas.
   */
  describe('com o padrão (automático, sem aviso)', () => {
    let restoreChannel: () => void;
    const stops: (() => void)[] = [];

    beforeEach(() => {
      restoreChannel = installFakeBroadcastChannel();
    });

    afterEach(() => {
      for (const stop of stops.splice(0)) stop();
      restoreChannel();
    });

    it('swaps the moment the new worker arrives, with the tab visible and no navigation, and shows no notice', async () => {
      stubReload();
      const { waiting, service } = setup({ legacy: false });
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      expect(service.noticeVisible()).toBe(false);
    });

    it('swaps with another app window open that says it is free', async () => {
      stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
      stubReload();
      const { waiting, service } = setup({ legacy: false });
      waiting.windows = 2;
      stubLocks(2);
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      expect(service.noticeVisible()).toBe(false);
    });

    it('swaps when another window stays silent (frozen in the background), once the short wait ends', async () => {
      stubReload();
      const { waiting } = setup({ legacy: false });
      waiting.windows = 3;
      stubLocks(3);
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
      await new Promise((resolve) => setTimeout(resolve, OTHER_TABS_ANSWER_TIMEOUT_MS + 200));
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });

    it('holds the swap, without any notice, while another window has work in progress', async () => {
      stops.push(answerTabBusyQueries(window, (strict) => strict, 'tab-b'));
      stubReload();
      const { waiting, service } = setup({ legacy: false });
      waiting.windows = 2;
      stubLocks(2);
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(true);
      expect(service.noticeVisible()).toBe(false);
    });

    it('holds the swap while this screen is dirty and swaps once it is clean, without any notice', async () => {
      stubReload();
      let dirty = true;
      const made = setup({ legacy: false });
      made.unsaved.register(() => dirty);
      await settle();
      expect(made.waiting.skips).not.toHaveBeenCalled();
      expect(made.service.noticeVisible()).toBe(false);
      // A abertura do app (a primeira navegação) não é momento de troca; a seguinte é.
      navigate();
      await settle();

      dirty = false;
      navigate();
      await settle();
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
    });

    it('tries again by itself after an automatic swap that did not finish (there is no button to tap)', async () => {
      stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
      const reload = stubReload();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const made = setup({ legacy: false });
      // Outra janela aberta e livre: a troca segue, mas o worker novo não assume e o registro não pode ser desfeito.
      made.waiting.windows = 2;
      stubLocks(2);
      await vi.advanceTimersByTimeAsync(
        OTHER_TABS_ANSWER_TIMEOUT_MS + UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS,
      );
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      expect(made.service.updateError()).toBe(true);
      expect(made.service.noticeVisible()).toBe(false);
      expect(reload).not.toHaveBeenCalled();

      // Dentro da janela de guarda nada se repete; passada ela, a troca é pedida de novo sem toque.
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS / 2);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(
        AUTO_APPLY_GUARD_MS / 2 + AUTO_APPLY_RETRY_MS * 2 + OTHER_TABS_ANSWER_TIMEOUT_MS,
      );
      expect(made.waiting.skips).toHaveBeenCalledTimes(2);
    });

    it('keeps the screen as it is, with no skeleton, while an automatic swap waits for the worker and after it fails', async () => {
      stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
      stubReload();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const made = setup({ legacy: false });
      made.waiting.windows = 2;
      stubLocks(2);
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS + 100);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      expect(made.service.showSkeleton()).toBe(false);
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(made.service.updateError()).toBe(true);
      expect(made.service.showSkeleton()).toBe(false);
    });

    it('covers the screen with the skeleton only once the new worker took over, right before the reload', async () => {
      const reload = stubReload();
      const made = setup({ legacy: false });
      await settle();
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      expect(made.service.showSkeleton()).toBe(false);
      await takeOver(made.container);
      expect(made.service.showSkeleton()).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('holds the reload when the person types while the new worker is taking over, and reloads once the screen is clean', async () => {
      const reload = stubReload();
      let dirty = false;
      const made = setup({ legacy: false });
      made.unsaved.register(() => dirty);
      await settle();
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      // A tela segue usável enquanto o worker novo não assume: a pessoa começa a digitar.
      dirty = true;
      await takeOver(made.container);
      expect(reload).not.toHaveBeenCalled();
      expect(made.service.showSkeleton()).toBe(false);

      dirty = false;
      navigate();
      await settle();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps the old worker and its offline files when the person types while a swap that does not take waits', async () => {
      const reload = stubReload();
      Object.defineProperty(window, 'fetch', {
        value: vi.fn().mockResolvedValue({ ok: true }),
        configurable: true,
      });
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      let dirty = false;
      const made = setup({ legacy: false });
      made.unsaved.register(() => dirty);
      await vi.advanceTimersByTimeAsync(100);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      // O worker novo não assume; enquanto isso a pessoa começa a digitar.
      dirty = true;
      await vi.advanceTimersByTimeAsync(
        UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS * 4,
      );
      expect(made.registration.unregister).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      expect(made.service.showSkeleton()).toBe(false);
    });

    it('holds the reload while the person scrolls during the swap, and reloads by itself once the screen is idle', async () => {
      const reload = stubReload();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const made = setup({ legacy: false });
      await vi.advanceTimersByTimeAsync(100);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('scroll'));
      made.container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS - AUTO_APPLY_RETRY_MS);
      expect(reload).not.toHaveBeenCalled();
      expect(made.service.showSkeleton()).toBe(false);

      // Still reading: every scroll starts the idle wait again.
      window.dispatchEvent(new Event('scroll'));
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS - 1_000);
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS + 1_000);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    describe('a new worker that takes control only after the wait has expired', () => {
      /** The automatic swap has given up on the worker (no network to drop it), which may still take over later. */
      async function gaveUp() {
        const reload = stubReload();
        const fetch = vi.fn().mockResolvedValue({ ok: false });
        Object.defineProperty(window, 'fetch', { value: fetch, configurable: true });
        vi.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
        });
        const made = setup({ legacy: false });
        await vi.advanceTimersByTimeAsync(100);
        expect(made.waiting.skips).toHaveBeenCalledTimes(1);
        return { ...made, reload, fetch };
      }

      const expire = () =>
        vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);

      function takeControl(made: Awaited<ReturnType<typeof gaveUp>>): void {
        made.container.controller = made.waiting;
        made.registration.waiting = null;
        made.container.dispatchEvent(new Event('controllerchange'));
      }

      it('does not reload a screen in use, and reloads once it has been idle', async () => {
        const made = await gaveUp();
        await expire();
        window.dispatchEvent(new Event('scroll'));
        takeControl(made);
        await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS - 1_000);
        expect(made.reload).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS + 1_000);
        expect(made.reload).toHaveBeenCalledTimes(1);
      });

      it('reloads a screen in use on the next navigation', async () => {
        const made = await gaveUp();
        await expire();
        window.dispatchEvent(new Event('pointerdown'));
        takeControl(made);
        await vi.advanceTimersByTimeAsync(0);
        expect(made.reload).not.toHaveBeenCalled();

        navigate();
        await vi.advanceTimersByTimeAsync(0);
        expect(made.reload).toHaveBeenCalledTimes(1);
      });

      it('still reloads at once for a missing code file while the screen never stops being used', async () => {
        const made = await gaveUp();
        await expire();
        window.dispatchEvent(new Event('scroll'));
        takeControl(made);
        for (let elapsed = 0; elapsed < AUTO_APPLY_IDLE_MS * 3; elapsed += 2_000) {
          window.dispatchEvent(new Event('scroll'));
          await vi.advanceTimersByTimeAsync(2_000);
        }
        expect(made.reload).not.toHaveBeenCalled();

        expect(made.service.recoverFromStaleShell()).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(made.reload).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['idle', false],
        ['in use', true],
      ])(
        'does not stay on the old version when control arrives during the fallback, screen %s',
        async (_label, used) => {
          const made = await gaveUp();
          made.fetch.mockImplementation(async () => {
            if (used) window.dispatchEvent(new Event('scroll'));
            takeControl(made);
            return { ok: false };
          });
          await expire();
          expect(made.service.updateError()).toBe(false);
          expect(made.reload).toHaveBeenCalledTimes(used ? 0 : 1);

          await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS + AUTO_APPLY_RETRY_MS);
          expect(made.reload).toHaveBeenCalledTimes(1);
        },
      );
    });

    describe('a navigation that fails while the swap is under way', () => {
      function stubLocation() {
        const assign = vi.fn();
        const reload = vi.fn();
        vi.spyOn(window, 'location', 'get').mockReturnValue({
          ...window.location,
          pathname: '/tv/',
          search: '',
          hash: '',
          reload,
          assign,
        } as Location);
        return { assign, reload };
      }

      it('opens the requested screen when the swap reloads the page', async () => {
        const { assign, reload } = stubLocation();
        const made = setup({ legacy: false });
        await settle();
        expect(made.waiting.skips).toHaveBeenCalledTimes(1);
        // The tap that asked for the screen is not a reason to hold the reload that opens it.
        window.dispatchEvent(new Event('pointerdown'));
        expect(made.service.recoverFromStaleShell('/ajustes')).toBe(true);
        // The rejected navigation also reaches the global error handler, which knows no address.
        expect(made.service.recoverFromStaleShell()).toBe(true);
        await takeOver(made.container);
        expect(assign).toHaveBeenCalledExactlyOnceWith('/ajustes');
        expect(reload).not.toHaveBeenCalled();
      });

      it('opens the requested screen when the swap ends without taking over', async () => {
        const { assign } = stubLocation();
        stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
        vi.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
        });
        const made = setup({ legacy: false });
        made.waiting.windows = 2;
        stubLocks(2);
        await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS + 100);
        expect(made.waiting.skips).toHaveBeenCalledTimes(1);
        expect(made.service.recoverFromStaleShell('/ajustes')).toBe(true);
        await vi.advanceTimersByTimeAsync(
          UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS,
        );
        expect(assign).toHaveBeenCalledExactlyOnceWith('/ajustes');
      });

      it('says the navigation waits when work started during the swap, and opens it once the work ends', async () => {
        const { assign } = stubLocation();
        vi.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
        });
        const made = setup({ legacy: false });
        let working = false;
        made.unsaved.register(() => working, 'live');
        await vi.advanceTimersByTimeAsync(100);
        expect(made.waiting.skips).toHaveBeenCalledTimes(1);
        made.service.recoverFromStaleShell('/ajustes');
        working = true;
        made.container.dispatchEvent(new Event('controllerchange'));
        await vi.advanceTimersByTimeAsync(100);
        expect(assign).not.toHaveBeenCalled();
        expect(made.service.navigationHeld()).toBe(true);
        working = false;
        await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
        expect(assign).toHaveBeenCalledExactlyOnceWith('/ajustes');
      });

      it('forgets the failed navigation when the person goes elsewhere before the swap ends', async () => {
        const { assign, reload } = stubLocation();
        const made = setup({ legacy: false });
        await settle();
        made.service.recoverFromStaleShell('/ajustes');
        navigate();
        await takeOver(made.container);
        expect(assign).not.toHaveBeenCalled();
        expect(reload).toHaveBeenCalledTimes(1);
      });
    });

    it('registers the worker again when the person types right after the old one was dropped, so the app still opens offline', async () => {
      const reload = stubReload();
      Object.defineProperty(window, 'fetch', {
        value: vi.fn().mockResolvedValue({ ok: true }),
        configurable: true,
      });
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      let dirty = false;
      const made = setup({ legacy: false });
      made.unsaved.register(() => dirty);
      // O registro sai e, logo depois, a pessoa começa a digitar.
      made.registration.unregister.mockImplementation(() => {
        dirty = true;
        return Promise.resolve(true);
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(made.container.register).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(
        UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS * 4,
      );
      expect(made.registration.unregister).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
      expect(made.container.register).toHaveBeenCalledTimes(2);
    });

    it('does not swap when the screen was used while the other windows were being asked', async () => {
      // A outra janela responde "livre", mas enquanto a pergunta corre a pessoa toca na tela.
      stops.push(
        answerTabBusyQueries(
          window,
          () => {
            window.dispatchEvent(new Event('pointerdown'));
            return false;
          },
          'tab-b',
        ),
      );
      stubReload();
      const { waiting } = setup({ legacy: false });
      waiting.windows = 2;
      stubLocks(2);
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
    });
  });

  describe('the app torn down in the middle of a swap', () => {
    it('does not reload, nor mark the storage of, the page that is open when the abandoned wait expires', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      Object.defineProperty(window, 'fetch', {
        value: vi.fn().mockResolvedValue({ ok: false }),
        configurable: true,
      });
      const reload = stubReload();
      const abandoned = setup({ legacy: false });
      await vi.advanceTimersByTimeAsync(100);
      expect(abandoned.waiting.skips).toHaveBeenCalledTimes(1);
      TestBed.resetTestingModule();
      sessionStorage.clear();

      // Another app instance, with another worker in control: the abandoned swap must not take it for its own new worker.
      setup({ legacy: false, waiting: false });
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(reload).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(UPDATE_REFRESHING_KEY)).toBeNull();
    });
  });

  describe('o segundo deploy dentro da guarda de laço (sem aviso)', () => {
    /** A janela acabou de recarregar por um deploy anterior (a marca da guarda vive no `sessionStorage`, que atravessa a recarga). */
    async function afterFirstReload() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      sessionStorage.setItem(LAST_RELOAD_KEY, String(Date.now()));
      const made = setup({ legacy: false, waiting: false });
      await vi.advanceTimersByTimeAsync(0);
      const reload = stubReload();
      return { ...made, reload };
    }

    it('reloads the window the guard held once the guard window has passed', async () => {
      const { container, reload, service } = await afterFirstReload();
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      // Dentro da janela: nada de laço, e sem aviso à vista.
      expect(reload).not.toHaveBeenCalled();
      expect(service.noticeVisible()).toBe(false);

      await vi.advanceTimersByTimeAsync(AUTO_RECOVERY_GUARD_MS + 1_000);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('does not reload on a navigation inside the guard window', async () => {
      const { container, reload } = await afterFirstReload();
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      navigate();
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).not.toHaveBeenCalled();
    });

    it('still recovers at once from a missing screen chunk while it waits for the guard', async () => {
      const { container, reload, service } = await afterFirstReload();
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).not.toHaveBeenCalled();

      expect(service.recoverFromStaleShell()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps waiting for the guard when a third deploy takes over inside the same window', async () => {
      const { container, reload } = await afterFirstReload();
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      navigate();
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(AUTO_RECOVERY_GUARD_MS + 1_000);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads by itself once the work that held it after the guard ends, with no navigation', async () => {
      const { container, reload, unsaved } = await afterFirstReload();
      let working = true;
      unsaved.register(() => working, 'secret');
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(AUTO_RECOVERY_GUARD_MS + 1_000);
      expect(reload).not.toHaveBeenCalled();
      working = false;
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps waiting after the guard while the page has work in progress', async () => {
      const { container, reload, unsaved } = await afterFirstReload();
      let working = true;
      unsaved.register(() => working, 'secret');
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(AUTO_RECOVERY_GUARD_MS + 1_000);
      expect(reload).not.toHaveBeenCalled();
      working = false;
      navigate();
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });

  /**
   * A abertura pela rede traz a página já na versão do worker que espera (ela roda sob o worker antigo até a troca): quando o
   * worker novo assume, recarregar só repetiria a mesma página.
   */
  describe('a página que já abriu na versão nova', () => {
    let script: HTMLScriptElement;

    beforeEach(() => {
      // Os scripts de módulo do HTML são lidos quando o serviço nasce: entram antes do `setup`.
      script = document.createElement('script');
      script.type = 'module';
      script.src = '/main-NEW12345.js';
      document.head.append(script);
    });

    afterEach(() => script.remove());

    async function swapUntouched(servesShell: boolean | null) {
      const made = await booted();
      const reload = stubReload();
      made.waiting.servesShell = servesShell;
      navigate();
      await settle();
      expect(made.waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      made.container.controller = made.waiting;
      await takeOver(made.container);
      return { ...made, reload };
    }

    it('swaps the worker without a second reload when the new worker serves this page', async () => {
      const { reload, waiting, service } = await swapUntouched(true);
      expect(waiting.shellAsked).toHaveBeenCalledWith({
        type: 'SERVES_SHELL',
        scripts: ['/main-NEW12345.js'],
      });
      expect(reload).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(false);
      expect(service.showSkeleton()).toBe(false);
      expect(service.mandatoryReload()).toBe(false);
    });

    it('still reloads once when the new worker is another version', async () => {
      const { reload } = await swapUntouched(false);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads once when the new worker does not answer in time (an older worker that does not know the question)', async () => {
      vi.useFakeTimers();
      const made = setup();
      await vi.advanceTimersByTimeAsync(0);
      navigate();
      await vi.advanceTimersByTimeAsync(0);
      const reload = stubReload();
      navigate();
      await vi.advanceTimersByTimeAsync(0);
      expect(made.waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      made.container.controller = made.waiting;
      made.container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(SHELL_QUERY_TIMEOUT_MS - 1);
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads through the fallback when the worker that did not take over does not say it serves this page', async () => {
      vi.useFakeTimers();
      const made = setup();
      await vi.advanceTimersByTimeAsync(0);
      navigate();
      await vi.advanceTimersByTimeAsync(0);
      const reload = stubReload();
      Object.defineProperty(window, 'fetch', {
        value: vi.fn().mockResolvedValue({ ok: true }),
        configurable: true,
      });
      navigate();
      await vi.advanceTimersByTimeAsync(ACTIVATE_WAIT_OVER_MS);
      expect(made.waiting.shellAsked).toHaveBeenCalledTimes(1);
      expect(made.registration.unregister).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });

  describe('a página aberta mais velha que a do servidor', () => {
    let script: HTMLScriptElement;

    beforeEach(() => {
      script = document.createElement('script');
      script.type = 'module';
      script.src = '/main-OLD12345.js';
      document.head.append(script);
    });

    afterEach(() => script.remove());

    /** O app aberto antes do deploy, sem worker novo; `served` é o script da página que o servidor entrega na volta. */
    async function comeBack(served: string, meanwhile?: (unsaved: UnsavedWork) => void) {
      const page = (name: string) =>
        new Response(`<script src="${name}" type="module"></script>`, { status: 200 });
      let answer = () => page('main-OLD12345.js');
      const fetchSpy = vi.fn().mockImplementation(async () => answer());
      Object.defineProperty(window, 'fetch', { value: fetchSpy, configurable: true });
      const { unsaved } = setup({ waiting: false, legacy: false });
      await settle();
      const reload = stubReload();
      answer = () => page(served);
      document.dispatchEvent(new Event('visibilitychange'));
      meanwhile?.(unsaved);
      await settle();
      return { reload, fetchSpy };
    }

    it('reloads on return to the app, before any new worker is installed', async () => {
      const { reload } = await comeBack('main-NEW12345.js');
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('stays when the server still delivers the same page', async () => {
      const { reload, fetchSpy } = await comeBack('main-OLD12345.js');
      expect(fetchSpy).toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    });

    it('reloads even while the person touches the screen', async () => {
      const { reload } = await comeBack('main-NEW12345.js', () =>
        window.dispatchEvent(new Event('pointerdown')),
      );
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('stays while there is work in progress', async () => {
      const { reload } = await comeBack('main-NEW12345.js', (unsaved) =>
        unsaved.register(() => true),
      );
      expect(reload).not.toHaveBeenCalled();
    });

    it('does not reload twice inside the guard window', async () => {
      sessionStorage.setItem(LAST_RELOAD_KEY, String(Date.now()));
      const { reload } = await comeBack('main-NEW12345.js');
      expect(reload).not.toHaveBeenCalled();
    });
  });

  /**
   * One opening of the app is one window life or several in a row, when it reloads: the marks in `sessionStorage` cross the
   * reload. `open` starts a life with the entry script the page was served with.
   */
  describe('at most one reload per opening', () => {
    let restoreChannel: () => void;
    let script: HTMLScriptElement | undefined;
    let reload: ReturnType<typeof stubReload>;

    beforeEach(() => {
      restoreChannel = installFakeBroadcastChannel();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      reload = stubReload();
    });

    afterEach(() => {
      script?.remove();
      restoreChannel();
    });

    /** `served`: the entry script the server delivers now; `null`: there is no network. */
    async function open(page: string, served: string | null, waiting: boolean) {
      TestBed.resetTestingModule();
      script?.remove();
      script = document.createElement('script');
      script.type = 'module';
      script.src = `/${page}`;
      document.head.append(script);
      Object.defineProperty(window, 'fetch', {
        value: vi.fn().mockImplementation(async () => {
          if (served === null) throw new TypeError('offline');
          return new Response(`<script src="${served}" type="module"></script>`, { status: 200 });
        }),
        configurable: true,
      });
      const made = setup({ legacy: false, waiting });
      made.waiting.servesShell = page === served;
      // The page the reload brings starts covered: its first content ends the opening.
      made.service.markContentReady();
      await vi.advanceTimersByTimeAsync(0);
      return made;
    }

    /** The browser hands the open window over to `worker`. */
    async function handOver(made: Awaited<ReturnType<typeof open>>, worker: FakeWorker) {
      made.registration.waiting = null;
      made.container.controller = worker;
      made.container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
    }

    it('does not reload again for the new worker when a slow network brought the old page back', async () => {
      await open('main-OLD12345.js', 'main-NEW12345.js', false);
      expect(reload).toHaveBeenCalledTimes(1);

      // The reload got the stored page again, and the new worker is ready by now.
      const made = await open('main-OLD12345.js', 'main-NEW12345.js', true);
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS / 2);
      expect(made.waiting.skips).not.toHaveBeenCalled();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(made.service.noticeVisible()).toBe(false);

      // Later, with the app in use, the version comes in by itself at a safe moment.
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS / 2 + AUTO_APPLY_RETRY_MS * 2);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      await handOver(made, made.waiting);
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it('lets the new worker in at once, without a reload, when the page it reloaded to is already its version', async () => {
      await open('main-OLD12345.js', 'main-NEW12345.js', false);
      const made = await open('main-NEW12345.js', 'main-NEW12345.js', true);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      await handOver(made, made.waiting);
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS * 2);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps the page it reloaded to when the new worker of its version does not take over in time', async () => {
      await open('main-OLD12345.js', 'main-NEW12345.js', false);
      expect(reload).toHaveBeenCalledTimes(1);

      const made = await open('main-NEW12345.js', 'main-NEW12345.js', true);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(ACTIVATE_WAIT_OVER_MS);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(made.registration.unregister).not.toHaveBeenCalled();
      expect(made.service.updateReady()).toBe(false);
      expect(made.service.updateError()).toBe(false);
      expect(made.service.showSkeleton()).toBe(false);

      // The worker takes over when it can, still with no reload.
      await handOver(made, made.waiting);
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS * 2);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['reloads an old page', 'main-OLD12345.js', 1],
      ['keeps a page that is already of the new version', 'main-NEW12345.js', 0],
    ])(
      '%s when the person taps and the new worker does not take over in time',
      async (_label, page, reloads) => {
        // Inside the guard window nothing swaps by itself: the request comes from the tap.
        sessionStorage.setItem(AUTO_APPLY_KEY, String(Date.now()));
        const made = await open(page, page, true);
        made.waiting.servesShell = page === 'main-NEW12345.js';
        expect(made.waiting.skips).not.toHaveBeenCalled();
        void made.service.applyUpdate();
        await vi.advanceTimersByTimeAsync(ACTIVATE_WAIT_OVER_MS);
        expect(made.waiting.skips).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledTimes(reloads);
        expect(made.registration.unregister).toHaveBeenCalledTimes(reloads);
        expect(made.service.updateError()).toBe(false);
      },
    );

    it('does not reload on return to the app right after the swap already reloaded it', async () => {
      const first = await open('main-OLD12345.js', null, true);
      first.waiting.servesShell = false;
      await handOver(first, first.waiting);
      expect(reload).toHaveBeenCalledTimes(1);

      // Another version went out meanwhile: it waits, instead of a second reload in a row.
      await open('main-NEW12345.js', 'main-NEXT1234.js', false);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it('waits when another window swaps the worker right after this one reloaded on entry', async () => {
      await open('main-OLD12345.js', 'main-NEW12345.js', false);
      expect(reload).toHaveBeenCalledTimes(1);

      const made = await open('main-OLD12345.js', 'main-NEW12345.js', false);
      await handOver(made, made.waiting);
      expect(reload).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(AUTO_RECOVERY_GUARD_MS + 1_000);
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['idle', () => undefined],
      ['in use', () => window.dispatchEvent(new Event('pointerdown'))],
    ])(
      'keeps a window %s on the version another window activated, with no reload',
      async (_label, use) => {
        const made = await open('main-NEW12345.js', 'main-NEW12345.js', false);
        use();
        await handOver(made, made.waiting);
        expect(made.waiting.shellAsked).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS);
        expect(reload).not.toHaveBeenCalled();
        expect(made.service.updateReady()).toBe(false);
      },
    );

    it('reloads the window once when another window activated a different version', async () => {
      const made = await open('main-OLD12345.js', null, false);
      made.waiting.servesShell = false;
      await handOver(made, made.waiting);
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('stays as it is with no network, and updates once when the network is back', async () => {
      const made = await open('main-OLD12345.js', null, false);
      made.registration.update.mockRejectedValue(new TypeError('offline'));
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS);
      expect(reload).not.toHaveBeenCalled();
      expect(made.service.noticeVisible()).toBe(false);

      made.registration.update.mockImplementation(async () => {
        made.registration.waiting = made.waiting;
        made.registration.installing = made.waiting;
        made.registration.dispatchEvent(new Event('updatefound'));
      });
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      made.waiting.servesShell = false;
      await handOver(made, made.waiting);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('repeats an update that keeps failing quietly: at most once per guard window, with no reload and no notice', async () => {
      const made = await open('main-OLD12345.js', null, true);
      made.waiting.windows = 2;
      stubLocks(2);
      const cycles = 4;
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS * cycles);
      expect(made.waiting.skips.mock.calls.length).toBeGreaterThan(1);
      expect(made.waiting.skips.mock.calls.length).toBeLessThanOrEqual(cycles);
      expect(reload).not.toHaveBeenCalled();
      expect(made.service.noticeVisible()).toBe(false);
      expect(made.service.showSkeleton()).toBe(false);
    });

    it('comes back to the same address after an update that arrived in use', async () => {
      const assign = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({
        ...window.location,
        pathname: '/treino/hoje',
        search: '?dia=2',
        hash: '',
        href: 'http://localhost/treino/hoje?dia=2',
        reload,
        assign,
      } as Location);
      const made = await open('main-OLD12345.js', null, true);
      made.waiting.servesShell = false;
      await handOver(made, made.waiting);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(assign).not.toHaveBeenCalled();
    });
  });

  describe('a busca de versão nova', () => {
    it('searches right at entry when a worker was already active, so a deploy is found on this open', async () => {
      const { registration } = setup({ waiting: false, active: true });
      await flush();
      expect(registration.update).toHaveBeenCalledTimes(1);
    });

    it('does not search again at entry on the very first install (the registration already fetched the worker)', async () => {
      const { registration } = setup({ waiting: false, controller: null });
      await flush();
      expect(registration.update).not.toHaveBeenCalled();
    });

    /** Os temporizadores falsos entram antes do serviço: é ele quem arma o intervalo. */
    async function pollingSetup() {
      vi.useFakeTimers();
      const made = setup({ waiting: false });
      await vi.advanceTimersByTimeAsync(0);
      made.registration.update.mockClear();
      return made;
    }

    it('repeats while the tab is in the foreground, so a tab left open all day still finds the new version', async () => {
      const { registration } = await pollingSetup();
      await vi.advanceTimersByTimeAsync(UPDATE_POLL_MS);
      expect(registration.update).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(UPDATE_POLL_MS);
      expect(registration.update).toHaveBeenCalledTimes(2);
    });

    it('repeats a failed search shortly instead of waiting for the minimum interval', async () => {
      const { registration } = await pollingSetup();
      registration.update.mockRejectedValueOnce(new TypeError('network'));
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(registration.update).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_RETRY_MS);
      expect(registration.update).toHaveBeenCalledTimes(2);
    });

    it('skips the search while the tab is hidden', async () => {
      const { registration } = await pollingSetup();
      visibility('hidden');
      await vi.advanceTimersByTimeAsync(UPDATE_POLL_MS);
      expect(registration.update).not.toHaveBeenCalled();
    });

    it('stops searching when the app is torn down', async () => {
      const { registration } = await pollingSetup();
      TestBed.resetTestingModule();
      await vi.advanceTimersByTimeAsync(UPDATE_POLL_MS * 2);
      expect(registration.update).not.toHaveBeenCalled();
    });
  });

  describe('o aviso quando a navegação não acontece', () => {
    it('says the new version waits when only a session or the queue is in use (nothing to save)', async () => {
      const { service, unsaved } = setup({ waiting: false });
      await flush();
      stubReload();
      let inUse = true;
      unsaved.register(() => inUse, 'session');

      // Um pedaço de código que sumiu com o treino aberto: a recarga espera e o aviso diz por quê.
      expect(service.recoverFromStaleShell('/treino/hoje')).toBe(true);
      await settle();
      expect(service.updateReady()).toBe(true);
      expect(service.navigationHeld()).toBe(true);
      expect(service.navigationBlocked()).toBe(false);

      // O toque não pergunta nada por causa do treino: ele fica gravado no aparelho.
      expect(unsaved.needsConfirmation()).toBe(false);

      inUse = false;
      navigate();
      await settle();
      expect(service.navigationHeld()).toBe(false);
    });

    it.each(['secret', 'live'] as const)(
      'holds the reload, with no notice, while %s work is on screen (automatic default)',
      async (reason) => {
        const { service, unsaved } = setup({ waiting: false, legacy: false });
        await flush();
        const reload = stubReload();
        unsaved.register(() => true, reason);
        expect(service.recoverFromStaleShell('/ajustes')).toBe(true);
        await settle();
        expect(service.navigationHeld()).toBe(true);
        expect(service.navigationBlocked()).toBe(false);
        expect(service.noticeVisible()).toBe(false);
        expect(reload).not.toHaveBeenCalled();
      },
    );

    it('shows no notice for a navigation held by a dirty editor either (automatic default)', async () => {
      const { service, unsaved } = setup({ waiting: false, legacy: false });
      await flush();
      unsaved.register(() => true);
      expect(service.recoverFromStaleShell('/ajustes')).toBe(true);
      await settle();
      expect(service.navigationBlocked()).toBe(true);
      expect(service.noticeVisible()).toBe(false);
    });

    it('shows no notice while work in progress holds a waiting worker, and swaps once it ends', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      stubReload();
      let working = true;
      const made = setup({ legacy: false });
      made.unsaved.register(() => working, 'live');
      await vi.advanceTimersByTimeAsync(0);
      expect(made.service.updateReady()).toBe(true);
      expect(made.service.noticeVisible()).toBe(false);

      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS + 100);
      expect(made.waiting.skips).not.toHaveBeenCalled();
      expect(made.service.noticeVisible()).toBe(false);

      working = false;
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      expect(made.service.noticeVisible()).toBe(false);
    });

    it('shows no notice when only the guard window holds the waiting worker, with nobody using the app', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      stubReload();
      sessionStorage.setItem(AUTO_APPLY_KEY, String(Date.now()));
      const made = setup({ legacy: false });
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 3);
      expect(made.waiting.skips).not.toHaveBeenCalled();
      expect(made.service.updateReady()).toBe(true);
      expect(made.service.noticeVisible()).toBe(false);
    });

    it.each([
      ['work in use', 'live'],
      ['a dirty editor', 'form'],
    ] as const)(
      'opens the held screen by itself once %s ends, with no new tap',
      async (_label, reason) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const { service, unsaved } = setup({ waiting: false, legacy: false });
        await vi.advanceTimersByTimeAsync(0);
        const assign = vi.fn();
        vi.spyOn(window, 'location', 'get').mockReturnValue({
          ...window.location,
          reload: vi.fn(),
          assign,
        } as Location);
        let working = true;
        unsaved.register(() => working, reason);
        expect(service.recoverFromStaleShell('/ajustes')).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(service.navigationHeld() || service.navigationBlocked()).toBe(true);

        // Enquanto o trabalho dura, nada recarrega; quando acaba, a tela pedida abre sozinha.
        await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 3);
        expect(assign).not.toHaveBeenCalled();
        working = false;
        await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
        expect(assign).toHaveBeenCalledTimes(1);
        expect(assign.mock.calls[0][0]).toContain('/ajustes');
      },
    );

    it('reloads in place instead of jumping to a screen tapped long ago once the work ends', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const { service, unsaved } = setup({ waiting: false, legacy: false });
      await vi.advanceTimersByTimeAsync(0);
      const assign = vi.fn();
      const reload = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({
        ...window.location,
        pathname: '/tv',
        search: '',
        hash: '',
        reload,
        assign,
      } as Location);
      let working = true;
      unsaved.register(() => working, 'live');
      expect(service.recoverFromStaleShell('/ajustes')).toBe(true);
      await vi.advanceTimersByTimeAsync(HELD_NAVIGATION_RESUME_MS);
      expect(assign).not.toHaveBeenCalled();
      working = false;
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
      expect(assign.mock.calls.flat()).not.toContain('/ajustes');
      expect(reload.mock.calls.length + assign.mock.calls.length).toBe(1);
    });

    it('keeps asking to save or discard when there is a dirty editor, not the held notice', async () => {
      const { service, unsaved } = setup({ waiting: false });
      await flush();
      unsaved.register(() => true);
      expect(service.recoverFromStaleShell('/treino/hoje')).toBe(true);
      await settle();
      expect(service.navigationBlocked()).toBe(true);
      expect(service.navigationHeld()).toBe(false);
    });
  });
});

describe('PwaUpdateService: troca automática com a aba à vista', () => {
  let restoreMessageChannel: () => void;

  beforeEach(() => {
    restoreMessageChannel = installFakeMessageChannel();
    vi.useFakeTimers();
  });

  afterEach(() => {
    restoreMessageChannel();
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
    Reflect.deleteProperty(window, 'caches');
    Reflect.deleteProperty(window.navigator, 'locks');
    sessionStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function boot(homeOnly = false, url = '/') {
    const registration = new FakeRegistration();
    const waiting = new FakeWorker();
    registration.waiting = waiting;
    const container = Object.assign(new EventTarget(), {
      controller: {},
      register: vi.fn().mockResolvedValue(registration),
    });
    Object.defineProperty(window.navigator, 'serviceWorker', {
      value: container,
      configurable: true,
    });
    Object.defineProperty(window.navigator, 'locks', {
      value: {
        request: vi.fn().mockResolvedValue(undefined),
        query: vi.fn().mockResolvedValue({ held: [{ name: TAB_LOCK_NAME }], pending: [] }),
      },
      configurable: true,
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: PWA_ENABLED, useValue: true },
        { provide: AUTO_APPLY_HOME_ONLY, useValue: homeOnly },
        ...LEGACY_RULES,
      ],
    });
    vi.spyOn(TestBed.inject(Router), 'url', 'get').mockReturnValue(url);
    const service = TestBed.inject(PwaUpdateService);
    service.start();
    return { waiting, service, unsaved: TestBed.inject(UnsavedWork) };
  }

  it('swaps by itself while the app stays visible on one screen and nothing is being written', async () => {
    const { waiting } = boot();
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting.skips).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);
    expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('waits while an editor is dirty and swaps once it is clean', async () => {
    const { waiting, unsaved } = boot();
    let dirty = true;
    unsaved.register(() => dirty);
    await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 3);
    expect(waiting.skips).not.toHaveBeenCalled();
    dirty = false;
    await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
    expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('waits while the person is tapping or scrolling the visible screen and swaps once it has been idle', async () => {
    const { waiting } = boot();
    // Toques e rolagem a cada 2 s (o controle remoto em uso entre um comando e outro): nada em voo, mas a tela está em uso.
    for (let elapsed = 0; elapsed < AUTO_APPLY_IDLE_MS * 2; elapsed += 2_000) {
      window.dispatchEvent(new Event(elapsed % 4_000 === 0 ? 'pointerdown' : 'scroll'));
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(waiting.skips).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS + AUTO_APPLY_RETRY_MS);
    expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('swaps on a hidden tab right after a tap: nobody sees the reload', async () => {
    const { waiting } = boot();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event('pointerdown'));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);
    expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('does not pile up a teardown per retry while a held worker waits', async () => {
    const { unsaved } = boot();
    unsaved.register(() => true);
    const teardowns = vi.spyOn(TestBed.inject(DestroyRef), 'onDestroy');
    await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS);
    const afterFirst = teardowns.mock.calls.length;
    await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 20);
    expect(teardowns.mock.calls.length).toBe(afterFirst);
  });

  it('with the home-only option, holds the swap away from the home screen', async () => {
    const { waiting } = boot(true, '/treino/hoje');
    await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 4);
    expect(waiting.skips).not.toHaveBeenCalled();
  });

  it('with the home-only option, swaps on the home screen', async () => {
    const { waiting } = boot(true, '/?x=1');
    await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
    expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('checks for a new version every minute by default', () => {
    expect(UPDATE_POLL_MS).toBe(60_000);
  });

  it('answers busy to an automatic swap from another window while this visible window is in use, and free once idle or hidden', async () => {
    const restoreChannel = installFakeBroadcastChannel();
    try {
      // Fora da tela inicial com a opção só-na-inicial: esta janela não troca sozinha, só responde.
      boot(true, '/tv');
      await vi.advanceTimersByTimeAsync(0);
      // Um botão do controle remoto, sem comando em voo: nada a salvar, mas a pessoa está usando esta janela.
      window.dispatchEvent(new Event('pointerdown'));
      const inUse = askOtherTabsInUse(window, 1, OTHER_TABS_ANSWER_TIMEOUT_MS, 'tab-hidden');
      await vi.advanceTimersByTimeAsync(0);
      expect(await inUse).toBe(true);

      await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS);
      const idle = askOtherTabsInUse(window, 1, OTHER_TABS_ANSWER_TIMEOUT_MS, 'tab-hidden');
      await vi.advanceTimersByTimeAsync(0);
      expect(await idle).toBe(false);

      window.dispatchEvent(new Event('keydown'));
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      const hidden = askOtherTabsInUse(window, 1, OTHER_TABS_ANSWER_TIMEOUT_MS, 'tab-hidden');
      await vi.advanceTimersByTimeAsync(0);
      expect(await hidden).toBe(false);
    } finally {
      restoreChannel();
    }
  });
});
