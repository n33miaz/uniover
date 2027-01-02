import { vi } from 'vitest';
import { SHOW_UPDATE_NOTICE } from './pwa-update.service';

/** O caminho do toque no aviso; o padrão (sem aviso, troca sozinha) está em `pwa-update.auto-apply-default.spec.ts`. */
export const TAP_RULES = [{ provide: SHOW_UPDATE_NOTICE, useValue: true }];

export class FakeWorker extends EventTarget {
  state = 'installing';
  postMessage = vi.fn();
}

export class FakeRegistration extends EventTarget {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  update = vi.fn().mockResolvedValue(undefined);
  unregister = vi.fn().mockResolvedValue(true);
}

export function stubServiceWorker(registration: FakeRegistration, controller: object | null) {
  const container = Object.assign(new EventTarget(), {
    controller,
    register: vi.fn().mockResolvedValue(registration),
  });
  Object.defineProperty(window.navigator, 'serviceWorker', {
    value: container,
    configurable: true,
  });
  return container;
}

export const flush = () => new Promise((resolve) => setTimeout(resolve));
