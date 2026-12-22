import {
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { problemOf } from '../../core/auth/api-problem';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { DevicesApi } from './devices-api';

/**
 * Troca o nome de um computador da própria conta, no lugar. Cada computador tem a sua instância, então duas edições
 * abertas não se misturam. Sem rede os botões ficam desabilitados, como na remoção.
 */
@Component({
  selector: 'app-own-pc-name',
  template: `
    @if (draft() === null) {
      <button
        #opener
        type="button"
        class="rename secondary ui-btn"
        [disabled]="!online()"
        [attr.aria-label]="renameLabel()"
        (click)="open()"
        i18n="@@devices.rename"
      >
        Renomear
      </button>
    } @else {
      <form class="rename-form" (submit)="save($event)" (keydown.escape)="close()">
        <input
          #field
          class="ui-input"
          type="text"
          maxlength="60"
          autocomplete="off"
          [value]="draft()"
          [readOnly]="saving()"
          [attr.aria-label]="fieldLabel()"
          [attr.aria-invalid]="error() ? 'true' : null"
          (input)="onInput($event)"
        />
        <div class="actions">
          <button
            type="submit"
            class="rename-save primary ui-btn"
            [disabled]="saving() || !online() || !draft()!.trim()"
            [attr.aria-label]="saveLabel()"
            i18n="@@devices.rename.save"
          >
            Salvar
          </button>
          <button
            type="button"
            class="rename-cancel secondary ui-btn"
            [disabled]="saving()"
            [attr.aria-label]="cancelLabel()"
            (click)="close()"
            i18n="@@devices.cancel"
          >
            Cancelar
          </button>
        </div>
        @if (error(); as text) {
          <p class="rename-error ui-notice bad" role="alert">{{ text }}</p>
        }
      </form>
    }
  `,
  styleUrl: './devices.page.css',
  host: { class: 'pc-name' },
})
export class OwnPcName {
  private readonly api = inject(DevicesApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly pcId = input.required<string>();
  readonly name = input.required<string>();
  /** O nome como a API o guardou. */
  readonly renamed = output<string>();
  /** 404: o computador já não é desta conta. */
  readonly gone = output<void>();

  protected readonly online = inject(ConnectivityService).online;
  /** `null`: fora de edição. */
  protected readonly draft = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private readonly opener = viewChild<ElementRef<HTMLButtonElement>>('opener');
  private returnFocus = false;

  constructor() {
    effect(() => this.field()?.nativeElement.select());
    effect(() => {
      const button = this.opener();
      if (!button || !this.returnFocus) return;
      this.returnFocus = false;
      button.nativeElement.focus();
    });
  }

  protected renameLabel(): string {
    return $localize`:@@devices.rename-label:Renomear ${this.name()}:name:`;
  }

  protected fieldLabel(): string {
    return $localize`:@@devices.rename-field:Novo nome de ${this.name()}:name:`;
  }

  protected saveLabel(): string {
    return $localize`:@@devices.rename-save-label:Salvar o novo nome de ${this.name()}:name:`;
  }

  protected cancelLabel(): string {
    return $localize`:@@devices.rename-cancel-label:Cancelar a troca de nome de ${this.name()}:name:`;
  }

  protected open(): void {
    this.error.set(null);
    this.draft.set(this.name());
  }

  protected close(): void {
    if (this.saving()) return;
    this.returnFocus = true;
    this.draft.set(null);
  }

  protected onInput(event: Event): void {
    this.error.set(null);
    this.draft.set((event.target as HTMLInputElement).value);
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.draft()?.trim();
    if (!name || this.saving() || !this.online()) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      const stored = await this.api.renameOwn(this.pcId(), name);
      this.saving.set(false);
      this.close();
      // A resposta pode chegar com a tela já fechada, e emitir ali lança erro.
      if (!this.destroyRef.destroyed) this.renamed.emit(stored);
    } catch (error) {
      this.saving.set(false);
      const problem = problemOf(error);
      if (problem?.status === 404) {
        this.close();
        if (!this.destroyRef.destroyed) this.gone.emit();
        return;
      }
      this.error.set(
        problem?.isNetwork
          ? $localize`:@@devices.network:Sem conexão. Tente de novo.`
          : problem?.status === 400
            ? $localize`:@@devices.rename.invalid:Use letras, números, espaço e . _ ( ) -, começando por letra ou número.`
            : $localize`:@@devices.rename.failed:Não foi possível renomear agora. Tente de novo.`,
      );
    }
  }
}
