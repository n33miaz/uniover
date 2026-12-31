import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { PcChoice, type ChosenPc } from '../direct/pc-choice';
import { PcHttp, pcUrl } from '../direct/pc-http';

/** Um favorito do PC: só o identificador e o nome (o caminho do programa nunca sai do computador). */
export interface PcFavorite {
  readonly id: string;
  readonly label: string;
}

export type PcSystem = 'windows' | 'macos' | 'linux';

/** What BitLocker asks for on the PC itself, before Windows and any connection. */
export type PcStartupProtector = 'pin' | 'password' | 'usb';

/** O que a API sabe do controle do PC desta conta. */
export interface PcStatus {
  /** Existe um computador com o controle do PC ligado (mesmo que esteja desconectado agora). */
  readonly available: boolean;
  /** Esse computador está conectado agora. */
  readonly online: boolean;
  readonly apps: readonly PcFavorite[];
  /**
   * O que o agente do PC declarou além do controle básico (hoje `pc.key.v2`), para a tela esconder o que ele não entende.
   * Vazio com um agente anterior a elas.
   */
  readonly capabilities: readonly string[];
  /**
   * O volume de agora, como o agente avisou (nível de 0 a 100 e mudo); `null` enquanto ele não disse (um agente anterior ao
   * volume, ou ainda sem leitura). A API só o manda com o PC conectado.
   */
  readonly volume: PcVolumeLevel | null;
  readonly system?: PcSystem;
  /**
   * Os ajustes do mouse do Windows do PC, só lidos pelo agente (`pc.mouse.v1`): o "aprimorar a precisão do ponteiro" e a
   * velocidade (1 a 20). Sem eles (agente anterior, PC fora do ar) o campo não vem.
   */
  readonly mouse?: PcMouseSettings;
  /**
   * A última contagem de desligar ou reiniciar que não terminou no pedido (o Windows recusou, o agente reiniciou no meio dela, ou
   * quem está no PC cancelou no aviso). Só vem por alguns minutos, só se for da contagem mais recente, e uma contagem nova a apaga.
   */
  readonly power?: PcPowerOutcome;
  /**
   * O id do PC em uso, o que recebe os comandos agora. O canal direto o compara com o do PC em que abriu: os nomes podem se
   * repetir. Uma API anterior não o manda.
   */
  readonly agentId?: string;
  /** O nome do PC em uso: o que a pessoa deu ou, sem ele, o do computador. Uma API anterior não o manda. */
  readonly name?: string;
  /** Os PCs da pessoa com o controle ligado (o seletor do cabeçalho). */
  readonly pcs?: readonly PcSummary[];
  /**
   * Sem PC próprio: os nomes dos PCs de outra conta conectados agora na mesma rede deste aparelho (a casa). Não liberam nada; servem
   * para a tela dizer de quem é o PC e o que fazer, em vez de só oferecer o guia de instalação. Uma API anterior não o manda.
   */
  readonly nearby?: readonly string[];
  /** Only when the PC asks for something: absent when it asks for nothing or did not say. */
  readonly startupProtector?: PcStartupProtector;
}

/** Um PC da pessoa: o nome, se está conectado agora e se é o que o controle usa. */
export interface PcSummary {
  /** Absent with an API from before the choice of PC: such a PC can be shown, not picked. */
  readonly id?: string;
  readonly name: string;
  readonly online: boolean;
  readonly current: boolean;
  /** Somebody else's PC, and what its owner allows on it. An API from before the sharing says neither. */
  readonly shared?: boolean;
  readonly scopes?: readonly string[];
}

function parseName(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function parseNearby(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: unknown): string[] => {
    const name = parseName(
      item && typeof item === 'object' ? (item as Record<string, unknown>)['name'] : null,
    );
    return name ? [name] : [];
  });
}

function parsePcs(raw: unknown): readonly PcSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: unknown): PcSummary[] => {
    const pc = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const name = parseName(pc['name']);
    const id = parseName(pc['agentId']);
    const flags = { online: pc['online'] === true, current: pc['current'] === true };
    const { shared, scopes } = pc;
    const access = {
      ...(typeof shared === 'boolean' ? { shared } : {}),
      ...(Array.isArray(scopes)
        ? { scopes: scopes.filter((scope): scope is string => typeof scope === 'string') }
        : {}),
    };
    return name ? [{ ...(id ? { id } : {}), name, ...flags, ...access }] : [];
  });
}

/** O desfecho de uma contagem que não terminou no pedido; `countdownId` diz de qual contagem, `at` quando aconteceu. */
export interface PcPowerOutcome {
  readonly countdownId: string;
  readonly action: 'SHUTDOWN' | 'RESTART';
  readonly outcome: 'refused' | 'lost' | 'cancelled';
  readonly at: string;
}

function parsePower(dto: unknown): PcPowerOutcome | null {
  if (!dto || typeof dto !== 'object') return null;
  const body = dto as Record<string, unknown>;
  const { countdownId, action, outcome, at } = body;
  if (typeof countdownId !== 'string' || countdownId.length === 0) return null;
  if (action !== 'SHUTDOWN' && action !== 'RESTART') return null;
  if (outcome !== 'refused' && outcome !== 'lost' && outcome !== 'cancelled') return null;
  if (typeof at !== 'string' || at.length === 0) return null;
  return { countdownId, action, outcome, at };
}

/** Os ajustes do mouse do Windows do PC. */
export interface PcMouseSettings {
  readonly acceleration: boolean;
  readonly speed: number;
}

function parseMouse(dto: unknown): PcMouseSettings | null {
  if (!dto || typeof dto !== 'object') return null;
  const body = dto as Record<string, unknown>;
  const speed = body['speed'];
  if (typeof body['acceleration'] !== 'boolean' || typeof speed !== 'number') return null;
  if (!Number.isInteger(speed) || speed < 1 || speed > 20) return null;
  return { acceleration: body['acceleration'], speed };
}

/** O nível e o mudo do volume do PC. */
export interface PcVolumeLevel {
  readonly level: number;
  readonly muted: boolean;
}

export const PC_STATUS_PATH = pcUrl('status');

/** Lê o corpo de `/pc/status`; qualquer coisa fora do formato vale como "sem dados" (nunca inventa um computador). */
export function parsePcStatus(dto: unknown): PcStatus | null {
  if (!dto || typeof dto !== 'object') return null;
  const body = dto as Record<string, unknown>;
  if (typeof body['available'] !== 'boolean' || typeof body['online'] !== 'boolean') return null;
  const apps = Array.isArray(body['apps']) ? body['apps'] : [];
  const system = body['system'];
  const mouse = parseMouse(body['mouse']);
  const power = parsePower(body['power']);
  const agentId = parseName(body['agentId']);
  const name = parseName(body['name']);
  const pcs = parsePcs(body['pcs']);
  const nearby = parseNearby(body['nearby']);
  const protector = body['startupProtector'];
  return {
    available: body['available'],
    online: body['online'],
    apps: apps.flatMap((item): PcFavorite[] => {
      const app = item as Record<string, unknown> | null;
      return app && typeof app['id'] === 'string' && typeof app['label'] === 'string'
        ? [{ id: app['id'], label: app['label'] }]
        : [];
    }),
    // Uma API de antes não manda a lista: sem ela, o PC não declarou nada além do básico.
    capabilities: Array.isArray(body['capabilities'])
      ? body['capabilities'].filter((item): item is string => typeof item === 'string')
      : [],
    volume: parseVolume(body['volume']),
    ...(system === 'windows' || system === 'macos' || system === 'linux' ? { system } : {}),
    ...(mouse ? { mouse } : {}),
    ...(power ? { power } : {}),
    ...(agentId ? { agentId } : {}),
    ...(name ? { name } : {}),
    ...(pcs.length > 0 ? { pcs } : {}),
    ...(nearby.length > 0 ? { nearby } : {}),
    ...(protector === 'pin' || protector === 'password' || protector === 'usb'
      ? { startupProtector: protector }
      : {}),
  };
}

/** O volume do corpo de `/pc/status`: só um nível inteiro de 0 a 100 e um mudo de verdade valem; o resto é "sem leitura". */
function parseVolume(raw: unknown): PcVolumeLevel | null {
  if (!raw || typeof raw !== 'object') return null;
  const volume = raw as Record<string, unknown>;
  const level = volume['level'];
  const muted = volume['muted'];
  if (typeof level !== 'number' || !Number.isInteger(level) || level < 0 || level > 100)
    return null;
  if (typeof muted !== 'boolean') return null;
  return { level, muted };
}

/**
 * Se a PRÓPRIA conta tem um computador seu com o controle do PC ligado (a API nunca mostra o PC de outra pessoa). A Início usa para decidir se o cartão ainda é "Em Breve"; a tela
 * do módulo usa o mesmo estado para saber se o computador está conectado e quais favoritos oferecer. Fica em `core/` porque
 * os dois lados (Início e módulo) precisam dele e um módulo nunca importa de outro.
 *
 * A leitura é sempre da API (nada guardado neste aparelho): sem resposta, o estado fica como estava. Antes da primeira
 * leitura nada é afirmado: o cartão segue como planejado.
 */
@Injectable({ providedIn: 'root' })
export class PcAvailability {
  private readonly http = inject(PcHttp);
  private readonly choice = inject(PcChoice);
  /** O computador é o desta conta e o escolhido: outra conta ou outro PC nunca herda o estado do anterior. */
  private readonly current = linkedSignal<string, PcStatus | null>({
    source: () => this.choice.scope(),
    computation: () => null,
  });

  /** Reads are numbered as they leave; two may be on their way at once and answer out of order. */
  private started = 0;
  private readonly applied = signal(0);
  /** The number of the read the state came from (0 before the first one). */
  readonly lastRead = this.applied.asReadonly();

  /** Existe um computador com o controle ligado? Só `true` depois de a API dizer que sim. */
  readonly available = computed(() => this.current()?.available === true);
  readonly online = computed(() => this.current()?.online === true);
  readonly apps = computed(() => this.current()?.apps ?? []);
  readonly capabilities = computed(() => this.current()?.capabilities ?? []);
  /** O volume de agora do PC, ou `null` sem leitura. */
  readonly volume = computed(() => this.current()?.volume ?? null);
  /** A última contagem que não terminou no pedido, ou `null`. */
  readonly power = computed(() => this.current()?.power ?? null);
  /** `null` até a primeira leitura bem-sucedida. */
  readonly status = this.current.asReadonly();
  /** The PC that gets the commands: the chosen one, or the default the API reported. */
  readonly inUse = computed(() => this.choice.id() ?? this.current()?.agentId ?? null);

  /** How many reads have left: a later state with a higher `lastRead` was asked after this moment. */
  readsStarted(): number {
    return this.started;
  }

  /**
   * Relê o estado. Devolve `false` quando a API não respondeu (rede, sessão, sem permissão): o estado anterior fica. Uma
   * resposta que sai de uma conta e chega depois de a aba trocar para outra é descartada: o status e os favoritos do PC
   * de uma pessoa nunca aparecem para a seguinte. O mesmo vale para a troca de PC, que antes espera o anterior soltar tudo.
   * An answer older than the state already shown is dropped too, and returns `true`: the API answered, with something newer.
   */
  async refresh(): Promise<boolean> {
    while (this.choice.leaving) await this.choice.leaving;
    const scope = this.choice.scope();
    const chosen = this.choice.current();
    const stale = () => this.choice.scope() !== scope || this.choice.id() !== (chosen?.id ?? null);
    const order = ++this.started;
    try {
      const parsed = await this.read();
      if (!parsed || stale()) return false;
      if (this.takeTurn(order)) this.accept(parsed, chosen);
      return true;
    } catch (error) {
      if (!stale() && order < this.applied()) return true;
      const missing = error instanceof HttpErrorResponse && error.status === 404;
      return missing && chosen !== null && !stale() ? this.confirmRemoved(chosen, stale) : false;
    }
  }

  /** Makes `pc` the one this device controls. The PC already in use is only remembered: nothing is interrupted. */
  use(pc: ChosenPc): Promise<boolean> {
    const samePc = this.choice.id() === null && this.current()?.agentId === pc.id;
    this.choice.choose(pc, { samePc });
    return this.refresh();
  }

  /** Whether the answer of this read is newer than the state shown; if so, it becomes the last one applied. */
  private takeTurn(order: number): boolean {
    if (order < this.applied()) return false;
    this.applied.set(order);
    return true;
  }

  private async read(pc?: null): Promise<PcStatus | null> {
    return parsePcStatus(await firstValueFrom(this.http.get<unknown>('status', { pc })));
  }

  private accept(status: PcStatus, chosen: ChosenPc | null): void {
    if (chosen === null || status.agentId === chosen.id) {
      this.current.set(status);
      if (chosen && status.name && status.name !== chosen.name) {
        this.choice.choose({ id: chosen.id, name: status.name }, { samePc: true });
      }
      return;
    }
    // The chosen PC does not answer for itself (its control is switched off). While there are others to pick, it is a PC
    // that is off, never the state of another one; without them there is no PC at all, as today.
    this.current.set(
      status.pcs || status.available
        ? {
            available: true,
            online: false,
            apps: [],
            capabilities: [],
            volume: null,
            agentId: chosen.id,
            name: chosen.name,
            ...(status.pcs ? { pcs: status.pcs } : {}),
          }
        : status,
    );
  }

  /** A single 404 may be passing: the choice is only forgotten when the account's own list no longer has that PC. */
  private async confirmRemoved(chosen: ChosenPc, stale: () => boolean): Promise<boolean> {
    const order = ++this.started;
    try {
      const status = await this.read(null);
      if (!status || stale() || status.pcs?.some((pc) => pc.id === chosen.id)) return false;
      this.choice.forget();
      const scope = this.choice.scope();
      await this.choice.leaving;
      if (this.choice.scope() !== scope || this.choice.id() !== null) return false;
      if (this.takeTurn(order)) this.current.set(status);
      return true;
    } catch {
      return false;
    }
  }
}
