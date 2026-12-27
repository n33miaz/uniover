/**
 * De quanto em quanto tempo, com o botão apertado, vai um movimento zerado. O agente solta sozinho um botão que ficou
 * apertado sem nenhum comando do PC por 30 s (a rede caiu, o aparelho travou); um arrasto longo e parado não pode contar
 * como abandono.
 */
export const HOLD_HEARTBEAT_MS = 10_000;

/** What the heartbeat needs from the store that owns it. */
export interface PcStoreHeartbeatHost {
  /** O botão do mouse apertado ou um modificador segurado: o que o sinal de vida mantém. */
  readonly holding: () => boolean;
  /** Sends one heartbeat to the PC. */
  readonly beat: () => void;
}

/**
 * When the heartbeat of `PcStore` runs: at each `HOLD_HEARTBEAT_MS`, while something is held on the PC and the screen is
 * attended. What is held and what is sent stay in the store.
 */
export class PcStoreHeartbeat {
  /** Depois de sair da tela ou esconder a página o sinal de vida não volta (só a próxima visita o liga). */
  private allowed = true;
  private timer: number | null = null;

  constructor(private readonly host: PcStoreHeartbeatHost) {}

  /** The screen is open and visible, so the heartbeat may run. */
  get attended(): boolean {
    return this.allowed;
  }

  /** The screen is back: the heartbeat may run again, and does if something is still held. */
  resume(): void {
    this.allowed = true;
    if (this.host.holding()) this.start();
  }

  /** The screen was left or hidden: the heartbeat stops until `resume`. */
  suspend(): void {
    this.allowed = false;
    this.stop();
  }

  /** Follows what is held now. */
  sync(): void {
    if (this.host.holding()) this.start();
    else this.stop();
  }

  private start(): void {
    if (this.timer !== null || !this.allowed) return;
    this.timer = window.setInterval(() => {
      if (this.allowed && this.host.holding()) this.host.beat();
    }, HOLD_HEARTBEAT_MS);
  }

  private stop(): void {
    if (this.timer === null) return;
    window.clearInterval(this.timer);
    this.timer = null;
  }
}
