import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, effect, inject, signal, untracked } from '@angular/core';
import { Observable, TimeoutError, catchError, firstValueFrom, throwError, timeout } from 'rxjs';
import { ApiProblem, networkProblem, problemOf } from '../../core/auth/api-problem';
import { AUTH_CONFIG, AuthService } from '../../core/auth/auth.service';
import { APP_CONFIG } from '../../core/config/app-config';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { ResumeGrace } from '../../core/connectivity/resume-grace';
import { uuidV7 } from '../../core/offline-queue/uuid-v7';
import { AccountScope } from '../../core/session/account-scope';
import { SessionState } from '../../core/session/session-state';
import { SHOPPING_DB_FACTORY } from './shopping-db';
import type { PendingOperation } from './shopping-model';
import {
  ShoppingStore,
  type ChangesPage,
  type OperationResult,
  type ShoppingTransport,
} from './shopping-store';

const BASE = `${APP_CONFIG.apiBase}/v1/shopping`;

/**
 * De quanto em quanto tempo o feed é consultado logo depois de uma mudança (daqui ou de outra pessoa), com a tela de
 * Compras à vista e outra pessoa no grupo: é o atraso máximo para o que ela fez aparecer aqui enquanto as duas mexem na
 * lista. Fora disso (tela oculta, sem rede, grupo de uma pessoa só) não há consulta nenhuma.
 */
export const LIVE_INTERVAL_MS = 4000;
/** Por quanto tempo depois da última mudança a consulta segue a cada `LIVE_INTERVAL_MS`. */
export const LIVE_FAST_FOR_MS = 3 * 60_000;
/** O intervalo depois disso, enquanto a lista parece parada. */
export const LIVE_SLOW_INTERVAL_MS = 20_000;
/**
 * Sem mudança por este tempo, a consulta para até a pessoa tocar na tela, voltar à aba ou mudar algo: uma aba esquecida
 * aberta não mantém o servidor e o banco acordados o dia todo.
 */
export const LIVE_IDLE_AFTER_MS = 10 * 60_000;

/**
 * A consulta periódica. Ligada (`set`), chama `tick` a cada `LIVE_INTERVAL_MS` nos primeiros minutos depois da última
 * mudança (`changed`), depois a cada `LIVE_SLOW_INTERVAL_MS`, e para de vez passado `LIVE_IDLE_AFTER_MS`; `wake` a
 * retoma. Desligada, não deixa temporizador nenhum para trás.
 */
export class LiveWatch {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wanted = false;
  private lastChange = Date.now();

  constructor(private readonly tick: () => void) {}

  /** Só há o que consultar com outra pessoa no grupo, a tela à vista e rede. */
  set(shared: boolean, visible: boolean, online: boolean): void {
    this.wanted = shared && visible && online;
    if (!this.wanted) this.clear();
    else if (this.timer === null) this.schedule();
  }

  /** Algo mudou na lista (aqui ou no feed): volta a consultar a cada `LIVE_INTERVAL_MS`. */
  changed(): void {
    this.lastChange = Date.now();
    if (!this.wanted) return;
    this.clear();
    this.schedule();
  }

  /** A pessoa está olhando (tocou na tela, voltou à aba): a consulta parada recomeça; a que segue fica como está. */
  wake(): void {
    if (this.wanted && this.timer === null) this.changed();
  }

  stop(): void {
    this.set(false, false, false);
  }

  private schedule(): void {
    const idle = Date.now() - this.lastChange;
    if (idle >= LIVE_IDLE_AFTER_MS) return;
    const delay = idle < LIVE_FAST_FOR_MS ? LIVE_INTERVAL_MS : LIVE_SLOW_INTERVAL_MS;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
      if (this.wanted) this.schedule();
    }, delay);
  }

  private clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

/**
 * O prazo de cada pedido de Compras. Um pedido que fica pendurado (a conexão morreu sem aviso, comum logo ao voltar ao
 * app) prenderia o envio para sempre em "Salvando": passado o prazo, o pedido é cancelado e conta como sem resposta,
 * como uma queda de rede (o envio fica na fila e sai de novo).
 */
export const SHOPPING_REQUEST_TIMEOUT_MS = 15_000;

/** O pedido com prazo: esgotado, é cancelado e vira "sem resposta do servidor". */
function withDeadline<T>(request: Observable<T>): Promise<T> {
  return firstValueFrom(
    request.pipe(
      timeout({ first: SHOPPING_REQUEST_TIMEOUT_MS }),
      catchError((error: unknown) =>
        throwError(() => (error instanceof TimeoutError ? networkProblem() : error)),
      ),
    ),
  );
}

/**
 * O token da conta dona do banco, ou `null` se não há um dela (outra conta entrou noutra aba, a sessão acabou). `fresh`:
 * o servidor recusou o token que foi, e vale pedir outro.
 */
export type AccountBearer = (fresh: boolean) => Promise<string | null>;

/**
 * O pedido com o token da conta dona do banco, como a fila do Treino (`HttpClientQueueTransport`): o `Authorization` é
 * posto aqui, e o interceptador de autenticação só o deixa passar. Sem token desta conta nada sai, e o envio conta como
 * sessão a confirmar (a fila espera). Um 401 tem uma renovação e uma repetição, como no interceptador, só com esta conta.
 */
async function asAccount<T>(
  bearer: AccountBearer,
  request: (headers: { readonly Authorization: string }) => Observable<T>,
): Promise<T> {
  const token = await bearer(false);
  if (token === null) throw new ApiProblem(401, 'unauthenticated', 'Sessão inválida ou expirada.');
  try {
    return await withDeadline(request({ Authorization: `Bearer ${token}` }));
  } catch (error) {
    if (!(error instanceof HttpErrorResponse) || error.status !== 401) throw error;
    const fresh = await bearer(true);
    if (fresh === null) throw error;
    return withDeadline(request({ Authorization: `Bearer ${fresh}` }));
  }
}

/** A conversa com a API: o lote de operações, o feed e o preço da última vez, sempre com o token da conta do banco. */
export function httpShoppingTransport(http: HttpClient, bearer: AccountBearer): ShoppingTransport {
  return {
    send: (operations: readonly PendingOperation[]) =>
      asAccount(bearer, (headers) =>
        http.post<OperationResult[]>(
          `${BASE}/operations`,
          {
            // A hora do envio, no mesmo relógio de `at`: o servidor desconta a diferença entre os dois relógios, então um
            // aparelho com a hora errada não perde (nem ganha) a disputa entre dois preços.
            sentAt: new Date().toISOString(),
            operations: operations.map((operation) => ({
              operationId: operation.id,
              kind: operation.kind,
              id: operation.entityId,
              purchaseId: operation.purchaseId ?? null,
              body: operation.body,
              // Quando a pessoa fez a mudança: entre dois preços digitados sem sinal, o servidor fica com o mais recente.
              at: new Date(operation.createdAt).toISOString(),
            })),
          },
          { headers },
        ),
      ),
    changes: (after: number) =>
      asAccount(bearer, (headers) =>
        http.get<ChangesPage>(`${BASE}/changes`, { params: { after }, headers }),
      ),
    lastPrice: async (productId: string) => {
      const found = await asAccount(bearer, (headers) =>
        http.get<{ unitPrice: number } | null>(`${BASE}/products/${productId}/last-price`, {
          headers,
        }),
      );
      return found?.unitPrice ?? null;
    },
  };
}

/**
 * Compras da conta em uso. Abre o banco da conta (um por conta), lê o que ficou no aparelho e tenta sincronizar; se a
 * conta muda, a anterior sai de cena sem perder a fila dela. As tentativas seguintes saem quando a rede volta, quando a
 * tela reaparece e quando a sessão da conta se confirma. Com outra pessoa no grupo e a tela à vista, o feed também é
 * consultado de tempos em tempos (ver `LiveWatch`), para as duas verem a mesma lista ao mesmo tempo. Vive com a tela (é
 * dela que vem a instância): fora de Compras nada é lido nem enviado.
 */
@Injectable()
export class ShoppingSession {
  private readonly http = inject(HttpClient);
  private readonly account = inject(AccountScope);
  private readonly session = inject(SessionState);
  private readonly auth = inject(AuthService);
  private readonly minLeadMs = inject(AUTH_CONFIG).minLeadMs;
  private readonly openDb = inject(SHOPPING_DB_FACTORY);
  /** O "tem rede" do app, que não cai pelo "offline" de um instante que o navegador diz logo ao voltar. */
  private readonly connectivity = inject(ConnectivityService);
  private readonly grace = inject(ResumeGrace);
  private accountId: string | null = null;
  private readonly live = new LiveWatch(() => void this.store()?.sync());
  /** A tentativa guardada para o fim da carência da volta ao app (ver `holdFailure`). */
  private cancelGraceRetry: (() => void) | null = null;

  /** As Compras da conta em uso, ou `null` enquanto a conta não é conhecida ou o banco dela não foi lido. */
  readonly store = signal<ShoppingStore | null>(null);

  /**
   * O banco do aparelho não abriu (bloqueado, sem espaço, modo privado). Enquanto for verdade a tela diz isso e oferece
   * `retry`, em vez de ficar para sempre na espera.
   */
  readonly failed = signal(false);

  /** Cada abertura leva um número: só a mais recente publica as Compras; a que perdeu a corrida se fecha. */
  private generation = 0;

  constructor() {
    effect(() => {
      const id = this.account.id();
      untracked(() => void this.use(id));
    });
    // A sessão confirmada (o `/me` chegou, o token renovou) libera o envio do que esperava por ela.
    effect(() => {
      this.account.sessionAccount();
      untracked(() => void this.store()?.sync());
    });
    // Outra pessoa entrou no grupo (ou a última saiu): a consulta periódica liga ou desliga.
    effect(() => {
      const shared = this.store()?.shared() ?? false;
      untracked(() => this.watch(shared));
    });
    // Cada mudança vista (escrita daqui, novidade no feed) mantém a consulta no ritmo rápido, ou a retoma se parou.
    effect(() => {
      this.store()?.activity();
      untracked(() => this.live.changed());
    });
    const sync = (): void => void this.store()?.sync();
    const watch = (): void => this.watch(this.store()?.shared() ?? false);
    const touched = (): void => this.live.wake();
    // A rede voltou: envia o que esperava. Vem do estado de conexão do app, que segura o "offline" de um instante da volta.
    effect(() => {
      const online = this.connectivity.online();
      untracked(() => {
        if (online) sync();
        watch();
      });
    });
    // Saiu de vista: a consulta periódica para. A volta é tratada abaixo, pela carência.
    const hidden = (): void => {
      if (document.visibilityState === 'hidden') watch();
    };
    // Voltou ao app (aba de volta à vista ou página restaurada do cache, o caso do Safari do iPhone): a lista guardada já
    // está na tela; o envio e o feed saem em silêncio.
    const offGrace = this.grace.subscribe((event) => {
      if (event !== 'begin') return;
      sync();
      watch();
      this.live.wake();
    });
    document.addEventListener('visibilitychange', hidden);
    document.addEventListener('pointerdown', touched, { passive: true });
    document.addEventListener('keydown', touched);
    inject(DestroyRef).onDestroy(() => {
      offGrace();
      this.cancelGraceRetry?.();
      this.cancelGraceRetry = null;
      document.removeEventListener('visibilitychange', hidden);
      document.removeEventListener('pointerdown', touched);
      document.removeEventListener('keydown', touched);
      this.live.stop();
      this.accountId = null;
      this.generation++;
      this.store()?.close();
    });
  }

  /** Liga a consulta periódica só enquanto ela serve a alguém: grupo com mais gente, tela à vista e rede. */
  private watch(shared: boolean): void {
    this.live.set(shared, document.visibilityState === 'visible', this.connectivity.online());
  }

  /**
   * Falha sem resposta logo ao voltar ao app: a tela fica como estava e a tentativa sai de novo quando a carência acabar;
   * se falhar de novo fora dela, aí sim conta.
   */
  private holdFailure(error: unknown): boolean {
    if (problemOf(error)?.isNetwork !== true || !this.grace.active()) return false;
    this.cancelGraceRetry?.();
    this.cancelGraceRetry = this.grace.afterEnd(() => {
      this.cancelGraceRetry = null;
      void this.store()?.sync();
    });
    return true;
  }

  /** O token da conta, renovado se preciso; `null` se o que há é de outra conta (ver `HttpClientQueueTransport`). */
  private async bearer(accountId: string, fresh: boolean): Promise<string | null> {
    if (fresh) await this.auth.renew();
    else {
      const token = this.session.bearerOf(accountId, Date.now() + this.minLeadMs);
      if (token !== null) return token;
      await this.auth.accessToken();
    }
    return this.session.bearerOf(accountId);
  }

  /** Tenta abrir de novo o banco da conta em uso, depois de uma falha. */
  retry(): void {
    if (this.accountId !== null) void this.open(this.accountId);
  }

  private async use(accountId: string | null): Promise<void> {
    if (accountId === this.accountId) return;
    this.accountId = accountId;
    await this.open(accountId);
  }

  private async open(accountId: string | null): Promise<void> {
    const generation = ++this.generation;
    this.store()?.close();
    this.store.set(null);
    this.failed.set(false);
    if (accountId === null) return;

    let store: ShoppingStore | null = null;
    try {
      const transport = httpShoppingTransport(this.http, (fresh) => this.bearer(accountId, fresh));
      store = new ShoppingStore(this.openDb(accountId), transport, {
        online: () => this.connectivity.online(),
        canSend: () => this.account.isSessionOf(accountId),
        now: () => Date.now(),
        newId: uuidV7,
        holdFailure: (error) => this.holdFailure(error),
      });
      await store.load();
    } catch {
      // Sem armazenamento no aparelho: nada de lista que não guarda. A tela diz o que houve e oferece tentar de novo.
      store?.close();
      if (generation === this.generation) this.failed.set(true);
      return;
    }
    if (generation !== this.generation) {
      store.close();
      return;
    }
    this.store.set(store);
    void store.sync();
  }
}
