import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';

/** The card used last on this device, by account. The account in the key lets "Sair" erase it. */
const LAST_CARD_PREFIX = 'uniover.home.card.v1.';

@Injectable({ providedIn: 'root' })
export class HomeLastCard {
  private readonly win = inject(DOCUMENT).defaultView;

  read(accountId: string | null): string | null {
    if (accountId === null) return null;
    try {
      return (
        this.win?.localStorage.getItem(LAST_CARD_PREFIX + encodeURIComponent(accountId)) ?? null
      );
    } catch {
      return null;
    }
  }

  write(accountId: string | null, id: string): void {
    if (accountId === null) return;
    try {
      this.win?.localStorage.setItem(LAST_CARD_PREFIX + encodeURIComponent(accountId), id);
    } catch {
      // Blocked or full storage: the home opens on the first card.
    }
  }
}

/** The cards on the screen and whose they are. */
export interface CardList {
  readonly account: string | null;
  readonly ids: readonly string[];
}

/** The current card. Until somebody uses one (`used`), it is whatever comes first. */
export interface CardPlace {
  readonly id: string | null;
  readonly used: boolean;
}

/** Keeps the current card when the list changes; when it is gone, the next one takes its place. */
export function placeIn(
  list: CardList,
  before: { readonly source: CardList; readonly value: CardPlace } | undefined,
  remembered: string | null,
): CardPlace {
  const { ids } = list;
  const used = before?.source.account === list.account && before.value.used ? before : undefined;
  if (!used || used.value.id === null) {
    return remembered !== null && ids.includes(remembered)
      ? { id: remembered, used: true }
      : { id: ids[0] ?? null, used: false };
  }
  if (ids.includes(used.value.id)) return used.value;
  const at = used.source.ids.indexOf(used.value.id);
  const around = [
    ...used.source.ids.slice(at + 1),
    ...used.source.ids.slice(0, Math.max(0, at)).reverse(),
  ];
  const id = around.find((other) => ids.includes(other)) ?? ids[0] ?? null;
  return { id, used: id !== null };
}
