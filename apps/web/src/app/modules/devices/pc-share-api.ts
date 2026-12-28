import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../core/api/generated/schema';
import { problemOf } from '../../core/auth/api-problem';
import { pcUrl } from '../../core/direct/pc-http';

/** O que o dono pode ligar e desligar para cada pessoa; o controle (mouse, teclado e mídia) vai sempre junto. */
export type PcShareOption = 'screen' | 'power';
export type PcShareScope = 'control' | PcShareOption;

type Schemas = components['schemas'];
type Scoped<T> = Readonly<Omit<T, 'scopes'>> & { readonly scopes: readonly PcShareScope[] };

export type PcShareLink = Scoped<Schemas['PcShareLinkSummary']>;
/** Um passo do computador compartilhado: quem agiu e, quando houve, sobre quem. */
export type PcHistoryItem = Readonly<Schemas['PcHistoryItem']>;

/** A lista completa que a API pede: o controle e as opções ligadas, sempre na mesma ordem. */
export function scopesWith(options: ReadonlySet<PcShareOption>): readonly PcShareScope[] {
  return ['control', ...(['screen', 'power'] as const).filter((option) => options.has(option))];
}

/** Só o que esta versão do app conhece. */
export function optionsOf(scopes: readonly string[]): ReadonlySet<PcShareOption> {
  return new Set((['screen', 'power'] as const).filter((option) => scopes.includes(option)));
}

function scoped<T extends { scopes: string[] }>(item: T): Scoped<T> {
  return { ...item, scopes: scopesWith(optionsOf(item.scopes)) };
}

/**
 * O compartilhamento de um computador da conta: os links que esperam e o histórico. O computador vai no caminho, e nunca o
 * escolhido no controle.
 */
@Injectable({ providedIn: 'root' })
export class PcShareApi {
  private readonly http = inject(HttpClient);

  /** A API sabe compartilhar este computador? Uma recusa ou uma rota que não existe diz que não; ficar sem resposta, não. */
  async offered(pcId: string): Promise<boolean> {
    try {
      await this.links(pcId);
      return true;
    } catch (error) {
      const problem = problemOf(error);
      return problem !== null && (problem.isNetwork || problem.status >= 429);
    }
  }

  async links(pcId: string): Promise<readonly PcShareLink[]> {
    const { items } = await firstValueFrom(
      this.http.get<Schemas['PcShareLinkList']>(url(pcId, 'share-links')),
    );
    return items.map(scoped);
  }

  /** O que aconteceu com o compartilhamento e o que as outras pessoas fizeram no computador, do mais novo ao mais antigo. */
  async history(pcId: string): Promise<readonly PcHistoryItem[]> {
    const { items } = await firstValueFrom(
      this.http.get<Schemas['PcHistory']>(url(pcId, 'history')),
    );
    return items;
  }
}

function url(pcId: string, ...rest: readonly string[]): string {
  return pcUrl(['pcs', pcId, ...rest].map(encodeURIComponent).join('/'));
}
