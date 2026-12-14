import { HttpInterceptorFn } from '@angular/common/http';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { finalize } from 'rxjs';
import { QUIET_REQUEST } from '../connectivity/quiet-request';

/**
 * O que impede uma recarga automática: cada motivo é um tipo de trabalho que a recarga perderia ou cortaria.
 * - `form`: editor ou formulário sujo (a pessoa perderia o que digitou);
 * - `request`: escrita em voo desta aba (a recarga a cortaria);
 * - `session`: treino aberto na tela (fica gravado no aparelho e a recarga o retoma, mas a casca não se troca no meio de uma
 *   série ou de um descanso);
 * - `sync`: a fila de saída offline está enviando (o que espera está gravado, mas um envio em curso não se corta);
 * - `secret`: a tela guarda só na memória algo que se vê uma vez ou que não volta (códigos de recuperação, segredo de um
 *   link de redefinição ou convite, um diálogo de confirmação aberto): recarregar ou sair da tela o perde, e não há nada a
 *   salvar nem a perguntar;
 * - `live`: uso ao vivo que a recarga cortaria (comando em voo ou tecla segurada no canal direto, texto ainda no buffer do
 *   teclado remoto, caixa de diálogo aberta ou campo editado pela pessoa).
 */
export type UnsavedReason = 'form' | 'request' | 'session' | 'sync' | 'secret' | 'live';

/** O toque (`isWriting`) deixa de esperar um pedido sem resposta há mais que isto: um envio que nunca termina não o trava. */
export const REQUEST_MAX_AGE_MS = 30_000;
/**
 * A recarga automática não corta uma escrita lenta (um upload), mas também não espera para sempre um pedido pendurado numa
 * rede que não responde (o `HttpClient` não tem prazo): passado este tempo ela deixa de contar.
 */
export const AUTO_REQUEST_MAX_AGE_MS = 5 * 60_000;

/**
 * Registro do "trabalho em curso" da aba. Uma recarga automática (atualização, recuperação de pedaço ausente) só acontece
 * quando ele está vazio: nunca se perde um editor sujo, não se corta um pedido em voo nem se troca a casca no meio de um
 * treino. As fontes são explícitas (nada vigia o `document`):
 * - fontes registradas por telas e serviços (`register`, ou `registerUnsavedWork` em quem tem ciclo de vida), cada uma com o
 *   seu motivo (`UnsavedReason`). Os formulários (`form`) devolvem o sinal de "sujo" de um editor (o valor atual difere do
 *   valor salvo); quem salva precisa devolvê-lo a "limpo" antes de navegar, senão o aviso de versão nova pede "salve ou
 *   descarte" para quem já salvou. Entram o cartão da série com valores digitados e as folhas de peso, medidas, perfil, meta
 *   e edição de série. O treino aberto na tela (`session`) e o envio da fila offline em curso (`sync`) só seguram a recarga
 *   automática: o que eles têm está gravado no aparelho, então o toque no aviso não pergunta nada por causa deles;
 * - escritas (`POST/PUT/PATCH/DELETE`) em voo desta aba, contadas pelo interceptador `unsavedWorkInterceptor` (inclui os envios
 *   da fila, que saem pelo `HttpClient`). Leituras não contam: uma leitura refeita pela página nova não perde nada.
 */
@Injectable({ providedIn: 'root' })
export class UnsavedWork {
  private readonly sources = new Map<() => boolean, UnsavedReason>();
  /** As escritas em voo desta aba e quando cada uma começou. */
  private readonly inFlight = new Map<symbol, number>();
  private readonly afterWritesCallbacks = new Set<() => void>();

  /** Registra uma fonte; devolve a função que a retira (chame ao destruir quem registrou). */
  register(source: () => boolean, reason: UnsavedReason = 'form'): () => void {
    this.sources.set(source, reason);
    return () => this.sources.delete(source);
  }

  /** Marca o início e o fim de uma escrita em voo. */
  beginRequest(): () => void {
    const token = Symbol('request');
    this.inFlight.set(token, Date.now());
    return () => {
      this.inFlight.delete(token);
      if (!this.hasLiveRequest(AUTO_REQUEST_MAX_AGE_MS)) this.flushAfterWrites();
    };
  }

  /** Chama `callback` uma vez, quando a última escrita em voo terminar (quem esperava só por elas pode tentar de novo). */
  afterWrites(callback: () => void): void {
    this.afterWritesCallbacks.add(callback);
  }

  private flushAfterWrites(): void {
    const callbacks = [...this.afterWritesCallbacks];
    this.afterWritesCallbacks.clear();
    for (const callback of callbacks) callback();
  }

  private hasLiveRequest(maxAgeMs: number): boolean {
    const now = Date.now();
    for (const startedAt of this.inFlight.values()) if (now - startedAt < maxAgeMs) return true;
    return false;
  }

  /** As fontes registradas que estão sujas agora (a identidade serve para comparar duas fotografias do estado). */
  dirtySources(): (() => boolean)[] {
    const dirty: (() => boolean)[] = [];
    for (const [source, reason] of this.sources)
      if (reason === 'form' && this.isOn(source)) dirty.push(source);
    return dirty;
  }

  private isOn(source: () => boolean): boolean {
    try {
      return source();
    } catch {
      // Uma fonte defeituosa não derruba a conferência; na dúvida, protege o trabalho.
      return true;
    }
  }

  /** Todos os motivos ativos agora (sem repetição). */
  reasons(): UnsavedReason[] {
    const found = new Set<UnsavedReason>();
    if (this.hasLiveRequest(AUTO_REQUEST_MAX_AGE_MS)) found.add('request');
    for (const [source, reason] of this.sources) if (this.isOn(source)) found.add(reason);
    return [...found];
  }

  /** Há qualquer trabalho em curso: é o que uma recarga automática confere antes de agir. */
  hasUnsaved(): boolean {
    return this.reasons().length > 0;
  }

  /**
   * Trabalho em curso sem nada a salvar nem a decidir: treino aberto, fila offline enviando, segredo só na memória ou uso ao
   * vivo. Uma navegação que não abre por causa dele diz que a versão nova espera a pessoa terminar.
   */
  isInUse(): boolean {
    return this.reasons().some(
      (reason) =>
        reason === 'session' || reason === 'sync' || reason === 'secret' || reason === 'live',
    );
  }

  /**
   * Há algo que só a pessoa pode decidir perder: um editor sujo (`form`). Só ele abre a pergunta do toque no aviso; o treino
   * aberto, a fila em envio e as escritas em voo (que têm espera própria) nunca a abrem.
   */
  needsConfirmation(): boolean {
    return this.reasons().includes('form');
  }

  /**
   * Há escrita em voo (pedido desta aba sem resposta): vale esperar terminar, não perguntar. Um pedido com mais de
   * `REQUEST_MAX_AGE_MS` deixa de valer a espera.
   */
  isWriting(): boolean {
    return this.hasLiveRequest(REQUEST_MAX_AGE_MS);
  }
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Conta as escritas em voo para o `UnsavedWork` (inclui os reenvios da fila offline, que também saem pelo `HttpClient`). */
export const unsavedWorkInterceptor: HttpInterceptorFn = (request, next) => {
  // O envio da telemetria (`QUIET_REQUEST`) é escrita só no nome: nada do que a pessoa fez depende dele, e ele nunca deve segurar uma
  // atualização do app nem a pergunta de "sair da página".
  if (READ_METHODS.has(request.method.toUpperCase()) || request.context.get(QUIET_REQUEST)) {
    return next(request);
  }
  const end = inject(UnsavedWork).beginRequest();
  return next(request).pipe(finalize(end));
};

/**
 * Registra uma fonte pelo tempo de vida de quem a chama (tela ou serviço): sai sozinha quando ele é destruído. Chame num
 * inicializador de campo ou no construtor.
 */
export function registerUnsavedWork(source: () => boolean, reason: UnsavedReason = 'form'): void {
  const stop = inject(UnsavedWork).register(source, reason);
  inject(DestroyRef).onDestroy(stop);
}
