import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { listOf } from './family-words';
import { SessionState } from '../../core/session/session-state';
import { ClockService } from '../../core/time/clock.service';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { untilText } from '../../shared/ui/received-from';
import { FamilyApi, familyError, type Household } from './family-api';
import type { Kind, Member, Offer } from './family-api';
import { FamilyAsk } from './family-ask';
import { FamilyBefore } from './family-before';
import { FamilyConfirm } from './family-confirm';
import { extendLabel } from './family-length';
import { FamilyLinks } from './family-links';
import { sharesText, usedBy } from './family-shares';

const DAY = 24 * 60 * 60_000;

/** "Família": what the family uses, each person and until when, the families of others. */
@Component({
  selector: 'app-family-page',
  imports: [
    FamilyAsk,
    FamilyBefore,
    FamilyConfirm,
    FamilyLinks,
    LoadingFrame,
    RouterLink,
    Skeleton,
  ],
  // The drawing of the opening leaves by this mark: an address without one of its own opens with the one of the Início.
  host: { 'data-screen-ready': 'home' },
  templateUrl: './family.page.html',
  styleUrl: './family.css',
})
export class FamilyPage {
  private readonly api = inject(FamilyApi);
  private readonly me = inject(SessionState).accountId;
  private readonly now = inject(ClockService).now;
  private readonly confirm = viewChild.required(FamilyConfirm);

  protected readonly state = signal<'loading' | 'failed' | 'ready'>('loading');
  protected readonly own = signal<Household | null>(null);
  private readonly things = signal<readonly Offer[]>([]);
  private readonly others = signal<readonly Household[]>([]);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The family that the screen asks about leaving. */
  protected readonly asking = signal<string | null>(null);

  protected readonly familyUses = computed(() =>
    sharesText(this.own()?.shares ?? [], this.things()),
  );
  protected readonly people = computed(() =>
    (this.own()?.members ?? [])
      .filter(({ isOwner }) => !isOwner)
      .map((member) => ({
        ...member,
        uses: this.usesOf(member),
        end: member.until ? untilText(member.until, this.now()) : null,
        extend: this.canExtend(member) ? extendLabel(member.length!) : null,
      })),
  );
  protected readonly alsoIn = computed(() =>
    this.others().map(({ id, name, members }) => {
      const mine = members.find(({ userId }) => userId === this.me());
      return {
        id,
        name,
        people: listOf(members.filter((m) => m !== mine).map((m) => m.displayName)),
        end: mine?.until ? untilText(mine.until, this.now()) : null,
        paused: mine?.paused === true,
      };
    }),
  );

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    try {
      const [{ own, others }, things] = await Promise.all([this.api.families(), this.api.things()]);
      this.own.set(own);
      this.others.set(others);
      this.things.set(things);
      this.state.set('ready');
    } catch {
      // After a change, what is on the screen stays there.
      if (this.state() !== 'ready') this.state.set('failed');
    }
  }

  protected retry(): void {
    this.state.set('loading');
    void this.load();
  }

  protected extend(member: Member): Promise<void> {
    return this.run(() => this.api.act(member.userId, 'extend'));
  }

  protected leave(id: string, yes: boolean): Promise<void> | void {
    if (!yes) return this.asking.set(null);
    return this.run(() => this.api.leave(id));
  }

  private usesOf({ kind, shares }: Member): string {
    const own = shares ?? [];
    if (kind === 'family' && own.length === 0) {
      return $localize`:@@family.everything:Tudo da família`;
    }
    return sharesText(usedBy(kind as Kind, own, this.own()?.shares ?? []), this.things());
  }

  /** A chosen day only goes on when it is the last one: before that the API refuses it. */
  private canExtend({ until, length, paused }: Member): boolean {
    if (!until || !length || paused) return false;
    return !length.startsWith('date:') || Date.parse(until) - this.now().getTime() < DAY;
  }

  /** One change at a time: a second touch meanwhile does nothing. */
  private async run(work: () => Promise<unknown>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.confirm().run(work);
      this.asking.set(null);
      await this.load();
    } catch (error) {
      this.error.set(familyError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
