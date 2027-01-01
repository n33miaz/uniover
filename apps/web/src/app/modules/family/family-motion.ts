import { Injectable, type Injector, afterNextRender } from '@angular/core';

/** Which screens of the family were already seen since the app opened: their groups come in one by one only once. */
@Injectable({ providedIn: 'root' })
export class FirstOpening {
  private readonly seen = new Set<string>();

  take(screen: string): boolean {
    const first = !this.seen.has(screen);
    this.seen.add(screen);
    return first;
  }
}

const control = (row: Element | null | undefined) =>
  row?.querySelector<HTMLElement>('a[href], button:not(:disabled)');

/**
 * The button of a row leaves with it, and the focus would fall on the page. Call it while the row is still there, and use the
 * answer after it left: the focus goes to the next row, or to the one before, or to the first control of the page. Who
 * already moved on to another control stays there.
 */
export function focusAfterRow(host: HTMLElement, key: string, injector: Injector): () => void {
  const row = [...host.querySelectorAll<HTMLElement>('[data-row]')].find(
    (item) => item.dataset['row'] === key,
  );
  const stays = (other: Element | null | undefined) =>
    other && !other.classList.contains('leaving') ? other : null;
  const next = stays(row?.nextElementSibling) ?? stays(row?.previousElementSibling);
  const page = host.closest('app-family-page') ?? host;
  return () => {
    // The person may have left the screen while the server answered.
    if (!host.isConnected) return;
    afterNextRender(
      () => {
        const active = document.activeElement;
        if (active && active !== document.body && !row?.contains(active)) return;
        (control(next?.isConnected ? next : null) ?? control(page))?.focus();
      },
      { injector },
    );
  };
}
