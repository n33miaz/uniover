import { PcAvailability } from '../../../core/modules/pc-availability';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { PcInput } from '../data/pc-input';
import { PcPinned } from '../data/pc-pinned';
import { PcSharing } from '../data/pc-sharing';
import { parseSlideNumber } from '../data/pc-slides';
import {
  MAX_PINNED,
  SHORTCUTS,
  SHORTCUT_GROUPS,
  keysText,
  type PcShortcut,
  type ShortcutGroup,
} from '../data/pc-shortcuts';
import { PcStore } from '../data/pc-store';
import { PcSwitcher } from '../data/pc-switcher';
import { tick } from '../input/haptics';
import { PcFold } from './pc-fold';
import { PC_ICON_PATHS } from './pc-icon';
import { PcTile } from './pc-tile';
import { GROUP_ICON, shortcutIcon } from './shortcut-icons';
import { GROUP_LABEL, shortcutLabel } from './shortcut-labels';

interface Section {
  readonly id: ShortcutGroup;
  readonly title: string;
  readonly icon: string;
  readonly items: readonly PcShortcut[];
  readonly drag: boolean;
}

/** Entre um ladrilho e o seguinte, quando um grupo abre. */
const STAGGER_MS = 18;

let nextGrid = 0;

/**
 * A grade de atalhos: os fixados numa fileira no topo e o resto em grupos que abrem ao toque, um por vez (edição, janela,
 * sistema, navegador, vídeo, apresentação). Cada ladrilho tem o desenho e o que o atalho faz; a tecla só aparece na edição. Um
 * fixado sai do seu grupo (cada atalho aparece uma vez), menos na edição, em que os grupos ficam inteiros para nada mudar de
 * lugar ao tocar. Tocar manda o atalho (as teclas armadas valem para ele) e a grade continua como está: um segundo toque
 * encadeia. No modo de edição, tocar fixa ou solta o atalho, e nada é enviado. Bloquear é a ação de energia do PC (não a tecla
 * Win+L, que a injeção de entrada não faz de forma confiável). "Arrastar", em Janela, trava o botão esquerdo até soltar.
 */
@Component({
  selector: 'app-pc-shortcut-grid',
  imports: [NgTemplateOutlet, PcFold, PcTile],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (fixed().length > 0 || editing()) {
      <section class="group" [attr.aria-labelledby]="prefix + 'pinned'">
        <h3 class="title" [class.ui-visually-hidden]="!editing()" [id]="prefix + 'pinned'">
          {{ pinnedTitle }}
        </h3>
        <div class="cells pinned">
          @for (item of fixed(); track item.id) {
            <ng-container
              [ngTemplateOutlet]="tile"
              [ngTemplateOutletContext]="{ $implicit: item, variant: 'pinned' }"
            />
          }
        </div>
      </section>
    }
    @for (section of sections(); track section.id) {
      <app-pc-fold
        [attr.data-group]="section.id"
        [heading]="section.title"
        [icon]="section.icon"
        [count]="section.items.length + (section.drag ? 1 : 0)"
        [open]="open() === section.id"
        (toggled)="open.set(open() === section.id ? null : section.id)"
      >
        <ng-template>
          <div class="cells">
            @for (item of section.items; track item.id) {
              <ng-container
                [ngTemplateOutlet]="tile"
                [ngTemplateOutletContext]="{ $implicit: item, variant: 'plain', index: $index }"
              />
            }
            @if (section.drag) {
              <button
                type="button"
                class="cell drag ui-rise"
                app-pc-tile
                [icon]="dragIcon"
                [pressed]="store.dragging()"
                [pressHoldMs]="0"
                [style.animation-delay.ms]="section.items.length * STAGGER_MS"
                [disabled]="!store.canSend() && !store.dragging()"
                (click)="drag()"
                i18n="@@pc.pad.drag"
              >
                Arrastar
              </button>
            }
          </div>
        </ng-template>
      </app-pc-fold>
    }
    <ng-template #tile let-item let-variant="variant" let-index="index">
      <button
        type="button"
        class="cell"
        app-pc-tile
        [class.ui-rise]="variant === 'plain'"
        [style.animation-delay.ms]="variant === 'plain' ? index * STAGGER_MS : null"
        [variant]="variant"
        [icon]="icon(item)"
        [keys]="editing() ? keys(item) : ''"
        [pressed]="editing() ? pinned.isPinned(item.id) : null"
        [pressHoldMs]="editing() ? 0 : null"
        [attr.aria-expanded]="item.action.kind === 'goto-slide' ? gotoOpen() : null"
        [attr.data-shortcut]="item.id"
        [disabled]="!editing() && !store.canSend()"
        (click)="activate(item)"
      >
        {{ label(item) }}
      </button>
    </ng-template>
    @if (gotoOpen()) {
      <form class="goto" novalidate (submit)="goto($event, slide)">
        <label class="goto-label" for="{{ prefix }}slide" i18n="@@pc.sc.goto-label">
          Número do slide
        </label>
        <input
          #slide
          id="{{ prefix }}slide"
          class="goto-input"
          type="text"
          [attr.inputmode]="'numeric'"
          pattern="[0-9]*"
          maxlength="3"
          autocomplete="off"
        />
        <button type="submit" class="goto-go" [disabled]="!store.canSend()" i18n="@@pc.sc.goto-go">
          Ir
        </button>
      </form>
    }
    @if (note(); as message) {
      <p class="note" role="alert">{{ message }}</p>
    }
  `,
  styleUrls: ['./press-light.css', './shortcut-grid.css'],
})
export class PcShortcutGrid {
  private readonly pcStatus = inject(PcAvailability).status;
  protected readonly store = inject(PcStore);
  protected readonly pinned = inject(PcPinned);
  private readonly sharing = inject(PcSharing);
  private readonly input = inject(PcInput);
  protected readonly STAGGER_MS = STAGGER_MS;
  protected readonly pinnedTitle = GROUP_LABEL.pinned();
  protected readonly dragIcon = PC_ICON_PATHS.gestures;
  protected readonly prefix = `sc-${nextGrid++}-`;

  constructor() {
    // O campo do número do slide recebe o foco ao abrir (o teclado numérico sobe) e a linha aparece inteira na folha.
    effect(() => {
      const field = this.slideField()?.nativeElement;
      if (!field) return;
      field.focus();
      field.closest('form')?.scrollIntoView?.({ block: 'nearest' });
    });
  }

  private readonly switcher = inject(PcSwitcher);

  /** Modo de edição: tocar fixa e solta, em vez de enviar. */
  readonly editing = input(false);
  /** O atalho começou algo que continua depois do toque (o "Trocar janela" segurou o Alt): quem tem a grade pode fechá-la. */
  readonly began = output<void>();
  /** O campo do número do slide está aberto. */
  protected readonly gotoOpen = signal(false);
  private readonly slideField = viewChild<ElementRef<HTMLInputElement>>('slide');

  /** Um aviso curto (a lista de fixados está cheia; a falha de bloquear). */
  protected readonly note = signal<string | null>(null);
  private readonly fullNote = $localize`:@@pc.sc.full:Fixados cheio: solte um para fixar outro.`;

  /** Um atalho que precisa da `pc.key.v2` não aparece para um PC que não a declarou (nem entre os fixados). Bloquear usa a rota de
   * energia: num PC recebido sem ela também não aparece. */
  private readonly supported = (shortcut: PcShortcut) =>
    (!shortcut.needs || this.store.supportsKeyV2()) &&
    (shortcut.action.kind !== 'lock' || this.sharing.can('power'));

  /** Na edição a fileira aparece mesmo vazia, para dizer onde eles ficam. */
  protected readonly fixed = computed(() => this.pinned.shortcuts().filter(this.supported));

  protected readonly sections = computed<readonly Section[]>(() => {
    const editing = this.editing();
    const listed = SHORTCUTS.filter(
      (shortcut) => this.supported(shortcut) && (editing || !this.fixed().includes(shortcut)),
    );
    return SHORTCUT_GROUPS.map((group) => ({
      id: group,
      title: GROUP_LABEL[group](),
      icon: GROUP_ICON[group],
      items: listed.filter((shortcut) => shortcut.group === group),
      // Arrastar não é do catálogo (não se fixa): mora em Janela, fora da edição.
      drag: group === 'window' && !editing,
    })).filter((section) => section.items.length > 0 || section.drag);
  });

  /** O grupo aberto, um por vez. Com o botão esquerdo preso, começa no que tem o Arrastar: soltar fica a um toque. */
  protected readonly open = signal<ShortcutGroup | null>(this.store.dragging() ? 'window' : null);

  protected drag(): void {
    tick();
    void this.store.toggleDrag();
  }

  protected label(item: PcShortcut): string {
    return shortcutLabel(item.id);
  }

  protected icon(item: PcShortcut): string {
    return shortcutIcon(item);
  }

  protected keys(item: PcShortcut): string {
    return keysText(item, this.pcStatus()?.system);
  }

  protected activate(item: PcShortcut): void {
    this.note.set(null);
    if (this.editing()) {
      if (!this.pinned.toggle(item.id)) this.note.set(`${this.fullNote} (${MAX_PINNED})`);
      return;
    }
    if (!this.store.canSend()) return;
    if (item.action.kind === 'goto-slide') {
      this.gotoOpen.set(!this.gotoOpen());
      return;
    }
    if (item.switcher && this.switcher.available()) {
      tick();
      this.input.diverge();
      if (this.switcher.begin()) this.began.emit();
      return;
    }
    if (item.action.kind === 'lock') {
      tick();
      this.input.diverge();
      void this.store.power('LOCK').then((failure) => {
        if (failure && failure.kind !== 'cancelled') this.note.set(failure.message);
      });
      return;
    }
    this.input.shortcut(item.action.key, item.action.modifiers);
  }

  /** "Ir ao slide N": os dígitos e o Enter, pelo que o PowerPoint e os leitores de PDF entendem. */
  protected goto(event: Event, field: HTMLInputElement): void {
    event.preventDefault();
    if (!this.store.canSend()) return;
    const slide = parseSlideNumber(field.value);
    if (slide === null) {
      this.note.set($localize`:@@pc.sc.goto-invalid:Digite o número do slide, de 1 a 999.`);
      return;
    }
    this.note.set(null);
    if (this.input.gotoSlide(slide)) field.value = '';
  }
}
