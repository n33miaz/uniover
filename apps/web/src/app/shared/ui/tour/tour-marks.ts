import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';

export interface TourMark {
  readonly startedAt: string;
  readonly doneAt?: string;
}

export function tourKey(account: string, tourId: string): string {
  return `uniover.tour.${account}.${tourId}.v1`;
}

/** What each account has already seen on this device. Marks only move forward: seen stays seen. */
@Injectable({ providedIn: 'root' })
export class TourMarks {
  private readonly win = inject(DOCUMENT).defaultView;
  /** Holds the marks of this visit when the storage refuses them. */
  private readonly memory = new Map<string, string>();

  get(key: string): string | null {
    try {
      const stored = this.win?.localStorage.getItem(key);
      if (stored != null) return stored;
    } catch {
      // No storage: what this visit remembers.
    }
    return this.memory.get(key) ?? null;
  }

  /** Whether the device kept the value; either way this visit remembers it. */
  set(key: string, value: string): boolean {
    this.memory.set(key, value);
    try {
      this.win?.localStorage.setItem(key, value);
      return this.win?.localStorage.getItem(key) === value;
    } catch {
      return false;
    }
  }

  read(account: string, tourId: string): TourMark | null {
    const raw = this.get(tourKey(account, tourId));
    if (raw === null) return null;
    try {
      const { startedAt, doneAt } = JSON.parse(raw) as Partial<TourMark>;
      return { startedAt: startedAt ?? '', ...(doneAt && { doneAt }) };
    } catch {
      // Unreadable, but there was a mark: the tour has already opened here.
      return { startedAt: '' };
    }
  }

  /** Marks the tour as opened; `false` when the device did not keep the mark. */
  start(account: string, tourId: string): boolean {
    if (this.read(account, tourId)) return true;
    return this.write(account, tourId, { startedAt: new Date().toISOString() });
  }

  done(account: string, tourId: string): void {
    const now = new Date().toISOString();
    const mark = this.read(account, tourId) ?? { startedAt: now };
    if (!mark.doneAt) this.write(account, tourId, { ...mark, doneAt: now });
  }

  private write(account: string, tourId: string, mark: TourMark): boolean {
    return this.set(tourKey(account, tourId), JSON.stringify(mark));
  }
}
