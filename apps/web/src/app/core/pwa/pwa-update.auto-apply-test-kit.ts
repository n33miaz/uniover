import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, vi } from 'vitest';
import {
  PWA_ENABLED,
  PwaUpdateService,
  SHOW_UPDATE_NOTICE,
  TAB_LOCK_NAME,
} from './pwa-update.service';
import { installFakeMessageChannel } from './sw-clients-test-kit';
import { UnsavedWork } from './unsaved-work';

/**
 * A troca automática do worker novo: sem toque e sem esperar a pessoa parar, mas só num momento seguro (próxima navegação ou
 * aba indo para segundo plano) e nunca sobre trabalho em curso, aqui ou noutra aba.
 */
export class FakeWorker extends EventTarget {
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

export class FakeRegistration extends EventTarget {
  active: object | null = null;
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  update = vi.fn().mockResolvedValue(undefined);
  unregister = vi.fn().mockResolvedValue(true);
}

export const flush = () => new Promise((resolve) => setTimeout(resolve));
/** A troca decide em passos assíncronos (abas, escritas): deixa todos correrem. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await flush();
}

export function visibility(state: 'visible' | 'hidden'): void {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
}

export async function takeOver(container: EventTarget): Promise<void> {
  container.dispatchEvent(new Event('controllerchange'));
  await settle();
}

/** Fake message channel for each test, and the globals a test replaces put back after it. */
export function useAutoApplyFakes(): void {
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
}

export function stubLocks(held: number) {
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
export function setup(
  options: {
    waiting?: boolean;
    controller?: object | null;
    /** Um worker já ativo quando o registro resolve (o app já tinha sido aberto antes). */
    active?: boolean;
    /** `SHOW_UPDATE_NOTICE`: a versão nova entra pelo toque. */
    notice?: boolean;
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
      { provide: SHOW_UPDATE_NOTICE, useValue: options.notice ?? false },
    ],
  });
  const service = TestBed.inject(PwaUpdateService);
  service.start();
  return { registration, container, service, waiting, unsaved: TestBed.inject(UnsavedWork) };
}

export function navigate(): void {
  (TestBed.inject(Router).events as unknown as Subject<unknown>).next(
    new NavigationEnd(1, '/a', '/a'),
  );
}

export function stubReload() {
  const reload = vi.fn();
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
  return reload;
}
