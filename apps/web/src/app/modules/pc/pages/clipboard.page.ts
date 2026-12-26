import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import type { PcFailure, PcFailureKind } from '../data/pc-failure';
import { PcInput } from '../data/pc-input';
import { PcStore } from '../data/pc-store';
import { PC_CLIPBOARD_MAX, PC_FILES_CAPABILITY, clipboardTextFits } from '../data/pc-types';
import { takePendingPcText } from '../data/pending-pc-text';
import { tick } from '../input/haptics';
import { canReadPhoneText, readPhoneText } from '../input/phone-clipboard';
import { PressFx } from '../../../shared/ui/press-fx';
import { PcFilesSection } from '../ui/files-section';

/**
 * Falhas em que o servidor respondeu recusando: o texto certamente não chegou ao PC. Fora daqui (rede, prazo, erro sem
 * causa conhecida, `failed`, que também cobre um erro interno do servidor) o PC pode ter recebido.
 */
const REFUSED: ReadonlySet<PcFailureKind> = new Set<PcFailureKind>([
  'session',
  'forbidden',
  'unavailable',
  'offline',
  'reconnecting',
  'rate-limited',
  'locked',
  'elevated',
  'not-in-front',
  'device-pending',
  'device-denied',
  'device-unknown',
  'not-found',
  'invalid',
  'key-unsupported',
]);

/**
 * Transferência com o PC, nos dois sentidos e sempre a pedido, num cartão só: a leitura mostra o texto copiado no PC
 * (com o botão de copiar para o celular), "Enviar ao PC" põe o texto escrito aqui na área do PC, pronto para colar, e "Colar no
 * PC" cola lá, num toque, o que foi copiado no celular. Os arquivos ficam num cartão próprio (`PcFilesSection`), só com um PC que declara a troca deles.
 * O texto que passa por aqui pode ser uma senha: fica só na memória desta tela, nunca é guardado, e some ao sair dela ou em
 * "Limpar". O texto compartilhado de outro app só enche a caixa: quem envia é o toque da pessoa. Só existe para um PC que declarou `pc.clipboard.v1`.
 */
@Component({
  selector: 'app-pc-clipboard-page',
  imports: [PcFilesSection, PressFx],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (store.supportsClipboard()) {
      <section class="card ui-card" aria-labelledby="pc-clipboard-text">
        <h2 id="pc-clipboard-text" i18n="@@pc.transfer.text">Texto</h2>
        <textarea
          class="text ui-input"
          rows="3"
          placeholder="Digite ou cole aqui"
          i18n-placeholder="@@pc.transfer.placeholder"
          aria-label="Texto para a área de transferência do PC"
          i18n-aria-label="@@pc.clipboard.write-label"
          [attr.maxlength]="max"
          [value]="draft()"
          (input)="onDraft($event)"
        ></textarea>
        <div class="row">
          <button
            type="button"
            class="ui-btn primary"
            appPressFx
            [attr.data-action]="'write'"
            [disabled]="!store.canSend() || busy() || !draftFits()"
            (click)="write()"
          >
            <span i18n="@@pc.clipboard.write">Enviar ao PC</span>
          </button>
          @if (canRead()) {
            <button
              type="button"
              class="ui-btn"
              appPressFx
              [attr.data-action]="'read'"
              [disabled]="!store.canSend() || busy()"
              (click)="read()"
            >
              <span i18n="@@pc.transfer.read">Ler do PC</span>
            </button>
          }
        </div>
        @if (canPaste) {
          <button
            type="button"
            class="ui-btn"
            appPressFx
            [attr.data-action]="'paste'"
            [disabled]="!store.canSend() || busy() || input.held()"
            (click)="pasteAndSend()"
          >
            <span i18n="@@pc.clipboard.paste-send">Colar no PC</span>
          </button>
        }
        @if (!canRead()) {
          <p class="hint" i18n="@@pc.clipboard.read-unavailable">
            A leitura da área de transferência do PC está indisponível.
          </p>
        } @else if (fromPc(); as text) {
          <textarea
            class="text ui-input ui-rise"
            readonly
            rows="4"
            aria-label="Texto da área de transferência do PC"
            i18n-aria-label="@@pc.clipboard.read-label"
            [value]="text"
          ></textarea>
          <div class="row">
            <button
              type="button"
              class="ui-btn"
              appPressFx
              [attr.data-action]="'copy'"
              (click)="copyHere(text)"
            >
              <span i18n="@@pc.clipboard.copy-here">Copiar Neste Aparelho</span>
            </button>
            <button
              type="button"
              class="ui-btn"
              appPressFx
              [attr.data-action]="'forget'"
              (click)="forget()"
            >
              <span i18n="@@pc.clipboard.forget">Limpar</span>
            </button>
          </div>
        } @else if (emptyOnPc()) {
          <p class="hint" role="status" i18n="@@pc.clipboard.empty">
            A área de transferência do PC não tem texto.
          </p>
        }
        @if (notice(); as text) {
          <p class="ui-notice" role="status">{{ text }}</p>
        }
        @if (error(); as text) {
          <p class="error ui-notice bad" role="alert">{{ text }}</p>
        }
      </section>

      @if (hasFiles()) {
        <!-- What moves files only loads with the sheet open, on a PC that has it on. -->
        @defer (on immediate) {
          <app-pc-files-section />
        }
      }
    } @else {
      <p class="ui-notice" i18n="@@pc.clipboard.unsupported">
        Este PC ainda não troca a área de transferência. Atualize o agente do PC.
      </p>
    }
  `,
  styleUrls: ['../ui/press-light.css', '../ui/transfer-card.css'],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
    }
    .text {
      padding-block: var(--space-2);
      resize: vertical;
    }
    /* A borda e o anel já mostram o foco; o contorno volta com cores forçadas. */
    .text:focus-visible {
      outline-color: transparent;
    }
    /* Dois botões iguais lado a lado; um sozinho toma a linha. */
    .row {
      display: grid;
      grid-auto-columns: minmax(0, 1fr);
      grid-auto-flow: column;
      gap: var(--space-2);
    }
    .row .ui-btn {
      padding: 0 var(--space-2);
    }
  `,
})
export class ClipboardPage {
  /** This page shows its own failures: the shell does not repeat them. */
  readonly tellsFailures = true;
  protected readonly store = inject(PcStore);
  protected readonly input = inject(PcInput);
  protected readonly max = PC_CLIPBOARD_MAX;
  protected readonly canPaste = canReadPhoneText();
  protected readonly hasFiles = computed(() =>
    this.store.capabilities().includes(PC_FILES_CAPABILITY),
  );
  protected readonly canRead = computed(() =>
    this.store.capabilities().includes('pc.clipboard.read.v1'),
  );
  protected readonly busy = signal(false);
  /** O texto que veio do PC: só na memória desta tela. */
  protected readonly fromPc = signal<string | null>(null);
  /** A última leitura veio vazia (sem texto copiado no PC). */
  protected readonly emptyOnPc = signal(false);
  protected readonly draft = signal('');
  protected readonly draftFits = computed(() => clipboardTextFits(this.draft()));
  protected readonly notice = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  constructor() {
    const shared = takePendingPcText(inject(SessionState).accountId());
    if (!shared) return;
    this.draft.set(shared.text);
    if (!shared.cut && clipboardTextFits(shared.text)) return;
    this.error.set(this.unfitMessage());
    if (shared.cut) {
      const cut = $localize`:@@pc.clipboard.shared-cut:Na caixa ficou só o começo dele.`;
      this.error.update((message) => `${message} ${cut}`);
    }
  }

  protected async read(): Promise<void> {
    tick();
    this.start();
    const read = await this.store.readClipboard();
    this.busy.set(false);
    if (!read.ok) {
      this.error.set(read.failure.message);
      return;
    }
    this.fromPc.set(read.value === '' ? null : read.value);
    this.emptyOnPc.set(read.value === '');
  }

  protected async write(): Promise<void> {
    const text = this.draft();
    if (!clipboardTextFits(text)) return;
    tick();
    this.start();
    const failure = await this.send(text);
    if (!failure && this.draft() === text) this.draft.set('');
  }

  /**
   * Lê o que foi copiado neste aparelho e cola no PC, onde o cursor está. A leitura vem antes de qualquer espera: o navegador e
   * o app só deixam ler dentro do toque.
   */
  protected async pasteAndSend(): Promise<void> {
    tick();
    this.start();
    const text = await readPhoneText();
    if (text === null) {
      this.busy.set(false);
      this.error.set(
        $localize`:@@pc.clipboard.paste-failed:Não foi possível ler o que foi copiado. Cole à mão na caixa acima.`,
      );
      return;
    }
    if (text === '') {
      this.busy.set(false);
      this.notice.set($localize`:@@pc.clipboard.paste-empty:Nada copiado no celular.`);
      return;
    }
    if (!this.input.canPaste(text)) {
      this.busy.set(false);
      this.error.set(this.unfitMessage());
      if (!this.keepUnsent(text)) this.addNothingSent();
      return;
    }
    const { failure, written } = await this.input.pasteText(text);
    this.busy.set(false);
    if (!failure) {
      this.notice.set($localize`:@@pc.clipboard.pasted:Colado no PC.`);
      return;
    }
    this.error.set(failure.message);
    if (written && failure.kind !== 'cancelled') {
      const there = $localize`:@@pc.clipboard.paste-by-hand:O texto já está no PC. Se não apareceu, é só colar lá.`;
      this.error.update((message) => `${message} ${there}`);
      return;
    }
    const kept = this.keepUnsent(text);
    // Sem conta ou PC para quem avisar: o pedido foi abandonado.
    if (failure.kind === 'cancelled') return;
    if (!REFUSED.has(failure.kind)) {
      const unconfirmed = $localize`:@@pc.clipboard.send-unconfirmed:Não foi possível confirmar o envio. Confira no PC antes de tentar de novo.`;
      this.error.update((message) => `${message} ${unconfirmed}`);
    } else if (!kept) {
      this.addNothingSent();
    }
  }

  private async send(text: string): Promise<PcFailure | null> {
    const failure = await this.store.writeClipboard(text);
    this.busy.set(false);
    if (failure) {
      this.error.set(failure.message);
    } else {
      this.notice.set($localize`:@@pc.clipboard.sent:Enviado. É só colar no PC.`);
    }
    return failure;
  }

  /** O texto colado que não saiu vai para a caixa vazia (`true`); o que já estava digitado fica como está. */
  private keepUnsent(text: string): boolean {
    if (this.draft() !== '') return false;
    this.draft.set(text);
    return true;
  }

  private unfitMessage(): string {
    return $localize`:@@pc.clipboard.paste-unfit:Esse texto não pode ser enviado: é grande demais ou tem caracteres não aceitos.`;
  }

  private addNothingSent(): void {
    const nothingSent = $localize`:@@pc.clipboard.nothing-sent:Nada foi enviado.`;
    this.error.update((message) => `${message} ${nothingSent}`);
  }

  /** Copia para a área de transferência deste aparelho; sem permissão do navegador, avisa para copiar à mão. */
  protected async copyHere(text: string): Promise<void> {
    tick();
    this.notice.set(null);
    this.error.set(null);
    try {
      await navigator.clipboard.writeText(text);
      this.notice.set(
        $localize`:@@pc.clipboard.copied:Copiado para a área de transferência deste aparelho.`,
      );
    } catch {
      this.error.set(
        $localize`:@@pc.clipboard.copy-failed:O navegador não deixou copiar. Selecione o texto e copie à mão.`,
      );
    }
  }

  protected forget(): void {
    this.fromPc.set(null);
    this.emptyOnPc.set(false);
    this.notice.set(null);
  }

  protected onDraft(event: Event): void {
    this.draft.set((event.target as HTMLTextAreaElement).value);
    this.notice.set(null);
  }

  private start(): void {
    this.busy.set(true);
    this.notice.set(null);
    this.error.set(null);
  }
}
