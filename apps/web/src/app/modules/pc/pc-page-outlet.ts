import { computed, signal } from '@angular/core';

/** What the page open on the outlet asks of the shell. Each page declares only the members it needs. */
export class PcPageOutlet {
  /** A aba aberta pede a altura toda (a do mouse); as outras crescem com o conteúdo. */
  readonly fill = signal(false);
  /** A aba aberta mostra agora um aviso próprio no mesmo lugar (o do mouse): um aviso por vez, o dela é o mais novo. */
  private readonly toastShown = signal<(() => boolean) | null>(null);
  readonly toast = computed(() => this.toastShown()?.() ?? false);
  /** The page or the sheet on show tells its own failures. */
  readonly tellsFailures = signal(false);
  /** The page on the outlet needs the switch on show (it has a sheet of its own open). */
  private readonly switchNeeded = signal<(() => boolean) | null>(null);
  readonly needsSwitch = computed(() => this.switchNeeded()?.() ?? false);
  private readonly pageTyping = signal<(() => boolean) | null>(null);
  readonly typing = computed(() => this.pageTyping()?.() ?? false);

  activate(page: object): void {
    this.fill.set('fillsScreen' in page && page.fillsScreen === true);
    this.tellsFailures.set('tellsFailures' in page && page.tellsFailures === true);
    const shown = 'toastShown' in page ? page.toastShown : null;
    this.toastShown.set(typeof shown === 'function' ? () => Boolean(shown()) : null);
    const needs = 'needsSwitch' in page ? page.needsSwitch : null;
    this.switchNeeded.set(typeof needs === 'function' ? () => Boolean(needs()) : null);
    const typing = 'typing' in page ? page.typing : null;
    this.pageTyping.set(typeof typing === 'function' ? () => Boolean(typing()) : null);
  }

  deactivate(): void {
    this.fill.set(false);
    this.toastShown.set(null);
    this.tellsFailures.set(false);
    this.switchNeeded.set(null);
    this.pageTyping.set(null);
  }
}
