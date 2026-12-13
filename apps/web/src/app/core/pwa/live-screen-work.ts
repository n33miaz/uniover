import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { UnsavedWork } from './unsaved-work';

/** Campos de texto: o que a pessoa digita neles se perde numa recarga. */
const TEXT_FIELD =
  'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="password"], input[type="tel"], input[type="url"], input[type="number"]';
/** Folhas e diálogos nativos abertos (o aviso de versão nova não é um `<dialog>`): a recarga fecharia o que a pessoa está decidindo ou lendo. */
const OPEN_DIALOG = 'dialog[open]';

/**
 * Rede de segurança no nível do documento, para as telas que não se registram no `UnsavedWork`: enquanto uma caixa de diálogo
 * está aberta, ou um campo de texto foi editado pela pessoa e ainda está na tela, o `UnsavedWork` conta uso ao vivo (`live`) e
 * nenhuma recarga automática nem volta à tela inicial do módulo passa por cima. Nada é lido do valor dos campos além de
 * "foi editado": o que a pessoa digitou não sai do campo.
 */
@Injectable({ providedIn: 'root' })
export class LiveScreenWork {
  private readonly doc = inject(DOCUMENT);
  private readonly unsaved = inject(UnsavedWork);
  private readonly destroyRef = inject(DestroyRef);
  private readonly edited = new Set<Element>();
  private started = false;

  start(): void {
    const doc = this.doc;
    if (this.started || !doc.defaultView) return;
    this.started = true;
    const onInput = (event: Event) => {
      const target = event.target as Element | null;
      if (target?.matches?.(TEXT_FIELD)) this.edited.add(target);
    };
    doc.addEventListener('input', onInput, true);
    const stop = this.unsaved.register(() => this.active(), 'live');
    this.destroyRef.onDestroy(() => {
      doc.removeEventListener('input', onInput, true);
      stop();
      this.edited.clear();
    });
  }

  /** Há uma caixa de diálogo aberta ou um campo editado ainda na tela com texto. */
  active(): boolean {
    const doc = this.doc;
    if (doc.querySelector(OPEN_DIALOG)) return true;
    for (const element of this.edited) {
      if (!element.isConnected) this.edited.delete(element);
      else if ((element as HTMLInputElement).value !== '') return true;
    }
    return false;
  }
}
