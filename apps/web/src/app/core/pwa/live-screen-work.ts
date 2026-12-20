import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { UnsavedWork } from './unsaved-work';

/**
 * Campos de texto: o que a pessoa digita neles se perde numa recarga. As caixas de busca e de filtro (`type="search"`,
 * `role="searchbox"`) ficam de fora: refazer uma busca não é trabalho perdido, e uma busca esquecida na tela seguraria a
 * versão nova para sempre.
 */
const TEXT_FIELD =
  'textarea, input:not([type]):not([role="searchbox"]), input[type="text"]:not([role="searchbox"]), input[type="email"], input[type="password"], input[type="tel"], input[type="url"], input[type="number"], input[type="date"], input[type="time"], input[type="datetime-local"], input[type="month"], input[type="week"]';
/** Campos de arquivo: o arquivo ou a foto escolhida (e ainda não enviada) se perde numa recarga. */
const FILE_FIELD = 'input[type="file"]';
/** Regiões editáveis (editores de texto rico): o texto delas também se perde numa recarga. */
const EDITABLE_REGION = '[contenteditable]:not([contenteditable="false"])';
/** Listas de escolha: uma escolha feita pela pessoa e ainda na tela se perderia numa recarga. */
const CHOICE_FIELD = 'select';
const EDITED_FIELD = `${TEXT_FIELD}, ${FILE_FIELD}, ${EDITABLE_REGION}, ${CHOICE_FIELD}`;
/**
 * Campos cujo conteúdo já está guardado em outro lugar e que a tela registra por conta própria (o teclado da TV espelha o
 * campo da TV): a rede de segurança não os conta. Também ficam de fora, marcados assim, os controles que só filtram ou navegam
 * (o dia do diário alimentar, os ajustes da medição de tela do PC): como uma busca, ficam na tela e segurariam a versão nova
 * para sempre. Todo campo fora de um `<form>` precisa dessa marca ou de um motivo na lista de `live-screen-work.guard.spec.ts`.
 * Um formulário que, salvo, mantém o valor no campo (o nome do perfil, os ajustes do sistema) também leva a marca: a tela
 * dele diz no `UnsavedWork` quando o valor difere do salvo.
 */
const OPTED_OUT = '[data-live-work="off"]';

/** O que o campo guarda agora: o texto, o nome dos arquivos escolhidos ou, numa lista, a escolha. */
function snapshot(element: Element): string {
  if (element.matches(FILE_FIELD)) {
    const files = (element as HTMLInputElement).files;
    return files ? Array.from(files, (file) => file.name).join('\n') : '';
  }
  if (element.matches(`${TEXT_FIELD}, ${CHOICE_FIELD}`)) return (element as HTMLInputElement).value;
  return element.textContent ?? '';
}

/**
 * Folhas e diálogos nativos abertos (o aviso de versão nova não é um `<dialog>`): a recarga fecharia o que a pessoa está
 * decidindo ou lendo. Um diálogo cujo conteúdo se registra por conta própria (marcado com `data-live-work="off"`, como o
 * painel do teclado da TV) não conta: quem diz se há trabalho nele é a própria tela.
 */
const OPEN_DIALOG = 'dialog[open]';

/**
 * Rede de segurança no nível do documento, para as telas que não se registram no `UnsavedWork`: enquanto uma caixa de diálogo
 * está aberta, ou um campo foi editado pela pessoa, ainda está na tela e difere do que guardava antes da edição, o
 * `UnsavedWork` conta uso ao vivo (`live`) e nenhuma recarga automática nem volta à tela inicial do módulo passa por cima. O
 * valor de partida fica só na memória desta aba, para comparar: o que a pessoa digitou não sai do campo.
 */
@Injectable({ providedIn: 'root' })
export class LiveScreenWork {
  private readonly doc = inject(DOCUMENT);
  private readonly unsaved = inject(UnsavedWork);
  private readonly destroyRef = inject(DestroyRef);
  /** Cada campo editado e o que ele guardava antes da primeira edição (`null`: não se viu o campo antes da edição). */
  private readonly edited = new Map<Element, string | null>();
  /** O que cada campo guardava quando a pessoa entrou nele (o foco vem antes da edição). */
  private readonly before = new WeakMap<Element, string>();
  private started = false;

  start(): void {
    const doc = this.doc;
    if (this.started || !doc.defaultView) return;
    this.started = true;
    const field = (event: Event): Element | null => {
      const target = event.target as Element | null;
      if (!target?.matches?.(EDITED_FIELD) || target.closest(OPTED_OUT)) return null;
      return target;
    };
    // O valor de partida: um campo que já vinha preenchido e a pessoa esvaziou também é trabalho.
    const onEnter = (event: Event) => {
      const target = field(event);
      if (target && !this.edited.has(target)) this.before.set(target, snapshot(target));
    };
    const onInput = (event: Event) => {
      const target = field(event);
      if (!target || this.edited.has(target)) return;
      this.forgetDisconnected();
      this.edited.set(target, this.before.get(target) ?? null);
    };
    // Um envio não muda o valor de partida: daqui não se sabe se a tela aceitou o texto. Recusado, o texto fica para
    // corrigir e segue valendo; aceito e limpo, o campo volta ao que guardava e deixa de contar. Uma tela que salva e
    // mantém o valor no campo marca o formulário com `data-live-work="off"` e registra o próprio estado no `UnsavedWork`.
    // `change` cobre as listas de escolha e os campos de arquivo, que nem sempre disparam `input`.
    doc.addEventListener('focusin', onEnter, true);
    doc.addEventListener('beforeinput', onEnter, true);
    doc.addEventListener('input', onInput, true);
    doc.addEventListener('change', onInput, true);
    const stop = this.unsaved.register(() => this.active(), 'live');
    this.destroyRef.onDestroy(() => {
      doc.removeEventListener('focusin', onEnter, true);
      doc.removeEventListener('beforeinput', onEnter, true);
      doc.removeEventListener('input', onInput, true);
      doc.removeEventListener('change', onInput, true);
      stop();
      this.edited.clear();
    });
  }

  /** Há uma caixa de diálogo aberta ou um campo editado ainda na tela com algo da pessoa. */
  active(): boolean {
    const doc = this.doc;
    for (const dialog of Array.from(doc.querySelectorAll(OPEN_DIALOG)))
      if (!dialog.querySelector(OPTED_OUT)) return true;
    this.forgetDisconnected();
    for (const [element, before] of this.edited) if (holdsWork(element, before)) return true;
    return false;
  }

  /** Os campos que saíram da página não guardam mais nada: saem do mapa a cada edição nova, não só nas conferências. */
  private forgetDisconnected(): void {
    for (const element of this.edited.keys()) if (!element.isConnected) this.edited.delete(element);
  }
}

/**
 * O campo editado ainda guarda algo da pessoa: o conteúdo difere do que havia antes da edição. Sem esse valor de partida, conta
 * o que sobrou no campo (texto, arquivo) e, numa lista, a escolha feita.
 */
function holdsWork(element: Element, before: string | null): boolean {
  if (before !== null) return snapshot(element) !== before;
  return element.matches(CHOICE_FIELD) || snapshot(element) !== '';
}
