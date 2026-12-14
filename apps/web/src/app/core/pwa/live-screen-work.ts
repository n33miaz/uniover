import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { UnsavedWork } from './unsaved-work';

/** Campos de texto: o que a pessoa digita neles se perde numa recarga. */
const TEXT_FIELD =
  'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="password"], input[type="tel"], input[type="url"], input[type="number"], input[type="date"], input[type="time"], input[type="datetime-local"], input[type="month"], input[type="week"]';
/** Regiões editáveis (editores de texto rico): o texto delas também se perde numa recarga. */
const EDITABLE_REGION = '[contenteditable]:not([contenteditable="false"])';
/** Listas de escolha: uma escolha feita pela pessoa e ainda na tela se perderia numa recarga. */
const CHOICE_FIELD = 'select';
const EDITED_FIELD = `${TEXT_FIELD}, ${EDITABLE_REGION}, ${CHOICE_FIELD}`;

/** O campo editado ainda guarda algo da pessoa: texto no campo ou na região editável; numa lista, a escolha feita. */
function holdsWork(element: Element): boolean {
  if (element.matches(CHOICE_FIELD)) return true;
  if (element.matches(TEXT_FIELD)) return (element as HTMLInputElement).value !== '';
  return (element.textContent ?? '') !== '';
}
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
      if (target?.matches?.(EDITED_FIELD)) this.edited.add(target);
    };
    // `change` cobre as listas de escolha em navegadores que não disparam `input` nelas.
    doc.addEventListener('input', onInput, true);
    doc.addEventListener('change', onInput, true);
    const stop = this.unsaved.register(() => this.active(), 'live');
    this.destroyRef.onDestroy(() => {
      doc.removeEventListener('input', onInput, true);
      doc.removeEventListener('change', onInput, true);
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
      else if (holdsWork(element)) return true;
    }
    return false;
  }
}
