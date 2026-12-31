import { signal } from '@angular/core';
import type { AddPc, TvAddApi } from './tv-add-api';
import { createFailureOf } from './tv-add-failure';

/** As TVs que o passo a passo cria, uma por PC, e os PCs que a API recusou. */
export class TvAddCreations {
  /** A criação de cada PC neste passo a passo, a caminho ou pronta: voltar não a repete. A que falha sai daqui. */
  private readonly creations = new Map<string, Promise<{ id: string }>>();
  /** PCs que a API recusou por já terem TV (409), antes de a lista de TVs deste aparelho saber disso. */
  private readonly refusals = signal<ReadonlySet<string>>(new Set());
  readonly refused = this.refusals.asReadonly();

  /** `onRefused` é chamado depois de o PC entrar nos recusados. */
  constructor(
    private readonly api: Pick<TvAddApi, 'create'>,
    private readonly taken: () => ReadonlySet<string | null>,
    private readonly onRefused: (slug: string) => void,
  ) {}

  has(slug: string): boolean {
    return this.creations.has(slug);
  }

  once({ slug, shared }: AddPc, name: string): Promise<{ id: string }> {
    let request = this.creations.get(slug);
    if (!request) {
      request = this.api.create(slug, name);
      this.creations.set(slug, request);
      // Runs even when the step that asked was left: a refusal that answers late still counts.
      request.catch((error: unknown) => {
        this.creations.delete(slug);
        if (createFailureOf(error) === 'taken' && (shared || !this.taken().has(slug))) {
          this.refuse(slug);
        }
      });
    }
    return request;
  }

  private refuse(slug: string): void {
    this.refusals.update((slugs) => new Set([...slugs, slug]));
    this.onRefused(slug);
  }
}
