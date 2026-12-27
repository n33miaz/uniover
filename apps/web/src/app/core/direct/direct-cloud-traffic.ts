import { MAX_CLOUD_IDLE_MS } from './direct-channel-timing';

/** A época de uma página: 64 bits aleatórios em 16 hexadecimais (o agente e a API validam esse formato). */
export function newCloudEpoch(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The input requests the page sends through the cloud: how they are numbered, and when the channel may take over from them. */
export class DirectCloudTraffic {
  private inFlight = 0;
  /**
   * O último número (`seq`) dado a um pedido de clique, tecla, texto ou mídia pela nuvem (crescente na vida da página). Vai ao
   * agente como marcador (`cs`) no `auth` e em cada comando do canal: o que a nuvem entregar com número até ele é anterior à
   * troca de caminho (chegou tarde) e não fecha o canal; um número maior é pedido novo da nuvem e fecha.
   */
  private seq = 0;
  /**
   * A época desta página (sorteada quando ela abre): o contador acima recomeça do zero numa página reaberta, então o `seq`
   * sozinho não diz de qual página vem. Vai junto com o `seq` nos pedidos da nuvem e com o marcador (`ce`) no canal.
   */
  readonly epoch = newCloudEpoch();
  /** Quando o último pedido da nuvem terminou, e quanto ele levou (a "ida e volta" da nuvem, com teto). */
  private lastDoneAt = 0;
  private roundTrip = 0;

  get lastSeq(): number {
    return this.seq;
  }

  /** O número do próximo pedido de clique, tecla, texto ou mídia pela nuvem (um contador só, crescente). */
  nextSeq(): number {
    return ++this.seq;
  }

  /** Nada em voo, e a nuvem está em silêncio há pelo menos uma ida e volta dela (nunca usada: já está). */
  quiet(): boolean {
    return this.inFlight === 0 && Date.now() - this.lastDoneAt >= this.roundTrip;
  }

  /** Marca um pedido da nuvem em voo até terminar. */
  track<T>(call: Promise<T>): Promise<T> {
    this.inFlight++;
    const started = Date.now();
    const done = () => {
      this.inFlight--;
      const now = Date.now();
      this.lastDoneAt = now;
      this.roundTrip = Math.min(MAX_CLOUD_IDLE_MS, Math.max(0, now - started));
    };
    call.then(done, done);
    return call;
  }

  /** The cloud is about to take a command: it is not quiet from now on, for the longest wait or until a request of it ends. */
  expectRequest(): void {
    this.lastDoneAt = Date.now();
    this.roundTrip = MAX_CLOUD_IDLE_MS;
  }
}
