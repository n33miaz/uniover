import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { AppHandover } from '../../../core/native/app-handover/app-handover.service';
import { isAndroid } from '../../../core/pwa/install-env';
import { ANDROID_GUIDE } from '../../../core/pwa/install-guides';
import { INSTALL_ENV } from '../../../core/pwa/install-hint.service';
import { AddFoundTv, AddPc } from '../data/tv-add-api';
import {
  ADD_KIND_ACCEPT,
  ADD_KIND_LABELS,
  ADD_STEPS,
  ADD_WAIT_MS,
  ALLOW_SECONDS,
  AddStep,
  TvAddFlowState,
} from '../data/tv-add-flow';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';

/** As teclas que andam numa lista de opções (`radiogroup`): a seta para baixo ou para a direita vai à próxima. */
const NEXT_KEYS = ['ArrowDown', 'ArrowRight'];
const PREVIOUS_KEYS = ['ArrowUp', 'ArrowLeft'];

/**
 * The way to the Android app, only on an Android device: the button opens the app where the browser can, and the install page
 * is what a browser without the app shows in its place.
 */
@Component({
  selector: 'app-tv-get-app',
  imports: [RouterLink],
  template: `
    @if (android) {
      @if (handover.supported) {
        <button type="button" class="ui-btn primary" (click)="open()" i18n="@@tv.get-app.open">
          Abrir ou baixar o app
        </button>
      } @else {
        <a class="ui-btn primary" routerLink="/instalar">{{ label }}</a>
      }
    }
  `,
  styles: ':host { display: contents; }',
})
export class TvGetApp {
  protected readonly handover = inject(AppHandover);
  protected readonly android = isAndroid(inject(INSTALL_ENV));
  protected readonly label = ANDROID_GUIDE.download.label;

  protected open(): void {
    this.handover.openScreen('/tv', '/instalar');
  }
}

/**
 * "Conectar nova TV" dentro do controle (vai num `TvPanel`). Só a tela: o passo a passo fica em
 * `TvAddFlowState`, um por painel aberto. A cada passo novo o foco vai ao título dele; dentro do passo, quando o que
 * tinha o foco some (o botão tocado, o aviso que acabou), o foco vai ao que entrou no lugar (`data-focus`) ou ao título.
 * "Concluir" espera a TV nova virar a do controle e avisa a página (`finished`) para fechar o painel.
 */
@Component({
  selector: 'app-tv-add-flow',
  imports: [LoadingFrame, NgTemplateOutlet, Skeleton, TvGetApp, TvIcon, RouterLink],
  providers: [TvAddFlowState],
  templateUrl: './tv-add-flow.html',
  styleUrl: './tv-add-flow.css',
})
export class TvAddFlow {
  protected readonly flow = inject(TvAddFlowState);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  /** Quantos segundos o "Permitir" da Samsung espera (os testes encurtam). */
  readonly allowSeconds = input(ALLOW_SECONDS);
  /** Quanto cada pedido do passo a passo espera antes de desistir (os testes encurtam). */
  readonly stepWaitMs = input(ADD_WAIT_MS);
  readonly finished = output<void>();

  protected readonly steps = ADD_STEPS;
  /** What the drawing of the intro says, for each way (`TvAddFlowState.way`). */
  protected readonly sceneLabels = {
    phone: $localize`:@@tv.add.intro.scene-phone:Celular e TV na mesma rede Wi-Fi`,
    any: $localize`:@@tv.add.intro.scene-any:Celular ou PC da casa, na mesma rede Wi-Fi da TV`,
    pc: $localize`:@@tv.add.intro.scene:Celular, PC e TV: o PC e a TV ficam na mesma rede Wi-Fi`,
  };
  protected readonly kindLabels = ADD_KIND_LABELS;
  protected readonly kindAccept = ADD_KIND_ACCEPT;
  /** "Concluir" já foi tocado: o botão fica desligado até o painel sair (a saída anima, e um segundo toque não repete). */
  protected readonly finishing = signal(false);
  /** "Concluir" não guardou o apelido digitado: o passo segue aberto, com o texto e o mesmo botão. */
  protected readonly nameFailed = signal(false);

  constructor() {
    void this.flow.loadPcs();
    effect(() => (this.flow.allowSeconds = this.allowSeconds()));
    effect(() => (this.flow.waitMs = this.stepWaitMs()));
    // O primeiro passo fica com o foco que o painel deu ao abrir; os seguintes levam o foco ao próprio título.
    let shown: AddStep | null = null;
    effect(() => {
      const step = this.flow.step();
      this.flow.phase();
      this.flow.scanStatus();
      this.flow.pcsFailed();
      this.flow.canConfirm();
      this.nameFailed();
      const first = shown === null;
      const newStep = step !== shown;
      shown = step;
      if (first) return;
      afterNextRender(() => (newStep ? this.focusTitle() : this.keepFocus()), {
        injector: this.injector,
      });
    });
  }

  protected typeCode(event: Event): void {
    const field = event.target as HTMLInputElement;
    field.value = this.flow.typeCode(field.value);
  }

  protected typeNickname(event: Event): void {
    this.flow.nickname.set((event.target as HTMLInputElement).value);
  }

  /**
   * Setas numa lista de opções: escolhem a próxima (ou a anterior) que pode ser escolhida, dando a volta no fim, e levam
   * o foco a ela. Só a escolhida fica no Tab (`tabindex`), como num grupo de rádios nativo.
   */
  protected moveChoice(event: KeyboardEvent): void {
    const step = NEXT_KEYS.includes(event.key) ? 1 : PREVIOUS_KEYS.includes(event.key) ? -1 : 0;
    if (step === 0) return;
    const group = event.currentTarget as HTMLElement;
    const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')];
    if (radios.length === 0) return;
    event.preventDefault();
    const at = radios.indexOf(event.target as HTMLButtonElement);
    const next =
      radios[
        at < 0 ? (step > 0 ? 0 : radios.length - 1) : (at + step + radios.length) % radios.length
      ];
    next.click();
    next.focus();
  }

  /** A opção de PC que fica no Tab (`rovingStop`): a marcada, se pode ser escolhida; senão a primeira que pode. */
  protected pcTab(list: readonly AddPc[], item: AddPc): 0 | -1 {
    return rovingStop(
      list,
      (pc) => pc.slug === this.flow.pc()?.slug,
      (pc) => this.flow.pcChoosable(pc),
    ) === item
      ? 0
      : -1;
  }

  /** A opção de TV que fica no Tab, pela mesma regra dos PCs. */
  protected tvTab(item: AddFoundTv): 0 | -1 {
    return rovingStop(
      this.flow.found(),
      (tv) => tv.id === this.flow.tv()?.id,
      () => true,
    ) === item
      ? 0
      : -1;
  }

  /** A TV escolhida sumiu da rede do PC: volta às achadas e procura de novo. */
  protected searchAgain(): void {
    this.flow.back();
    void this.flow.scan();
  }

  /**
   * O PC escolhido não serve (já tem TV, ou o conector dele não usa a TV achada): volta à escolha do PC, de onde quer que
   * esteja (achadas ou aceite), para escolher outro.
   */
  protected choosePc(): void {
    while (this.flow.step() !== 'pc') this.flow.back();
    this.flow.pc.set(null);
  }

  /**
   * "Concluir": a TV nova vira a do controle (e leva o apelido) e o painel fecha. Um segundo toque não repete, nem
   * durante a saída do painel; a TV já existe, então uma releitura que falhou também fecha (a lista se acerta na próxima),
   * a não ser que haja um apelido digitado: aí o passo fica aberto para tentar de novo.
   */
  protected async finish(): Promise<void> {
    if (this.finishing()) return;
    this.finishing.set(true);
    this.nameFailed.set(false);
    if (await this.flow.finish().catch(() => true)) {
      this.finished.emit();
      return;
    }
    this.nameFailed.set(true);
    this.finishing.set(false);
  }

  private focusTitle(): void {
    this.host.nativeElement.querySelector<HTMLElement>('.step-title')?.focus();
  }

  /**
   * Dentro do mesmo passo o foco só se mexe se o que o tinha saiu da tela (ou se ele está no título, posto ali por esta
   * tela): vai ao que pede o foco na fase nova (`data-focus`) ou, sem isso, ao título.
   */
  private keepFocus(): void {
    const root = this.host.nativeElement;
    const active = root.ownerDocument.activeElement;
    const lost =
      !active ||
      !active.isConnected ||
      active === root.ownerDocument.body ||
      active.tagName === 'DIALOG' ||
      (root.contains(active) && active.matches('.step-title'));
    if (!lost) return;
    const target = root.querySelector<HTMLElement>('[data-focus]');
    if (target) target.focus();
    else this.focusTitle();
  }
}

/**
 * Num grupo de rádios só uma opção fica no Tab: a marcada, se ela pode ser escolhida; senão a primeira que pode. Assim o
 * grupo nunca fica fora do Tab quando nada está marcado (ou quando a marcada deixou de valer).
 */
function rovingStop<T>(
  list: readonly T[],
  chosen: (item: T) => boolean,
  enabled: (item: T) => boolean,
): T | undefined {
  return list.find((item) => chosen(item) && enabled(item)) ?? list.find(enabled);
}
