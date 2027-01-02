import {
  Component,
  DestroyRef,
  InjectionToken,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { type ApiProblem, problemOf } from '../../core/auth/api-problem';
import { type ApprovedPc, DevicesApi } from './devices-api';
import { PcOwner } from './pc-owner';

export interface ScanConnectConfig {
  /** Espera entre as tentativas enquanto a rede não volta. */
  readonly retryMs: number;
  /** Depois disso o código já venceu: não adianta insistir. */
  readonly maxMs: number;
}

export const SCAN_CONNECT_CONFIG = new InjectionToken<ScanConnectConfig>('SCAN_CONNECT_CONFIG', {
  providedIn: 'root',
  factory: () => ({ retryMs: 3_000, maxMs: 10 * 60_000 }),
});

/** Uma leitura do QR. Ler o mesmo código de novo é outra leitura, e vale outra tentativa. */
export interface ScanReading {
  readonly code: string;
}

type View = 'connecting' | 'waiting' | 'connected' | 'undone' | 'failed';

/**
 * O que acontece quando a câmera do celular abre o QR do computador: conecta na hora, sem botão, e mostra o nome com o
 * Desfazer. Se a API não tem como saber que o computador é de quem leu (código que veio de outro lugar), pede a
 * confirmação de sempre a quem a contém (`confirm`). Sem rede, continua sozinho quando ela volta.
 */
@Component({
  selector: 'app-scan-connect',
  imports: [PcOwner],
  template: `
    <div class="status" role="status">
      <div class="ui-notice" [class.ok]="view() === 'connected'" [class.bad]="view() === 'failed'">
        @switch (view()) {
          @case ('connecting') {
            <p i18n="@@devices.scan.connecting">Conectando o computador…</p>
          }
          @case ('waiting') {
            <p i18n="@@devices.scan.waiting">Sem conexão. Continua sozinho quando ela voltar.</p>
          }
          @case ('connected') {
            <p>
              <strong i18n="@@devices.scan.connected">{{ pc()?.name }} conectado</strong>
            </p>
          }
          @case ('undone') {
            <p i18n="@@devices.scan.undone">{{ pc()?.name }} foi desconectado.</p>
          }
          @case ('failed') {
            <p>{{ error() }}</p>
          }
        }
      </div>
      @switch (view()) {
        @case ('connected') {
          <app-pc-owner [state]="'is'" />
        }
        @case ('undone') {
          <app-pc-owner [state]="'signed'" (switchAccount)="switchAccount.emit()" />
        }
        @case ('failed') {}
        @default {
          <!-- O pedido já saiu com esta conta: quem não é ela desfaz no resultado. -->
          <app-pc-owner [canSwitch]="false" />
        }
      }
      @if (undoFailed()) {
        <p i18n="@@devices.scan.undo-failed">Não foi possível desfazer agora. Tente de novo.</p>
      } @else if (undoOver()) {
        <p i18n="@@devices.scan.undo-over">
          O prazo para desfazer acabou. Para desconectar, use Tirar o Acesso, na lista.
        </p>
      }
    </div>
    @if (view() === 'connected' && !undoOver()) {
      <button
        type="button"
        class="undo ui-btn"
        [disabled]="undoing()"
        (click)="undo()"
        i18n="@@devices.scan.undo"
      >
        Desfazer
      </button>
    } @else if (view() === 'failed') {
      <button type="button" class="again ui-btn" (click)="again()">
        @if (deadCode()) {
          <span i18n="@@devices.scan.type-code">Digitar o Código</span>
        } @else {
          <span i18n="@@devices.scan.again">Tentar de Novo</span>
        }
      </button>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--space-2);
      margin-bottom: var(--space-4);
    }
    .status {
      display: grid;
      gap: var(--space-2);
    }
    p {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .undo,
    .again {
      justify-self: start;
      min-height: 44px;
    }
  `,
})
export class ScanConnect {
  private readonly api = inject(DevicesApi);
  private readonly config = inject(SCAN_CONNECT_CONFIG);

  readonly reading = input.required<ScanReading>();
  /** O computador entrou ou saiu da conta: a lista de quem contém este aviso mudou. */
  readonly changed = output<void>();
  /** A API pede a confirmação de sempre para este código; vazio, a pessoa vai digitar outro. */
  readonly confirm = output<string>();
  readonly switchAccount = output<void>();

  protected readonly view = signal<View>('connecting');
  protected readonly pc = signal<ApprovedPc | null>(null);
  protected readonly error = signal('');
  protected readonly undoing = signal(false);
  protected readonly undoFailed = signal(false);
  /** A API não desfaz mais; o prazo é dela, e a tela não o adivinha. */
  protected readonly undoOver = signal(false);
  /** O código não serve mais: repetir não adianta. */
  protected readonly deadCode = signal(false);
  private run = 0;

  constructor() {
    // Uma leitura nova com a tela já aberta abandona a tentativa anterior.
    effect(() => {
      const { code } = this.reading();
      untracked(() => void this.connect(code));
    });
    inject(DestroyRef).onDestroy(() => this.run++);
  }

  protected async undo(): Promise<void> {
    const pc = this.pc();
    if (!pc || this.undoing()) return;
    this.undoing.set(true);
    this.undoFailed.set(false);
    try {
      await this.api.undoConnect(pc.id);
      this.view.set('undone');
      this.changed.emit();
    } catch (error) {
      if (problemOf(error)?.status === 404) this.undoOver.set(true);
      else this.undoFailed.set(true);
    } finally {
      this.undoing.set(false);
    }
  }

  protected again(): void {
    if (this.deadCode()) this.confirm.emit('');
    else void this.connect(this.reading().code);
  }

  private async connect(code: string): Promise<void> {
    const run = ++this.run;
    const startedAt = Date.now();
    this.undoFailed.set(false);
    this.undoOver.set(false);
    this.view.set('connecting');
    for (;;) {
      try {
        const pc = await this.api.connectByCode(code);
        if (run !== this.run) return;
        this.pc.set(pc);
        this.view.set('connected');
        this.changed.emit();
        return;
      } catch (error) {
        if (run !== this.run) return;
        const problem = problemOf(error);
        if (problem?.kind === 'pairing-confirmation-required') {
          this.confirm.emit(code);
          return;
        }
        const again =
          problem?.isNetwork || problem?.status === 429 || (problem?.status ?? 0) >= 500;
        if (!again || Date.now() - startedAt >= this.config.maxMs) {
          this.deadCode.set(problem?.status === 404);
          this.error.set(this.errorText(problem));
          this.view.set('failed');
          return;
        }
        if (problem?.isNetwork) this.view.set('waiting');
        const wait = problem?.retryAfterSeconds;
        await new Promise((done) => setTimeout(done, wait ? wait * 1_000 : this.config.retryMs));
        if (run !== this.run) return;
      }
    }
  }

  private errorText(problem: ApiProblem | null): string {
    if (problem?.kind === 'guest-agent-limit') {
      return $localize`:@@devices.guest-pair.error.limit:Você já tem o máximo de computadores conectados. Peça ao administrador para tirar o acesso de um.`;
    }
    if (problem?.status === 404) {
      return $localize`:@@devices.scan.expired:Este código não vale mais: venceu, já foi usado ou foi recusado. Leia o QR que está agora na tela do computador.`;
    }
    return $localize`:@@devices.scan.failed:Não foi possível conectar agora.`;
  }
}
