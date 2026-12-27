import { PromptLeaseHandle, TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { withDeadline } from './tv-add-flow-switch';

/**
 * O aval do celular no passo a passo "Conectar nova TV", um por vez: vale do pedido do aviso (ou do código) até o aceite,
 * a falha, o "voltar" ou a saída (`drop`). Na Android TV ele passa pela digitação do código, e só acaba quando o
 * pareamento termina.
 */
export class TvAddLease {
  private handle: PromptLeaseHandle | null = null;

  /** `lost` é chamado quando o aval em uso acaba sem a pessoa pedir. */
  constructor(
    private readonly leases: TvPromptLease,
    private readonly paint: () => Promise<void>,
    private readonly lost: () => void,
  ) {}

  /** O aval em uso, se houver: ele pode já estar perdido. */
  get held(): PromptLeaseHandle | null {
    return this.handle;
  }

  /**
   * Abre o aval depois de o texto novo ir à tela, em até `waitMs` (senão falha com `StepTimeout`). `null` se a vez mudou
   * (`current`), ou se o aval já nasceu perdido (aba no fundo): então nada é pedido à TV.
   */
  async open(
    tvId: string,
    waitMs: number,
    current: () => boolean,
  ): Promise<PromptLeaseHandle | null> {
    const gate = { gone: false };
    try {
      return await withDeadline(this.hold(tvId, current, gate), waitMs);
    } catch (error) {
      // Um aval que abrir depois do prazo é largado ao chegar.
      gate.gone = true;
      throw error;
    }
  }

  drop(): void {
    this.handle?.release();
    this.handle = null;
  }

  private async hold(
    tvId: string,
    current: () => boolean,
    gate: { gone: boolean },
  ): Promise<PromptLeaseHandle | null> {
    await this.paint();
    if (!current()) return null;
    this.drop();
    // Se o aval já nasce perdido, `handle` ainda não existe aqui: o retorno abaixo trata esse caso.
    const made: { handle?: PromptLeaseHandle } = {};
    const handle = await this.leases.hold(tvId, () => {
      if (made.handle !== undefined && this.handle === made.handle) this.lost();
    });
    made.handle = handle;
    if (!current() || gate.gone) {
      handle.release();
      return null;
    }
    this.handle = handle;
    return handle.lost() ? null : handle;
  }
}
