import { DOCUMENT } from '@angular/common';
import {
  Component,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { skip } from 'rxjs';
import { problemOf } from '../../core/auth/api-problem';
import { AuthLayout } from '../../core/auth/auth-layout';
import { AuthMessages } from '../../core/auth/auth-messages';
import { AuthService } from '../../core/auth/auth.service';
import { normalizeDisplayName } from '../../core/auth/display-name';
import { INVITE_SECRET, InviteAccount } from '../../core/auth/invite-account';
import { InviteForm } from '../../core/auth/invite-form';
import { inviteProgress } from '../../core/auth/invite-progress';
import { InviteReady, inviteStep } from '../../core/auth/invite-ready';
import { ModuleRegistry } from '../../core/modules/module-registry';
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
import { SessionState } from '../../core/session/session-state';
import { ClockService } from '../../core/time/clock.service';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { FAMILY_ENTER_PATH, FamilyEnterInvite, FamilyInvitePreview } from './family-enter-invite';
import { EnterRefusal, FAILED, LOST, OVER, refusalOf } from './family-enter-refusal';
import { FAMILY_MODULES, listOf, moduleName, untilText } from './family-words';

/** `new`: there is no session, and the account is chosen or created · `ask`: what the link gives, before the touch. */
type EnterView = 'opening' | 'new' | 'ask' | 'stopped' | 'ready';

/**
 * "Entrar": the link of a family (`/convite?m=familia#secret`), for who has an account and for who has none. The secret leaves
 * the address and the history before anything else and waits in the memory (`FamilyEnterInvite`), also while the person signs
 * in. Nothing is accepted without the touch, because the link works once.
 */
@Component({
  selector: 'app-family-enter-page',
  imports: [AuthLayout, AuthMessages, InviteForm, InviteReady, RouterLink, Skeleton],
  providers: [InviteAccount],
  templateUrl: './family-enter.page.html',
  styleUrl: './family-enter.page.css',
})
export class FamilyEnterPage {
  private readonly invite = inject(FamilyEnterInvite);
  private readonly auth = inject(AuthService);
  private readonly session = inject(SessionState);
  private readonly registry = inject(ModuleRegistry);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly now = inject(ClockService).now;
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly messages = viewChild(AuthMessages);
  private readonly ready = viewChild(InviteReady);

  protected readonly account = inject(InviteAccount);
  protected readonly step = inviteStep(inject(INSTALL_ENV));
  protected readonly signIn = { next: FAMILY_ENTER_PATH };
  protected readonly view = signal<EnterView>('opening');
  protected readonly preview = signal<FamilyInvitePreview | null>(null);
  protected readonly refusal = signal<EnterRefusal | null>(null);
  protected readonly entering = signal(false);
  /** The screen that opens at the end. */
  protected readonly path = signal('/');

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

  constructor() {
    this.open(this.route.snapshot.fragment);
    // Another link opened in the same tab only changes the fragment. The empty one, of the secret leaving, is ignored.
    this.route.fragment
      .pipe(skip(1), takeUntilDestroyed())
      .subscribe((next) => next && this.open(next));
  }

  private open(fragment: string | null): void {
    // All this before any wait or navigation: the secret leaves the address now.
    const malformed = !!fragment && !INVITE_SECRET.test(fragment);
    if (malformed) this.invite.forget();
    else if (fragment) this.invite.keep(fragment);
    if (fragment === null) return void this.start();
    inviteProgress.clear(this.win);
    this.win?.history.replaceState(null, '', FAMILY_ENTER_PATH);
    // The router still holds the address with the fragment, and would put it back after a navigation that failed.
    const forgotten = this.router
      .navigateByUrl(FAMILY_ENTER_PATH, { replaceUrl: true })
      .catch(() => false);
    void this.start(forgotten, malformed);
  }

  protected async start(forgotten?: Promise<unknown>, malformed = false): Promise<void> {
    const attempt = ++this.#attempt;
    this.view.set('opening');
    this.entering.set(false);
    this.preview.set(null);
    this.refusal.set(null);
    this.account.renew();
    await forgotten;
    await this.auth.init();
    if (attempt !== this.#attempt) return;
    if (!this.invite.read()) {
      // The account was already created in this tab: the last step belongs to the page of the invites.
      if (!malformed && inviteProgress.read(this.win) !== null) {
        await this.router.navigateByUrl('/convite', { replaceUrl: true });
        return;
      }
      return this.stop(malformed ? OVER : LOST);
    }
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

  protected async enter(): Promise<void> {
    if (this.entering() || this.account.blocked()) return;
    const attempt = ++this.#attempt;
    this.entering.set(true);
    this.account.renew();
    try {
      await this.invite.accept();
      // The guard of the module asks the permissions, and what was received is not among the ones of before.
      await this.auth.refreshUser('renewal');
      if (attempt !== this.#attempt) return;
      this.path.set(this.pathOf(this.preview()?.modules ?? []));
      this.proceed();
    } catch (error) {
      if (attempt !== this.#attempt) return;
      this.entering.set(false);
      this.fail(error);
    }
  }

  /** Creates the account, which is born in the family. What is not about the link or the family, the form shows. */
  protected readonly create = async (): Promise<boolean> => {
    const secret = this.invite.read();
    if (!secret) return false;
    const { name, email, password } = this.account;
    try {
      await this.auth.acceptFamilyInvite(
        secret,
        normalizeDisplayName(name()),
        email().trim(),
        password(),
      );
    } catch (error) {
      const refusal = refusalOf(problemOf(error), false);
      if (!refusal) throw error;
      this.stop(refusal);
      return false;
    }
    this.finish();
    return true;
  };

  /** The new account has no permission of its own: the ones it has say what was received. */
  private finish(): void {
    this.invite.forget();
    this.path.set(this.pathOf(this.session.user()?.permissions ?? []));
    if (this.step === 'shell' || this.step === 'plain') return this.proceed();
    this.view.set('ready');
    inviteProgress.save(this.win, this.moduleIdOf(this.session.user()?.permissions ?? []));
    afterNextRender(() => this.ready()?.focus(), { injector: this.injector });
  }

  protected proceed(): void {
    // If the screen does not open (no signal), the button works again: the API answers the same acceptance as done.
    void this.router
      .navigateByUrl(this.path(), { replaceUrl: true })
      .finally(() => this.entering.set(false));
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
    } else this.stop(refusalOf(problem, true) ?? FAILED);
  }

  /** With no refusal of the link there is a notice, and what was asked stays on the screen to be repeated. */
  private stop(refusal: EnterRefusal | null): void {
    this.refusal.set(refusal);
    if (refusal?.way === 'home') this.invite.forget();
    if (refusal || !this.preview()) this.view.set('stopped');
    afterNextRender(() => this.messages()?.focus(), { injector: this.injector });
  }
}
