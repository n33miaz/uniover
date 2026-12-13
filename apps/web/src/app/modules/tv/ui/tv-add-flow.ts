import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  output,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { ADD_STEPS, ALLOW_SECONDS, TvAddFlowState } from '../data/tv-add-flow';
import { TvIcon } from './tv-icon';

/**
 * "Conectar nova TV" dentro do controle (só o administrador; vai num `TvPanel`). Só a tela: o passo a passo fica em
 * `TvAddFlowState`, um por painel aberto. A cada passo novo o foco vai ao título dele; "Concluir" espera a TV nova virar
 * a do controle e avisa a página (`finished`) para fechar o painel.
 */
@Component({
  selector: 'app-tv-add-flow',
  imports: [TvIcon, RouterLink],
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
  readonly finished = output<void>();

  protected readonly steps = ADD_STEPS;
  private finishing = false;

  constructor() {
    void this.flow.loadPcs();
    effect(() => (this.flow.allowSeconds = this.allowSeconds()));
    // O primeiro passo fica com o foco que o painel deu ao abrir; os seguintes levam o foco ao próprio título.
    let first = true;
    effect(() => {
      this.flow.step();
      if (first) {
        first = false;
        return;
      }
      afterNextRender(
        () => this.host.nativeElement.querySelector<HTMLElement>('.step-title')?.focus(),
        { injector: this.injector },
      );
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
   * "Concluir": a TV nova vira a do controle (e leva o apelido) e o painel fecha. Um segundo toque não repete; a TV já
   * existe, então uma releitura que falhou também fecha (a lista se acerta na próxima).
   */
  protected async finish(): Promise<void> {
    if (this.finishing) return;
    this.finishing = true;
    await this.flow.finish().catch(() => undefined);
    this.finishing = false;
    this.finished.emit();
  }
}
