import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { QUEUE_RUNTIME } from '../../../core/offline-queue/queue-ports';
import {
  addDays,
  civilDateOf,
  dateKey,
  deviceTimeZone,
  startOfDay,
} from '../domain/progress/calendar';

/**
 * O dia de hoje do aparelho como sinal, para a tela aberta não ficar em ontem. Muda à meia-noite local, com a tela
 * visível, e na volta do segundo plano (o app instalado volta sem recarregar), como a aba Hoje faz. Fica no injetor da
 * tela: abrir a tela lê o relógio de novo, e o temporizador e os avisos somem com ela.
 */
@Injectable()
export class CurrentDay {
  private readonly runtime = inject(QUEUE_RUNTIME);
  private readonly doc = inject(DOCUMENT);
  private readonly _today = signal(dateKey(this.runtime.now(), deviceTimeZone()));
  /** O temporizador da próxima meia-noite local; um só por vez. */
  private timer: unknown;

  /** O dia de hoje do aparelho, `AAAA-MM-DD`. */
  readonly today = this._today.asReadonly();

  constructor() {
    const refresh = () => this.refresh();
    const win = this.doc.defaultView;
    this.doc.addEventListener('visibilitychange', refresh);
    win?.addEventListener('focus', refresh);
    win?.addEventListener('pageshow', refresh);
    inject(DestroyRef).onDestroy(() => {
      this.doc.removeEventListener('visibilitychange', refresh);
      win?.removeEventListener('focus', refresh);
      win?.removeEventListener('pageshow', refresh);
      this.runtime.clearTimeout(this.timer);
    });
    this.schedule();
  }

  /** Rearma a virada no fuso atual; o dia só muda com a tela visível. */
  private refresh(): void {
    this.schedule();
    if (this.doc.visibilityState === 'hidden') return;
    this._today.set(dateKey(this.runtime.now(), deviceTimeZone()));
  }

  private schedule(): void {
    this.runtime.clearTimeout(this.timer);
    const now = this.runtime.now();
    const zone = deviceTimeZone();
    const tomorrow = addDays(civilDateOf(now, zone), 1);
    this.timer = this.runtime.setTimeout(
      () => this.refresh(),
      Math.max(1, startOfDay(tomorrow, zone) - now),
    );
  }
}
