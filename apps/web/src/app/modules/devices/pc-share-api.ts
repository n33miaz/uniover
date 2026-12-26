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
/** `displayName` vem vazio quando a API não soube o nome. */
export type PcMember = Scoped<Schemas['PcMemberSummary']>;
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
 * Quem usa um computador da conta e os links de uso único que o compartilham, como os da TV. O computador vai no caminho, e
 * nunca o escolhido no controle. O segredo de um link só vem na resposta que o cria.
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

  /** O segredo vem só nesta resposta. */
  async createLink(
    pcId: string,
    scopes: readonly PcShareScope[],
  ): Promise<{ readonly id: string; readonly secret: string }> {
    const { id, secret } = await firstValueFrom(
      this.http.post<Schemas['PcShareLinkCreated']>(url(pcId, 'share-links'), { scopes }),
    );
    return { id, secret };
  }

  async revokeLink(pcId: string, linkId: string): Promise<void> {
    await firstValueFrom(this.http.delete(url(pcId, 'share-links', linkId)));
  }

  async members(pcId: string): Promise<readonly PcMember[]> {
    const { items } = await firstValueFrom(
      this.http.get<Schemas['PcMemberList']>(url(pcId, 'members')),
    );
    return items.map(scoped);
  }

  async setScopes(pcId: string, userId: string, scopes: readonly PcShareScope[]): Promise<void> {
    await firstValueFrom(this.http.put(url(pcId, 'members', userId), { scopes }));
  }

  async removeMember(pcId: string, userId: string): Promise<void> {
    await firstValueFrom(this.http.delete(url(pcId, 'members', userId)));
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
