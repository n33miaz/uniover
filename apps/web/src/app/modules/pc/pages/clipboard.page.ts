import {
  ChangeDetectionStrategy,
  Component,
  InjectionToken,
  computed,
  inject,
  signal,
} from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import type { PcFailure, PcFailureKind } from '../data/pc-failure';
import { PcStore } from '../data/pc-store';
import { PC_CLIPBOARD_MAX, clipboardTextFits } from '../data/pc-types';
import { takePendingPcText } from '../data/pending-pc-text';
import { tick } from '../input/haptics';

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

/** O lugar dos arquivos na Transferência: desligado enquanto o app não envia nem recebe arquivos (nada aparece sobre eles). */
export const PC_TRANSFER_FILES = new InjectionToken<boolean>('PC_TRANSFER_FILES', {
  providedIn: 'root',
  factory: () => false,
});

/**
 * Transferência com o PC, nos dois sentidos e sempre a pedido, num cartão só: a leitura mostra o texto copiado no PC
 * (com o botão de copiar para o celular), e "Enviar ao PC" põe o texto escrito aqui na área do PC, pronto para colar. Só texto.
 * O que passa por aqui pode ser uma senha: fica só na memória desta tela, nunca é guardado, e some ao sair dela ou em
 * "Limpar". O texto compartilhado de outro app só enche a caixa: quem envia é o toque da pessoa. Só existe para um PC que declarou `pc.clipboard.v1`.
 */
@Component({
  selector: 'app-pc-clipboard-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (store.supportsClipboard()) {
      <section class="card" aria-labelledby="pc-clipboard-text">
        <h2 id="pc-clipboard-text" i18n="@@pc.transfer.text">Texto</h2>
        <textarea
          class="text"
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
            [attr.data-action]="'paste'"
            [disabled]="!store.canSend() || busy()"
            (click)="pasteAndSend()"
          >
            <span i18n="@@pc.clipboard.paste-send">Colar do celular e enviar</span>
          </button>
        }
        @if (!canRead()) {
          <p class="hint" i18n="@@pc.clipboard.read-unavailable">
            A leitura da área de transferência do PC está indisponível.
          </p>
        } @else if (fromPc(); as text) {
          <textarea
            class="text"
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
              [attr.data-action]="'copy'"
              (click)="copyHere(text)"
            >
              <span i18n="@@pc.clipboard.copy-here">Copiar neste aparelho</span>
            </button>
            <button type="button" class="ui-btn" [attr.data-action]="'forget'" (click)="forget()">
              <span i18n="@@pc.clipboard.forget">Limpar</span>
            </button>
          </div>
        } @else if (emptyOnPc()) {
          <p class="hint" role="status" i18n="@@pc.clipboard.empty">
            A área de transferência do PC não tem texto.
          </p>
        }
      </section>

      @if (files) {
        <section class="card" [attr.data-section]="'files'" aria-labelledby="pc-transfer-files">
          <h2 id="pc-transfer-files" i18n="@@pc.transfer.files">Arquivos</h2>
        </section>
      }

      @if (notice(); as text) {
        <p class="ui-notice" role="status">{{ text }}</p>
      }
      @if (error(); as text) {
        <p class="error ui-notice bad" role="alert">{{ text }}</p>
      }
    } @else {
      <p class="hint" i18n="@@pc.clipboard.unsupported">
        Este PC ainda não troca a área de transferência. Atualize o agente do PC.
      </p>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
    }
    .card {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      padding: var(--space-4);
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      background: var(--a-surface);
    }
    h2 {
      margin: 0;
      font-size: 1rem;
    }
    .text {
      box-sizing: border-box;
      width: 100%;
      padding: var(--space-2) var(--space-3);
      border: 1px solid var(--a-line);
      border-radius: var(--radius);
      background: var(--a-surface);
      color: var(--a-ink);
      font: inherit;
      resize: vertical;
    }
    .text:focus-visible {
      outline: 3px solid var(--a-accent);
      outline-offset: 2px;
    }
    .text::placeholder {
      color: var(--a-ink3);
      opacity: 1;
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
    .hint {
      margin: 0;
      color: var(--a-ink3);
    }
  `,
})
export class ClipboardPage {
  protected readonly store = inject(PcStore);
  protected readonly max = PC_CLIPBOARD_MAX;
  protected readonly canPaste = typeof navigator.clipboard?.readText === 'function';
  protected readonly files = inject(PC_TRANSFER_FILES);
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

  /** Lê o que foi copiado neste aparelho e envia; o navegador só deixa ler dentro do toque. */
  protected async pasteAndSend(): Promise<void> {
    tick();
    this.start();
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      this.busy.set(false);
      this.error.set(
        $localize`:@@pc.clipboard.paste-failed:Não foi possível ler o que foi copiado. Cole à mão na caixa abaixo.`,
      );
      return;
    }
    if (text === '') {
      this.busy.set(false);
      this.notice.set($localize`:@@pc.clipboard.paste-empty:Nada copiado no celular.`);
      return;
    }
    if (!clipboardTextFits(text)) {
      this.busy.set(false);
      this.error.set(this.unfitMessage());
      if (!this.keepUnsent(text)) this.addNothingSent();
      return;
    }
    const failure = await this.send(text);
    if (!failure) return;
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
