import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink, UrlTree } from '@angular/router';
import { skip } from 'rxjs';
import { problemOf } from '../../core/auth/api-problem';
import { AuthLayout } from '../../core/auth/auth-layout';
import { AuthMessages } from '../../core/auth/auth-messages';
import { AuthState } from '../../core/auth/auth-state';
import { AuthService } from '../../core/auth/auth.service';
import { normalizeDisplayName } from '../../core/auth/display-name';
import { INVITE_SECRET, InviteAccount } from '../../core/auth/invite-account';
import { InviteForm } from '../../core/auth/invite-form';
import { inviteProgress } from '../../core/auth/invite-progress';
import { InviteReady, inviteStep } from '../../core/auth/invite-ready';
import { ModuleRegistry } from '../../core/modules/module-registry';
import { AppHandover } from '../../core/native/app-handover/app-handover.service';
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
import { SessionState } from '../../core/session/session-state';
import { ClockService } from '../../core/time/clock.service';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { untilText } from '../../shared/ui/received-from';
import { FamilyEnterInvite, FamilyInvitePreview } from './family-enter-invite';
import {
  ENTER_LINKS,
  type EnterLink,
  type EnterLinkName,
  type OldThing,
  type PcAbout,
  type Received,
  readPcAbout,
} from './family-enter-links';
import {
  CUT_INVITE,
  EnterRefusal,
  FAILED,
  LOST,
  NO_INVITE,
  OVER,
  OVER_INVITE,
  refusalOf,
  thingRefusalOf,
} from './family-enter-refusal';
import { FamilyEnterWho } from './family-enter-who';
import { FAMILY_MODULES, listOf, moduleName } from './family-words';

/** How long the last step stays when it has nothing to read ("Continuar" goes at once). */
const READY_MS = 1_200;
/** How long the form of an invite waits for the server to say that the link is good; after it, the form opens. */
export const PREVIEW_WAIT_MS = 2_000;

/** `new`: there is no session, and the account is chosen or created · `ask`: what the link gives, before the touch. */
type EnterView = 'opening' | 'new' | 'ask' | 'stopped' | 'ready';
/** `signed-in`: an account is open in this browser, and the one of the invite would take its place. */
type EnterScene = EnterView | 'signed-in';

/**
 * "Entrar": the one page of every link, for who has an account and for who has none: the family (`/convite?m=familia#secret`),
 * the invite that creates an account (`/convite`) and one TV, one PC or the shopping list (`ENTER_LINKS`, by the `data.link` of
 * the route). The secret leaves the address and the history before anything else and waits in the memory (`FamilyEnterInvite`),
 * also while the person signs in. Nothing is accepted without the touch, because the link works once; only the shopping list
 * is entered by its link alone.
 */
@Component({
  selector: 'app-family-enter-page',
  imports: [
    AuthLayout,
    AuthMessages,
    AuthState,
    FamilyEnterWho,
    InviteForm,
    InviteReady,
    NgTemplateOutlet,
    RouterLink,
    Skeleton,
  ],
  providers: [InviteAccount],
  templateUrl: './family-enter.page.html',
  styleUrl: './family-enter.page.css',
})
export class FamilyEnterPage {
  private readonly invite = inject(FamilyEnterInvite);
  private readonly auth = inject(AuthService);
  protected readonly session = inject(SessionState);
  private readonly registry = inject(ModuleRegistry);
  private readonly handover = inject(AppHandover);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly now = inject(ClockService).now;
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly messages = viewChild(AuthMessages);
  private readonly state = viewChild(AuthState);
  private readonly ready = viewChild(InviteReady);
  private readonly title = viewChild<ElementRef<HTMLElement>>('title');

  private readonly name = (this.route.snapshot.data['link'] ?? 'family') as EnterLinkName;
  protected readonly link: EnterLink = ENTER_LINKS[this.name];
  protected readonly thing: OldThing | null = this.link.thing ?? null;
  /** The invite that creates an account, whoever opens it: it asks no session. */
  protected readonly forAccount = this.name === 'account';
  /** The browser came back from the button that opens the app: there was no app to open. */
  protected readonly withoutApp =
    this.forAccount && this.route.snapshot.queryParamMap.has(this.handover.mark);

  protected readonly account = inject(InviteAccount);
  protected readonly step = inviteStep(inject(INSTALL_ENV));
  protected readonly signIn = { next: this.link.path };
  protected readonly view = signal<EnterView>('opening');
  protected readonly preview = signal<FamilyInvitePreview | null>(null);
  protected readonly refusal = signal<EnterRefusal | null>(null);
  protected readonly entering = signal(false);
  /** The last step goes on by itself. */
  protected readonly leaving = signal(false);
  /** The screen that opens at the end; `null` when an invite names none. */
  protected readonly path = signal<string | null>(null);
  /** The module that an invite of an account names (`?m=tv`). */
  private readonly invited = signal<{ id: string; title: string; path: string } | null>(null);
  protected readonly pc = signal<PcAbout | null>(null);

  /** The open account that the person agreed to leave for a new one; `null` while nobody was asked. */
  private readonly leavingAccount = signal<string | null>(null);
  /** The form is being sent, or was accepted: the session that appears now is the one of the new account. */
  private readonly creating = signal(false);

  /** The account open in this browser. Before the server answers, the one it remembers; `null` when there is none. */
  private readonly openAccount = computed(() => {
    const known = this.session.accountId();
    switch (this.auth.status()) {
      case 'authenticated':
        return known ?? this.session.sessionAccountId() ?? '';
      case 'anonymous':
        return null;
      default:
        return known;
    }
  });
  private readonly wouldReplace = computed(() => {
    const open = this.openAccount();
    return open !== null && open !== this.leavingAccount();
  });
  protected readonly scene = computed<EnterScene>(() => {
    const view = this.view();
    if (view !== 'new' || !this.forAccount || this.creating() || !this.wouldReplace()) return view;
    return this.auth.status() === 'unknown' ? 'opening' : 'signed-in';
  });

  /** What the link of a PC lets the person do. */
  protected readonly allowed = computed(() => {
    const scopes = this.pc()?.scopes ?? [];
    return [
      $localize`:@@pc.join.control:Usar o mouse, o teclado e a mídia`,
      ...(scopes.includes('screen') ? [$localize`:@@pc.join.screen:Ver a tela`] : []),
      ...(scopes.includes('power') ? [$localize`:@@pc.join.power:Desligar e reiniciar`] : []),
    ];
  });

  protected readonly lead = computed(() => {
    const invited = this.invited();
    return invited
      ? $localize`:@@auth.invite.module-lead:Seu convite para usar ${invited.title}:title:: crie a conta e entre em seguida.`
      : $localize`:@@auth.invite.lead:Seu convite para o UniOver: crie a conta e entre em seguida.`;
  });
  protected readonly uses = computed(() => {
    const names = (this.preview()?.modules ?? []).map(moduleName);
    const inOrder = FAMILY_MODULES.map(moduleName).filter((name) => names.includes(name));
    return inOrder.length > 0 ? listOf(inOrder) : $localize`:@@family.nothing:Nada por enquanto`;
  });
  protected readonly until = computed(() => {
    const until = this.preview()?.until;
    return until ? untilText(until, this.now()) : $localize`:@@family.length.forever:Para sempre`;
  });
  protected readonly banner = computed(() => this.refusal()?.banner ?? this.account.banner());
  protected readonly way = computed(() => this.refusal()?.way ?? 'retry');

  /** The current attempt: the answer about an earlier link no longer changes the screen. */
  #attempt = 0;
  /** The link was accepted: what is left is to open the screen. */
  #entered = false;
  #going = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.open(this.route.snapshot.fragment);
    // Another link opened in the same tab only changes the fragment. The empty one, of the secret leaving, is ignored.
    this.route.fragment
      .pipe(skip(1), takeUntilDestroyed())
      .subscribe((next) => next && this.open(next));
    // The account left this browser: the last step is not of who comes next.
    effect(() => {
      if (this.view() !== 'ready' || this.auth.status() !== 'anonymous') return;
      inviteProgress.clear(this.win);
      this.stop(this.forAccount ? NO_INVITE : LOST);
    });
    // The links of one thing keep the focus they had.
    effect(() => {
      if (this.thing || !['new', 'ask', 'signed-in'].includes(this.scene())) return;
      afterNextRender(() => this.title()?.nativeElement.focus(), { injector: this.injector });
    });
    inject(DestroyRef).onDestroy(() => {
      this.#attempt++;
      clearTimeout(this.#timer);
      // The invite of an account asks for no sign-in, so it does not wait for anybody to come back.
      if (this.forAccount) this.invite.forget();
    });
  }

  private open(fragment: string | null): void {
    // All this before any wait or navigation: the secret leaves the address now.
    const [secret, about = null] = (this.name === 'pc' && fragment?.split('.', 2)) || [fragment];
    const malformed = !!secret && !INVITE_SECRET.test(secret);
    const { path } = this.link;
    if (malformed) this.invite.forget();
    else if (secret) {
      const module = this.forAccount ? this.route.snapshot.queryParamMap.get('m') : about;
      this.invite.keep({ path, secret, about: module });
    }
    this.#entered = false;
    clearTimeout(this.#timer);
    let forgotten: Promise<unknown> | undefined;
    if (fragment !== null || this.withoutApp) {
      if (fragment !== null) inviteProgress.clear(this.win);
      this.win?.history.replaceState(null, '', path);
      // The router still holds the address with the fragment, and would put it back after a navigation that failed.
      forgotten = this.router.navigateByUrl(path, { replaceUrl: true }).catch(() => false);
    }
    if (this.forAccount) this.startAccount(malformed);
    else void this.start(forgotten, malformed);
  }

  /** With a link, the server says first whether it is over (`askAccount`). */
  private startAccount(malformed: boolean): void {
    const attempt = ++this.#attempt;
    this.refusal.set(null);
    this.leavingAccount.set(null);
    this.creating.set(false);
    void this.auth.init();
    this.account.renew();
    const link = this.invite.read(this.link.path);
    const done = link || malformed ? null : inviteProgress.read(this.win);
    this.invited.set(this.findModule(link ? link.about : done));
    this.path.set(this.invited()?.path ?? null);
    if (link) return void this.askAccount(link.secret, attempt);
    if (this.withoutApp) this.handover.cameBack();
    if (done !== null) return this.view.set('ready');
    this.stop(malformed ? CUT_INVITE : NO_INVITE);
  }

  /** Only a refusal closes the invite: without an answer, or after the wait, the form opens and the acceptance decides. */
  private async askAccount(secret: string, attempt: number): Promise<void> {
    this.view.set('opening');
    this.#timer = setTimeout(() => this.view.set('new'), PREVIEW_WAIT_MS);
    const over = await this.auth.previewInvite(secret).then(
      () => false,
      (error: unknown) => problemOf(error)?.status === 410,
    );
    if (attempt !== this.#attempt) return;
    if (this.view() === 'opening') {
      clearTimeout(this.#timer);
      if (!over) return this.view.set('new');
    } else if (!over || this.view() !== 'new' || this.touched()) return;
    this.stop(OVER_INVITE);
  }

  /** Something was typed in the form, or it is being sent. */
  private touched(): boolean {
    const { busy, email, password, confirmation } = this.account;
    return busy() || [email, password, confirmation].some((field) => field() !== '');
  }

  protected async start(forgotten?: Promise<unknown>, malformed = false): Promise<void> {
    if (this.#entered) return this.proceed();
    const attempt = ++this.#attempt;
    const { path } = this.link;
    const link = this.invite.read(path);
    this.view.set('opening');
    this.entering.set(false);
    this.preview.set(null);
    this.refusal.set(null);
    this.pc.set(this.name === 'pc' && link ? readPcAbout(link.about) : null);
    this.account.renew();
    await forgotten;
    await this.auth.init();
    if (attempt !== this.#attempt) return;
    if (!this.invite.read(path)) {
      // The account was already created in this tab: the last step belongs to the address of the invites.
      if (!this.thing && !malformed && inviteProgress.read(this.win) !== null) {
        await this.router.navigateByUrl(ENTER_LINKS.account.path, { replaceUrl: true });
        return;
      }
      return this.stop(malformed ? OVER : LOST);
    }
    if (this.thing) return this.startThing(attempt);
    if (this.auth.status() === 'anonymous') return this.view.set('new');
    try {
      const preview = await this.invite.preview();
      if (attempt !== this.#attempt) return;
      this.preview.set(preview);
      this.view.set('ask');
    } catch (error) {
      if (attempt === this.#attempt) this.fail(error);
    }
  }

  /** A thing goes to an account that exists: the sign-in, and the name of a new account, come first and lead back here. */
  private async startThing(attempt: number): Promise<void> {
    const { path } = this.link;
    if (this.auth.status() === 'anonymous') {
      return this.goThrough(this.auth.loginUrlTree(path), attempt);
    }
    await this.auth.ensureUser();
    if (attempt !== this.#attempt) return;
    if (this.session.needsWelcome()) {
      return this.goThrough(this.auth.welcomeUrlTree(path), attempt);
    }
    // The wait that the server asked for, about an earlier link, still runs.
    if (this.account.blocked()) return this.stop(null);
    if (!this.thing!.button) return this.enter();
    this.view.set('ask');
  }

  /** If that screen cannot open (an old shell), the secret is let go: it would hold the reload that fixes it. */
  private async goThrough(screen: UrlTree, attempt: number): Promise<void> {
    try {
      // Cancelled is not a failure: the end of the session also leads to the sign-in, and the link is still good.
      await this.router.navigateByUrl(screen, { replaceUrl: true });
    } catch {
      if (attempt === this.#attempt) this.stop(LOST);
    }
  }

  protected async enter(): Promise<void> {
    if (this.entering() || this.account.blocked()) return;
    if (this.#entered) return this.proceed();
    const attempt = ++this.#attempt;
    this.entering.set(true);
    this.account.renew();
    try {
      if (this.thing) await this.take(this.thing, attempt);
      else {
        await this.invite.accept();
        // The guard of the module asks the permissions, and what was received is not among the ones of before.
        await this.auth.refreshUser('renewal');
      }
      if (attempt !== this.#attempt) return;
      if (!this.thing) this.path.set(this.pathOf(this.preview()?.modules ?? []));
      this.#entered = true;
      this.proceed();
    } catch (error) {
      if (attempt !== this.#attempt) return;
      this.entering.set(false);
      this.fail(error);
    }
  }

  /** Accepts one thing and hands it to its module, so that its screen opens with it. */
  private async take(thing: OldThing, attempt: number): Promise<void> {
    const answer = await this.invite.acceptThing(thing);
    if (attempt !== this.#attempt) return;
    this.invite.forget();
    this.path.set(thing.end);
    const received = this.route.snapshot.data['received'] as Received<unknown> | undefined;
    // Without the piece of the module (no signal) the thing is received all the same, and its list shows it.
    await received?.(this.injector, answer, this.pc()?.owner ?? '').catch(() => undefined);
  }

  /** The person was told which account is open and goes on with a new one. */
  protected createAnother(): void {
    this.leavingAccount.set(this.openAccount());
  }

  /** Creates the account of the invite. What is not about the link or the family, the form shows. */
  protected readonly create = async (): Promise<boolean> => {
    const secret = this.invite.read(this.link.path)?.secret;
    if (!secret) return false;
    // Who is signed in may only be known now, or may have changed in another tab: no account is replaced without the question.
    if (this.auth.status() === 'unknown') await this.auth.init();
    if (this.invite.read(this.link.path)?.secret !== secret) return false;
    if (this.forAccount ? this.wouldReplace() : this.auth.status() === 'authenticated') {
      if (!this.forAccount) void this.start();
      return false;
    }
    const { name, email, password } = this.account;
    this.creating.set(true);
    try {
      if (this.forAccount) await this.auth.acceptInvite(secret, email().trim(), password());
      else {
        await this.auth.acceptFamilyInvite(
          secret,
          normalizeDisplayName(name()),
          email().trim(),
          password(),
        );
      }
    } catch (error) {
      this.creating.set(false);
      const problem = problemOf(error);
      const refusal = this.forAccount
        ? problem?.status === 410 && OVER_INVITE
        : refusalOf(problem, false);
      if (!refusal) throw error;
      this.stop(refusal);
      return false;
    }
    this.finish();
    return true;
  };

  /** A new account of the family has no permission of its own: the ones it has say what was received. */
  private finish(): void {
    this.invite.forget();
    const received = this.session.user()?.permissions ?? [];
    if (!this.forAccount) this.path.set(this.pathOf(received));
    // Only the invite of an account says that it is done where there is nothing else to read.
    if (this.step === 'shell' || (this.step === 'plain' && !this.forAccount)) return this.proceed();
    this.leaving.set(this.step === 'plain');
    this.view.set('ready');
    inviteProgress.save(
      this.win,
      this.forAccount ? (this.invited()?.id ?? null) : this.moduleIdOf(received),
    );
    afterNextRender(() => this.ready()?.focus(), { injector: this.injector });
    if (this.leaving()) this.#timer = setTimeout(() => this.proceed(), READY_MS);
  }

  protected proceed(): void {
    if (this.#going) return;
    this.#going = true;
    clearTimeout(this.#timer);
    const opened = this.router
      .navigateByUrl(this.path() ?? '/', { replaceUrl: true })
      .finally(() => {
        this.#going = false;
        this.entering.set(false);
      });
    // If the screen does not open (no signal), the button works again, and a thing is not accepted twice.
    void (this.thing ? opened.catch(() => this.stop(FAILED)) : opened);
  }

  /** A module that the catalogue has and that has a screen. */
  private findModule(id: string | null) {
    const module = this.registry.find(id ?? '');
    const path = module ? this.registry.path(module) : null;
    return module && path ? { id: module.id, title: module.title, path } : null;
  }

  /** The only module received, or `null`. */
  private moduleIdOf(permissions: readonly string[]): string | null {
    const received = FAMILY_MODULES.filter((module) => permissions.includes(module));
    return received.length === 1 ? received[0].replace('module:', '') : null;
  }

  private pathOf(permissions: readonly string[]): string {
    const module = this.registry.find(this.moduleIdOf(permissions) ?? '');
    return module?.route ?? (module?.slug ? `/${module.slug}` : '/');
  }

  private fail(error: unknown): void {
    const problem = problemOf(error);
    // The session ended on the way: the secret still waits, and the account is chosen again.
    if (problem?.status === 401 && this.auth.status() === 'anonymous') return void this.start();
    if (problem?.isNetwork || problem?.status === 429) {
      this.account.refuse(problem);
      this.stop(null);
    } else if (this.thing) this.stop(thingRefusalOf(problem, this.thing.closed));
    else this.stop(refusalOf(problem, true) ?? FAILED);
  }

  /** With no refusal of the link there is a notice, and what was asked stays on the screen to be repeated. */
  private stop(refusal: EnterRefusal | null): void {
    this.refusal.set(refusal);
    if (refusal?.way === 'home' || refusal?.way === 'account') this.invite.forget();
    if (refusal || this.view() !== 'ask') this.view.set('stopped');
    afterNextRender(() => (this.state() ?? this.messages())?.focus(), { injector: this.injector });
  }
}
