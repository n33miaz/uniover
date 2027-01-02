import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { TimeoutError, firstValueFrom, timeout } from 'rxjs';
import { problemOf } from '../auth/api-problem';
import { APP_CONFIG } from '../config/app-config';
import { isTvNotSelected } from './tv-choice';

const BASE = `${APP_CONFIG.apiBase}/v1/tv`;

/** Chave do `sessionStorage` (por aba): as TVs que a pessoa adiou com "Depois" nesta visita. */
export const TV_PERMISSION_DISMISSED_KEY = 'uniover.tv-permission.dismissed';

/** Intervalo e limite da espera pelo aceite na TV (o aviso da TV some depois de ~1 min sem resposta). */
export const GRANT_POLL_MS = 3000;
export const GRANT_TIMEOUT_MS = 70_000;
/** Uma leitura do aceite que não volta neste tempo vale como "ainda não": a próxima confere de novo. */
export const GRANT_READ_MS = 8000;
/** O computador da TV confirma o pedido em até 12 s: passado isto, ninguém vai responder. */
export const ASK_ANSWER_MS = 18_000;

/** Uma TV da conta que ainda precisa do "Permitir" na tela dela. */
export interface PermissionPending {
  readonly tvId: string;
  readonly name: string;
}

/**
 * Como terminou o pedido do aviso:
 * - `asked`: o agente pediu e o aviso está na TV;
 * - `elsewhere`: the PC drives another TV, and nothing was asked;
 * - `offline`: the PC of the TV is off, and nothing was asked;
 * - `gone`: the TV is not of this account any more;
 * - `noanswer`: o servidor ou o computador da TV não respondeu;
 * - `unreachable`: a TV não respondeu ao computador;
 * - `standby`: the TV is off (in standby), and nothing was asked;
 * - `unsupported`: o computador da TV é antigo demais para pedir;
 * - `busy`: o aviso já está na tela da TV;
 * - `noscreen`: o aval do celular ainda não chegou ao computador, e nada foi pedido à TV;
 * - `failed`: qualquer outra falha.
 */
export type PermissionAsk =
  | 'asked'
  | 'elsewhere'
  | 'offline'
  | 'gone'
  | 'noanswer'
  | 'unreachable'
  | 'standby'
  | 'unsupported'
  | 'busy'
  | 'noscreen'
  | 'failed';

function readPending(value: unknown): PermissionPending[] {
  const items = (value as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const pending: PermissionPending[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const dto = item as Record<string, unknown>;
    if (typeof dto['tvId'] === 'string' && dto['tvId'] !== '' && typeof dto['name'] === 'string') {
      pending.push({ tvId: dto['tvId'], name: dto['name'] });
    }
  }
  return pending;
}

function readDismissed(): readonly string[] {
  try {
    const raw = sessionStorage.getItem(TV_PERMISSION_DISMISSED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeDismissed(ids: readonly string[]): void {
  try {
    sessionStorage.setItem(TV_PERMISSION_DISMISSED_KEY, JSON.stringify(ids));
  } catch {
    // Sem armazenamento da aba: o adiamento vale só até recarregar.
  }
}

/**
 * A permissão do UniOver na TV Samsung, do lado de quem a usa. O agente avisa a API quando a TV deixa de reconhecê-lo
 * (e para de tentar, sem pedir de novo em silêncio); aqui a conta descobre isso ao entrar, antes de qualquer tela, e pode
 * pedir o aviso na TV, uma vez, quando alguém está na frente dela. "Depois" adia só nesta visita: na próxima entrada a
 * folha volta enquanto a TV precisar.
 *
 * Falha de rede, servidor dormindo ou qualquer erro nunca prende ninguém: a lista fica vazia e o app segue.
 */
@Injectable({ providedIn: 'root' })
export class TvPermissionService {
  private readonly injector = inject(Injector);

  /** As TVs da conta que precisam do aceite (as que a API disse na última leitura). */
  readonly pending = signal<readonly PermissionPending[]>([]);
  private readonly dismissed = signal<readonly string[]>(readDismissed());
  /** A TV cuja folha a pessoa pediu: passa à frente das outras pendentes. */
  private readonly wanted = signal<string | null>(null);
  /** The TV whose sheet opened by a tap that was already the request: that sheet asks by itself, once. */
  readonly tapped = signal<string | null>(null);
  /** Quantas folhas esperam o aceite agora: a lista não muda debaixo delas. */
  private waiting = 0;
  /** How many requests of the person are on their way, from the tap to the end of the wait. */
  private readonly requests = signal(0);
  readonly following = computed(() => this.requests() > 0);
  /** The last TV that accepted, for who waited for it in another place. */
  readonly accepted = signal<string | null>(null);

  /** A TV de que a folha trata agora: a que a pessoa pediu ou a primeira pendente que ela não adiou. */
  readonly current = computed(() => {
    const open = this.pending().filter((tv) => !this.dismissed().includes(tv.tvId));
    return open.find((tv) => tv.tvId === this.wanted()) ?? open[0] ?? null;
  });

  private get http(): HttpClient {
    return this.injector.get(HttpClient);
  }

  /**
   * Lê o que está pendente; erro de qualquer tipo deixa a lista como estava. Com uma folha esperando o aceite a lista
   * também fica: é a folha que confere o aceite e mostra "Pronto" antes de sair.
   */
  async refresh(): Promise<void> {
    if (this.waiting > 0) return;
    try {
      const dto = await firstValueFrom(this.http.get<unknown>(`${BASE}/permission`));
      if (this.waiting === 0) this.pending.set(readPending(dto));
    } catch {
      // Sem rede ou sem acesso ao módulo: sem folha, e a pessoa segue para o app.
    }
  }

  /**
   * A TV ainda aparece como pendente? Usado para esperar o aceite. Não mexe em `pending`: a folha que espera é a
   * `current`, e tirá-la da lista a faria sumir antes de mostrar "Pronto". Quem fecha a folha lê a lista de novo.
   */
  async stillPending(tvId: string): Promise<boolean> {
    return (await this.listed(tvId)) ?? true;
  }

  /** `null`: the list did not come. */
  private async listed(tvId: string): Promise<boolean | null> {
    try {
      const dto = await firstValueFrom(
        this.http.get<unknown>(`${BASE}/permission`).pipe(timeout(GRANT_READ_MS)),
      );
      return readPending(dto).some((tv) => tv.tvId === tvId);
    } catch {
      return null;
    }
  }

  /**
   * Reads whether the TV still needs the accept. The list may never show a TV that is new, or of another person: being out of
   * it only counts after the TV was seen there, or with the PC connected to the TV.
   */
  acceptReader(tvId: string): () => Promise<boolean> {
    let seen = this.pending().some((tv) => tv.tvId === tvId);
    return async () => {
      const listed = await this.listed(tvId);
      if (listed) seen = true;
      if (listed !== false) return true;
      return !seen && !(await this.connected(tvId));
    };
  }

  private async connected(tvId: string): Promise<boolean> {
    try {
      const state = await firstValueFrom(
        this.http
          .get<{ connection?: unknown }>(`${BASE}/state`, { params: { tvId } })
          .pipe(timeout(GRANT_READ_MS)),
      );
      return state.connection === 'hot';
    } catch {
      return false;
    }
  }

  /** Marks a request of the person until `work` ends: no kept request is sent meanwhile. */
  async follow<T>(work: () => Promise<T>): Promise<T> {
    this.requests.update((count) => count + 1);
    try {
      return await work();
    } finally {
      this.requests.update((count) => count - 1);
    }
  }

  isDismissed(tvId: string): boolean {
    return this.dismissed().includes(tvId);
  }

  /** "Depois": esconde a folha desta TV até a próxima visita ao app. */
  dismiss(tvId: string): void {
    const next = this.dismissed().includes(tvId) ? this.dismissed() : [...this.dismissed(), tvId];
    this.dismissed.set(next);
    writeDismissed(next);
    this.tapped.set(null);
  }

  /**
   * A pessoa quer a folha desta TV agora, mesmo que a tenha adiado nesta visita. `byTap` says that what was tapped was the
   * request itself ("Pedir"), and not a key that failed: only then does the sheet ask by itself. A tap that opens no sheet
   * now is worth nothing later.
   */
  reopen(tvId: string, byTap = false): void {
    const next = this.dismissed().filter((id) => id !== tvId);
    this.wanted.set(tvId);
    this.dismissed.set(next);
    writeDismissed(next);
    this.tapped.set(byTap && this.current()?.tvId === tvId ? tvId : null);
  }

  /** Dispara o aviso "Permitir" na TV pelo computador dela. */
  async ask(tvId: string): Promise<PermissionAsk> {
    try {
      await firstValueFrom(
        this.http
          .post<unknown>(`${BASE}/permission/request`, {}, { params: { tvId } })
          .pipe(timeout(ASK_ANSWER_MS)),
      );
      return 'asked';
    } catch (error) {
      return askFailure(error);
    }
  }

  /**
   * Espera o aceite: confere de tempos em tempos se a TV deixou de precisar. `true` quando ela passou a reconhecer o
   * UniOver; `false` se o tempo acabou (ninguém aceitou na TV) ou se `stop` passou a valer (o aval do celular acabou).
   * `stillNeeded` diz de onde ler o estado; uma leitura que falha ou não volta não estica o prazo.
   */
  async waitForGrant(
    stillNeeded: () => Promise<boolean>,
    options: { intervalMs?: number; timeoutMs?: number; stop?: () => boolean } = {},
  ): Promise<boolean> {
    const interval = options.intervalMs ?? GRANT_POLL_MS;
    const deadline = Date.now() + (options.timeoutMs ?? GRANT_TIMEOUT_MS);
    this.waiting += 1;
    try {
      while (Date.now() < deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, interval));
        if (options.stop?.()) return false;
        if (!(await readWithin(stillNeeded, deadline - Date.now()))) return true;
      }
      return false;
    } finally {
      this.waiting -= 1;
    }
  }
}

/** A leitura do aceite, com prazo: sem resposta (ou com falha) a TV ainda precisa dele. */
async function readWithin(read: () => Promise<boolean>, leftMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), Math.min(GRANT_READ_MS, Math.max(leftMs, 1000)));
  });
  try {
    return await Promise.race([read().catch(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

function askFailure(error: unknown): PermissionAsk {
  if (error instanceof TimeoutError) return 'noanswer';
  const problem = problemOf(error);
  if (problem?.kind === 'permission-unsupported') return 'unsupported';
  if (problem?.kind === 'agent-offline') return 'offline';
  if (problem?.isNetwork || problem?.kind === 'agent-timeout') return 'noanswer';
  if (problem?.status === 404) return 'gone';
  const agentError =
    error instanceof HttpErrorResponse && error.error && typeof error.error === 'object'
      ? (error.error as { agentError?: unknown }).agentError
      : null;
  if (isTvNotSelected(error)) return 'elsewhere';
  if (agentError === 'tv_unreachable') return 'unreachable';
  if (agentError === 'tv_standby') return 'standby';
  if (agentError === 'permission_in_progress') return 'busy';
  if (agentError === 'permission_screen_required') return 'noscreen';
  return 'failed';
}
