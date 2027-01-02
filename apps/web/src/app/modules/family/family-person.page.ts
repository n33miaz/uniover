import { NgTemplateOutlet } from '@angular/common';
import { Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { problemOf } from '../../core/auth/api-problem';
import { QrCode } from '../../core/auth/qr/qr-code';
import { registerUnsavedWork } from '../../core/pwa/unsaved-work';
import { SessionState } from '../../core/session/session-state';
import { ClockService } from '../../core/time/clock.service';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';
import { SlideSwitch } from '../../shared/ui/slide-switch';
import { untilText } from '../../shared/ui/received-from';
import { FamilyApi, familyError, type Household, type Kind } from './family-api';
import type { Member, Offer, Share } from './family-api';
import { FamilyActivity } from './family-activity';
import { FamilyAsk } from './family-ask';
import { FamilyConfirm } from './family-confirm';
import { FamilyLength } from './family-length';
import { LINKS } from './family-links';
import { FirstOpening } from './family-motion';
import { FamilyShape } from './family-shape';
import {
  firstShares,
  givable,
  offersOf,
  onlyForPerson,
  sameShares,
  shareOf,
  usedBy,
} from './family-shares';
import { FamilyThings } from './family-things';
import { FamilyTime } from './family-time';
import { familyLink, initialOf } from './family-words';

/** The name that the API accepts for a family has at most this many characters. */
const NAME_MAX = 40;
const FOREVER = 'forever';

/**
 * "Convidar", and the same three choices for a person who is already in: who, what and until when. It also changes what the
 * whole family uses. A module opens "Convidar" with one of its things already chosen: `?modulo=module:tv&coisa=<id>`, the module
 * and the id of `GET /things`; one that cannot be given is as if it were not there. Nothing is sent before the button; the
 * link is shown once and lives only in this screen.
 */
@Component({
  selector: 'app-family-person-page',
  imports: [
    FamilyActivity,
    FamilyAsk,
    FamilyConfirm,
    FamilyLength,
    FamilyThings,
    FamilyTime,
    FamilyShape,
    LoadingFrame,
    NgTemplateOutlet,
    QrCode,
    RouterLink,
    SlideSwitch,
  ],
  host: {
    'data-screen-ready': 'home',
    '[class.ui-stagger]': 'entering',
    '(change)': 'changed = $event.target',
  },
  templateUrl: './family-person.page.html',
  styleUrls: ['./family.css', '../../shared/ui/slide-switch.css'],
})
export class FamilyPersonPage {
  private readonly api = inject(FamilyApi);
  private readonly router = inject(Router);
  private readonly session = inject(SessionState);
  private readonly now = inject(ClockService).now;
  private readonly route = inject(ActivatedRoute).snapshot;
  private readonly confirm = viewChild.required(FamilyConfirm);

  protected readonly mode = this.route.data['mode'] as 'invite' | 'family' | 'person';
  /** The groups come in one after the other only the first time. */
  protected readonly entering = inject(FirstOpening).take(this.mode);
  protected readonly state = signal<'loading' | 'failed' | 'gone' | 'ready'>('loading');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The error is about the links that wait: the way to them goes with it. */
  protected readonly tooManyLinks = signal(false);
  protected readonly links = LINKS;
  protected readonly removing = signal(false);
  protected readonly link = signal<string | null>(null);
  protected readonly copied = signal(false);
  protected readonly canSend = typeof navigator.share === 'function';

  private readonly own = signal<Household | null>(null);
  private readonly all = signal<readonly Offer[]>([]);
  protected readonly member = signal<Member | null>(null);
  protected readonly offers = computed(() => offersOf(this.all()));
  /** What the family uses, without what can no longer be given. */
  private readonly ofFamily = computed(() => givable(this.own()?.shares ?? [], this.all()));

  protected readonly kind = signal<Kind>('family');
  protected readonly shares = signal<readonly Share[]>([]);
  protected readonly length = signal(FOREVER);

  /** The thing that the address chose, when the account can give it. */
  protected readonly chosen = computed(() => {
    const { queryParamMap } = this.route;
    return this.mode === 'invite'
      ? shareOf(this.offers(), queryParamMap.get('modulo'), queryParamMap.get('coisa'))
      : null;
  });

  /** Nobody of the family and nothing given yet: what is chosen now is what the family will use. */
  private readonly first = computed(() => {
    const own = this.own();
    const people = own?.members.some(({ isOwner, kind }) => !isOwner && kind === 'family');
    return !own?.shares?.length && !people;
  });
  /** The rows of the person: for a guest, all of them; in the family, only what is not the same. */
  private readonly forPerson = computed(() =>
    this.kind() === 'guest' ? [...this.shares()] : onlyForPerson(this.shares(), this.ofFamily()),
  );
  protected readonly differs = computed(
    () =>
      this.kind() === 'family' &&
      this.forPerson().length > 0 &&
      (this.mode === 'person' || (this.mode === 'invite' && !this.first())),
  );
  protected readonly until = computed(() => {
    const until = this.member()?.until;
    return until ? untilText(until, this.now()) : null;
  });

  /** A TV added through a PC of the family does not leave with the access: who pauses or removes is told. */
  protected readonly usesPc = computed(() => {
    const member = this.member();
    return (
      !!member &&
      usedBy(member.kind as Kind, member.shares ?? [], this.ofFamily()).some(
        ({ module }) => module === 'module:pc',
      )
    );
  });

  /** Only what changed for the person: sending the same length again would start the time over. */
  private readonly change = computed(() => {
    const member = this.member();
    if (!member) return {};
    const before = usedBy(member.kind as Kind, member.shares ?? [], this.ofFamily());
    const same =
      member.kind === this.kind() && sameShares(givable(before, this.all()), this.shares());
    return {
      ...(member.kind === this.kind() ? {} : { kind: this.kind() }),
      ...((member.length ?? FOREVER) === this.length() ? {} : { length: this.length() }),
      ...(same || sameShares(member.shares ?? [], this.forPerson())
        ? {}
        : { shares: this.forPerson() }),
    };
  });
  /** There is something to save. An invite always has its button, so that the way to the link is in sight. */
  protected readonly toSave = computed(() => {
    if (this.mode === 'person') return Object.keys(this.change()).length > 0;
    return this.mode === 'invite' || !sameShares(this.shares(), this.ofFamily());
  });
  protected readonly canSave = computed(
    () => !this.busy() && (this.mode !== 'invite' || this.shares().length > 0),
  );

  protected readonly initial = computed(() => initialOf(this.member()?.displayName ?? ''));
  private readonly bar = viewChild<ElementRef<HTMLElement>>('bar');
  private readonly reduced = inject(PrefersReducedMotion).reduced;
  /** The last field that changed: the button that appears because of it must not cover it. */
  protected changed: EventTarget | null = null;

  constructor() {
    effect(() => {
      const bar = this.bar()?.nativeElement;
      if (bar) this.keepInSight(bar);
    });
    registerUnsavedWork(() => this.link() !== null, 'secret');
    void this.load();
  }

  private keepInSight(bar: HTMLElement): void {
    const field = this.changed instanceof Element ? this.changed : null;
    const row = field?.closest('.ui-row') ?? field;
    if (!row?.isConnected) return;
    // The button is still opening: what counts is the height of what is inside it.
    const height = bar.querySelector('.save-body')?.getBoundingClientRect().height ?? 0;
    const hidden = row.getBoundingClientRect().bottom - (window.innerHeight - height);
    if (hidden <= 0) return;
    window.scrollBy({ top: hidden, behavior: this.reduced() ? 'auto' : 'smooth' });
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    try {
      const [{ own }, all] = await Promise.all([this.api.families(), this.api.things()]);
      this.own.set(own);
      this.all.set(all);
    } catch {
      return this.state.set('failed');
    }
    const id = this.route.paramMap.get('id');
    const member = this.own()?.members.find(({ userId, isOwner }) => userId === id && !isOwner);
    if (this.mode === 'person' && !member) return this.state.set('gone');
    this.member.set(member ?? null);
    if (member) {
      this.kind.set(member.kind as Kind);
      this.length.set(member.length ?? FOREVER);
      const used = usedBy(this.kind(), member.shares ?? [], this.ofFamily());
      this.shares.set(givable(used, this.all()));
    } else this.firstChoice();
    this.state.set('ready');
  }

  /** What the family uses; the first time, everything of the holder, except the PCs. */
  protected sameAsFamily(): void {
    this.shares.set(this.first() ? firstShares(this.offers()) : this.ofFamily());
  }

  private firstChoice(): void {
    const chosen = this.chosen();
    if (chosen) this.shares.set([chosen]);
    else if (this.kind() === 'guest') this.shares.set([]);
    else this.sameAsFamily();
  }

  protected pick(kind: Kind): void {
    if (kind === this.kind()) return;
    this.kind.set(kind);
    if (this.mode === 'person') {
      if (kind === 'family') this.sameAsFamily();
      return;
    }
    this.length.set(kind === 'guest' ? 'day' : FOREVER);
    this.firstChoice();
  }

  protected save(): Promise<void> {
    if (this.mode === 'invite') return this.run(() => this.invite());
    return this.run(async () => {
      const id = this.member()?.userId;
      await (id ? this.api.change(id, this.change()) : this.api.setShares(this.shares()));
      await this.back();
    });
  }

  /** Each step is done once, even when the server asks for a confirmation between them. */
  private async invite(): Promise<void> {
    if (!this.own()) {
      const name = this.session.displayName() ?? '';
      const text = $localize`:@@family.name:Família de ${name}:name:`;
      this.own.set(await this.api.create([...text].slice(0, NAME_MAX).join('').trim()));
    }
    const kind = this.kind();
    if (kind === 'family' && this.first()) this.own.set(await this.api.setShares(this.shares()));
    const { token } = await this.api.invite({
      kind,
      length: this.length(),
      shares: this.forPerson(),
    });
    this.link.set(familyLink(token));
  }

  protected pause(): Promise<void> {
    const { userId, paused } = this.member()!;
    return this.run(async () => {
      await this.api.act(userId, paused ? 'resume' : 'pause');
      this.member.update((member) => member && { ...member, paused: !paused });
    });
  }

  protected remove(yes: boolean): Promise<void> | void {
    if (!yes) return this.removing.set(false);
    return this.run(async () => {
      await this.api.act(this.member()!.userId, 'remove');
      await this.back();
    });
  }

  protected async send(url: string): Promise<void> {
    try {
      await (this.canSend ? navigator.share({ url }) : navigator.clipboard.writeText(url));
      this.copied.set(!this.canSend);
    } catch {
      // The person closed the sheet of the device, or the copy was refused: the link is still here.
    }
  }

  protected back(): Promise<boolean> {
    return this.router.navigateByUrl('/familia');
  }

  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.confirm().run(work);
    } catch (error) {
      this.tooManyLinks.set(problemOf(error)?.kind === 'too-many-invites');
      this.error.set(familyError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
