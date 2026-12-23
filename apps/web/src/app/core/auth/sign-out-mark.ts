import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';

const KEY = 'uniover.sign-out-pending';

/**
 * Marca "a pessoa saiu e o servidor ainda não confirmou". Fica no `localStorage`: sobrevive à página fechada e vale para
 * todas as abas. Enquanto existe, este navegador não renova a sessão (ver `AuthService`). Some quando o servidor confirma
 * o fim ou quando alguém entra com uma credencial. Não diz quem saiu.
 */
@Injectable({ providedIn: 'root' })
export class SignOutMark {
  // Sem armazenamento (modo privado, bloqueado) a marca vive só na memória da página: vale enquanto ela existir.
  private memory = false;
  private readonly _pending = signal(this.isSet());

  /** Para a tela. Quem decide um pedido pergunta a `isSet`, que lê o armazenamento na hora. */
  readonly pending = this._pending.asReadonly();

  constructor() {
    const win = inject(DOCUMENT).defaultView;
    // Só as outras abas recebem este evento (`key` nulo: o armazenamento inteiro foi limpo).
    const onStorage = (event: StorageEvent) => {
      if (event.key === KEY || event.key === null) this._pending.set(this.isSet());
    };
    win?.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() => win?.removeEventListener('storage', onStorage));
  }

  isSet(): boolean {
    try {
      return globalThis.localStorage.getItem(KEY) !== null || this.memory;
    } catch {
      return this.memory;
    }
  }

  set(): void {
    try {
      globalThis.localStorage.setItem(KEY, '1');
    } catch {
      this.memory = true;
    }
    this._pending.set(true);
  }

  clear(): void {
    this.memory = false;
    try {
      globalThis.localStorage.removeItem(KEY);
    } catch {
      // nada a limpar
    }
    this._pending.set(false);
  }
}
