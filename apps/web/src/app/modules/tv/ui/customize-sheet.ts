import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  output,
  viewChild,
} from '@angular/core';
import { InstallHintRow } from '../../../core/pwa/install-hint-row';
import { TvAccess } from '../data/tv-access';
import { TvExtraKey } from '../data/tv-extras';
import {
  closeDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../../shared/ui/dialog-motion';
import {
  TV_NAME_MAX,
  TV_PAD_SPEEDS,
  TvButtonSize,
  TvPillLayout,
  TvPrefs,
  TvPrefsValue,
  TvStartPage,
} from '../data/tv-prefs';
import { TvRoundKeys } from '../data/tv-round-keys';
import { SessionState } from '../../../core/session/session-state';
import { leaveSheet } from './sheet-motion';

interface Choice<T extends string> {
  readonly value: T;
  readonly label: string;
}

/**
 * Folha "Personalizar": o apelido da TV, o tamanho dos botões, a disposição das pílulas de volume e canal, que grupos
 * de teclas aparecem, os botões extras da tela principal, a volta das sugestões de atalhos dispensadas, a vibração, as páginas do palco (teclado numérico e touchpad, desligadas de início e só deste aparelho), a página com
 * que o palco abre e a sensibilidade do touchpad (as duas últimas só com as páginas ligadas). Sobe de baixo como a de
 * desligar. Cada mudança vale na hora. O dono grava a base comum; a convidada guarda ajustes pessoais nesta TV.
 * Por isso não há "Aplicar", só "Concluir".
 */
@Component({
  selector: 'app-tv-customize-sheet',
  imports: [InstallHintRow],
  templateUrl: './customize-sheet.html',
  styleUrl: './customize-sheet.css',
})
export class CustomizeSheet {
  protected readonly prefs = inject(TvPrefs);
  protected readonly roundKeys = inject(TvRoundKeys);
  protected readonly isGuest = inject(SessionState).isGuest;
  private readonly access = inject(TvAccess);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly nameField = viewChild.required<ElementRef<HTMLInputElement>>('nameField');
  private readonly doneButton = viewChild.required<ElementRef<HTMLButtonElement>>('done');
  private opener: Element | null = null;

  readonly closed = output<void>();

  /** Sugestões de atalhos dispensadas que podem voltar: só para quem edita os atalhos, que é quem as vê. */
  protected readonly canRestoreSuggestions = computed(
    () => this.access.editShortcuts() && this.prefs.dismissedSuggestions().length > 0,
  );

  protected readonly nameMax = TV_NAME_MAX;
  /**
   * O campo nasce com o apelido de agora e depois só o teclado o muda: ligá-lo ao valor guardado (que é aparado)
   * comeria o espaço digitado no fim, e "TV da sala" nunca passaria de "TVda".
   */
  protected readonly initialName = this.prefs.name();

  protected readonly sizes: readonly Choice<TvButtonSize>[] = [
    { value: 'compact', label: $localize`:@@tv.custom.size.compact:Compacto` },
    { value: 'comfortable', label: $localize`:@@tv.custom.size.comfortable:Confortável` },
    { value: 'large', label: $localize`:@@tv.custom.size.large:Grande` },
  ];
  protected readonly layouts: readonly Choice<TvPillLayout>[] = [
    { value: 'sides', label: $localize`:@@tv.custom.layout.sides:Nas laterais` },
    { value: 'row', label: $localize`:@@tv.custom.layout.row:Em fileira, acima` },
  ];
  private readonly allPages: readonly Choice<TvStartPage>[] = [
    { value: 'directions', label: $localize`:@@tv.custom.page.directions:Direções` },
    { value: 'numbers', label: $localize`:@@tv.custom.page.numbers:Números` },
    { value: 'touchpad', label: $localize`:@@tv.custom.page.touchpad:Touchpad` },
    { value: 'last', label: $localize`:@@tv.custom.page.last:Última usada` },
  ];
  /** As escolhas da página inicial: só as páginas ligadas (as direções e "última usada" sempre). */
  protected readonly pages = computed(() =>
    this.allPages.filter(
      (page) =>
        (page.value !== 'numbers' || this.prefs.showNumbers()) &&
        (page.value !== 'touchpad' || this.prefs.showTouchpad()),
    ),
  );
  /** A página inicial marcada: uma página desligada abre nas direções, e é isso que a folha mostra. */
  protected readonly startPage = computed<TvStartPage>(() => {
    const start = this.prefs.startPage();
    return this.pages().some((page) => page.value === start) ? start : 'directions';
  });
  /** Os sete níveis da sensibilidade do touchpad, do 1 (mais lento) ao 7 (mais rápido); o 4 é o de sempre. */
  protected readonly speedLevels = TV_PAD_SPEEDS.length;
  protected readonly speedLevel = computed(() => TV_PAD_SPEEDS.indexOf(this.prefs.padSpeed()) + 1);
  protected readonly speedText = computed(() => {
    const level = this.speedLevel();
    return level === 4
      ? $localize`:@@tv.custom.speed.normal-level:Nível ${level}:level: de ${this.speedLevels}:total:, o normal`
      : $localize`:@@tv.custom.speed.level:Nível ${level}:level: de ${this.speedLevels}:total:`;
  });

  protected setSpeed(event: Event): void {
    const level = Number((event.target as HTMLInputElement).value);
    const speed = TV_PAD_SPEEDS[Math.min(TV_PAD_SPEEDS.length, Math.max(1, Math.round(level))) - 1];
    this.change({ padSpeed: speed });
  }

  constructor() {
    // A folha fechou com o apelido ainda esperando a digitação parar: ele vai agora.
    inject(DestroyRef).onDestroy(() => this.prefs.flush());
    afterNextRender(() => {
      // showModal prende o foco na folha (em "Concluir", para o teclado do aparelho não abrir sozinho), deixa o resto
      // inerte e trata o Esc.
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      // O fundo escurecido é o próprio <dialog>; só fecha se o toque começou e terminou fora da folha.
      onDialogBackdropClick(dialog, () => this.close());
    });
  }

  protected setName(text: string): void {
    this.prefs.set({ name: text });
  }

  /** O extra está na tela principal agora (escolhido, ou posto pela grade para fechar a última fileira). */
  protected isShown(extra: TvExtraKey): boolean {
    return this.roundKeys.shown().includes(extra);
  }

  /** Foi a pessoa que o escolheu (e não o preenchimento automático). */
  protected isChosen(extra: TvExtraKey): boolean {
    return this.roundKeys.chosen().includes(extra.key);
  }

  protected change(patch: Partial<TvPrefsValue>): void {
    this.prefs.set(patch);
  }

  protected restoreSuggestions(): void {
    this.prefs.set({ dismissedSuggestions: [] });
    // A linha some junto com o toque: o foco não pode se perder com ela.
    this.doneButton().nativeElement.focus();
  }

  protected restore(): void {
    this.prefs.reset();
    this.nameField().nativeElement.value = this.prefs.name();
    // O botão acabou de ficar desligado (já está no padrão): o foco não pode se perder junto com ele.
    this.doneButton().nativeElement.focus();
  }

  protected close(event?: Event): void {
    event?.preventDefault(); // quem tira a folha do DOM é a página; evita o fechamento duplo do navegador
    const dialog = this.dialog().nativeElement;
    leaveSheet(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }
}
