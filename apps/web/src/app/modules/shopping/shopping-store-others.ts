import { signal } from '@angular/core';
import type { Change } from './shopping-model';
import type { ChangesPage } from './shopping-store';

/** Uma pessoa do grupo, como vem no feed. */
interface MemberRow {
  readonly isOwner?: boolean;
  readonly deleted?: boolean;
}

function readIds(value: unknown): readonly string[] {
  if (typeof value !== 'string') return [];
  try {
    const ids: unknown = JSON.parse(value);
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Soma a `others` quem entrou no grupo e tira quem saiu. */
function follow(others: Set<string>, items: readonly Change[]): void {
  for (const change of items) {
    const member = change.entityType === 'member' ? (change.payload as MemberRow | null) : null;
    if (!member || member.isOwner) continue;
    if (member.deleted) others.delete(change.entityId);
    else others.add(change.entityId);
  }
}

/** As pessoas do grupo que não o criaram (para quem o criou, as outras; para as outras, elas mesmas). */
export class GroupOthers {
  /** Há outra pessoa neste grupo (alguém que pode estar mexendo na lista agora). */
  readonly shared = signal(false);
  private ids: ReadonlySet<string> = new Set();
  private missing = false;

  /** O aparelho já leu o feed numa versão que não guardava as pessoas: elas são relidas uma vez (ver `recall`). */
  get unknown(): boolean {
    return this.missing;
  }

  /** O que ficou no aparelho: a linha das pessoas, se há uma, e até onde o feed já foi lido. */
  load(stored: { readonly value: unknown } | undefined, cursor: number): void {
    this.missing = stored === undefined && cursor > 0;
    this.keep(new Set(readIds(stored?.value)));
  }

  /** Como as pessoas ficam depois destas mudanças do feed. Só passa a valer com `keep`, depois de gravado. */
  after(items: readonly Change[]): ReadonlySet<string> {
    const others = new Set(this.ids);
    follow(others, items);
    return others;
  }

  keep(others: ReadonlySet<string>): void {
    this.ids = others;
    this.shared.set(others.size > 0);
  }

  /**
   * As pessoas do grupo, relidas do começo do feed: só acontece uma vez, no aparelho que já tinha passado por elas
   * antes de o app guardá-las. Nada do retrato muda; reler é só olhar de novo o que o servidor já contou.
   */
  async recall(
    changes: (after: number) => Promise<Omit<ChangesPage, 'groupId'>>,
    save: (ids: string) => Promise<unknown>,
  ): Promise<void> {
    const others = new Set<string>();
    let after = 0;
    for (;;) {
      const page = await changes(after);
      follow(others, page.items);
      after = page.nextCursor;
      if (!page.hasMore) break;
    }
    await save(JSON.stringify([...others]));
    this.missing = false;
    this.keep(others);
  }

  /** Troca de grupo: as pessoas do anterior não valem no novo. */
  reset(): void {
    this.keep(new Set());
  }
}
