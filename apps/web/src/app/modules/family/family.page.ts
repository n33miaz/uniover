import {
  Component,
  ElementRef,
  Injector,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { ClockService } from '../../core/time/clock.service';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { untilText } from '../../shared/ui/received-from';
import { ModuleIcon } from '../../shared/usage/module-icon';
import { FamilyApi, familyError, type Household } from './family-api';
import type { Member, Offer } from './family-api';
import { FamilyAccounts } from './family-accounts';
import { FamilyAsk } from './family-ask';
import { FamilyBefore } from './family-before';
import { FamilyConfirm } from './family-confirm';
import { extendLabel } from './family-length';
import { FamilyLinks } from './family-links';
import { FirstOpening, focusAfterRow } from './family-motion';
import { FamilyShape } from './family-shape';
import { rowsOf, sharesText } from './family-shares';
import { FAMILY_MODULES, initialOf } from './family-words';

const DAY = 24 * 60 * 60_000;

/**
 * "Família": inviting, each person and until when, what the family uses, the links that wait, the families of others,
 * and, for who administers people, the other accounts.
 */
@Component({
  selector: 'app-family-page',
  imports: [
    FamilyAccounts,
    FamilyAsk,
    FamilyBefore,
    FamilyConfirm,
    ModuleIcon,
    FamilyLinks,
    FamilyShape,
    LoadingFrame,
    RouterLink,
  ],
  // The drawing of the opening leaves by this mark: an address without one of its own opens with the one of the Início.
  host: { 'data-screen-ready': 'home', '[class.ui-stagger]': 'entering' },
  templateUrl: './family.page.html',
  styleUrl: './family.css',
})
export class FamilyPage {
  private readonly api = inject(FamilyApi);
  private readonly me = inject(SessionState).accountId;
  private readonly now = inject(ClockService).now;
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly confirm = viewChild.required(FamilyConfirm);

  /** The groups come in one after the other only the first time. */
  protected readonly entering = inject(FirstOpening).take('home');
  protected readonly state = signal<'loading' | 'failed' | 'ready'>('loading');
  protected readonly own = signal<Household | null>(null);
  private readonly things = signal<readonly Offer[]>([]);
  private readonly others = signal<readonly Household[]>([]);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The family that the screen asks about leaving. */
  protected readonly asking = signal<string | null>(null);

  /** The modules the family uses: an icon for each one, and the names for who does not see them. */
  protected readonly used = computed(() =>
    FAMILY_MODULES.filter((module) => rowsOf(this.own()?.shares ?? [], module).length > 0),
  );
  protected readonly usesName = computed(() => {
    const things = sharesText(this.own()?.shares ?? [], this.things());
    return $localize`:@@family.uses-name:A Família Usa: ${things}:things:`;
  });
  protected readonly people = computed(() =>
    (this.own()?.members ?? [])
      .filter(({ isOwner }) => !isOwner)
      .map((member) => ({
        ...member,
        initial: initialOf(member.displayName),
        end: member.until ? untilText(member.until, this.now()) : null,
        extend: this.canExtend(member) ? extendLabel(member.length!) : null,
      })),
  );
  /** Who is already on the page, for the accounts below not to say it again. */
  protected readonly inFamily = computed(
    () => new Set((this.own()?.members ?? []).map(({ userId }) => userId)),
  );
  protected readonly alsoIn = computed(() =>
    this.others().map(({ id, name, members }) => {
      const mine = members.find(({ userId }) => userId === this.me());
      return {
        id,
        name,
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
    let focusNext: (() => void) | undefined;
    return this.run(async () => {
      await this.api.leave(id);
      focusNext = focusAfterRow(this.host, id, this.injector);
    }).then(() => focusNext?.());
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
