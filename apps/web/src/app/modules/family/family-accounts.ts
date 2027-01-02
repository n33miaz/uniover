import {
  Component,
  ElementRef,
  Injector,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthApi, type GuestInviteSummary, type GuestSummary } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { ClockService } from '../../core/time/clock.service';
import { AdminMark } from '../../shared/ui/admin-mark';
import { untilText } from '../../shared/ui/received-from';
import { familyError } from './family-api';
import { FamilyAsk } from './family-ask';
import { focusAfterRow } from './family-motion';
import { initialOf } from './family-words';

/**
 * "Outras Contas": for who administers people, the accounts that are not in the family and the invites still open. It is read
 * apart, and only then: the family never waits for it, and no other account asks for it.
 */
@Component({
  selector: 'app-family-accounts',
  imports: [AdminMark, FamilyAsk, RouterLink],
  template: `
    @if (failed() || rows().length > 0 || waiting().length > 0) {
      <section class="group ui-collapse" [animate.leave]="'leaving'">
        <div class="ui-collapse-inner">
          <div class="group-body">
            <h2 class="ui-section-label">
              <ng-container i18n="@@family.accounts">Outras Contas</ng-container
              >&ngsp;<app-admin-mark />
            </h2>
            @if (failed()) {
              <p class="ui-notice bad" role="alert" i18n="@@family.accounts.load-failed">
                Não deu para abrir as outras contas.
              </p>
              <button type="button" class="ui-btn block" (click)="load()" i18n="@@family.retry">
                Tentar de Novo
              </button>
            }
            @if (error(); as error) {
              <p class="ui-notice bad" role="alert">{{ error }}</p>
            }
            @if (rows().length > 0) {
              <ul class="ui-group">
                @for (account of rows(); track account.id) {
                  <li>
                    @if (account.removed) {
                      <!-- Without access there is nothing to change: the row only says who it was. -->
                      <div class="ui-row">
                        <span class="ui-tile face" aria-hidden="true">{{ account.initial }}</span>
                        <span class="ui-row-text named">
                          <span class="ui-row-title">{{ account.displayName }}</span>
                          <span class="ui-chip bad" i18n="@@family.accounts.removed"
                            >Acesso Removido</span
                          >
                        </span>
                      </div>
                    } @else {
                      <a
                        class="ui-row"
                        routerLink="/ajustes/pessoas"
                        [queryParams]="{ pessoa: account.id }"
                      >
                        <span class="ui-tile face" aria-hidden="true">{{ account.initial }}</span>
                        <span class="ui-row-text named">
                          <span class="ui-row-title">{{ account.displayName }}</span>
                          @if (account.managesPeople) {
                            <span class="ui-chip accent" i18n="@@family.accounts.manager"
                              >Admin</span
                            >
                          }
                          @if (account.pausedAt) {
                            <span class="ui-chip warn" i18n="@@family.paused">Pausado</span>
                          }
                        </span>
                        <svg class="go" viewBox="0 0 24 24" aria-hidden="true">
                          <path [attr.d]="'M9 6l6 6-6 6'" />
                        </svg>
                      </a>
                    }
                  </li>
                }
              </ul>
            }
            @if (waiting().length > 0) {
              <ul
                class="ui-group"
                aria-label="Convites Abertos"
                i18n-aria-label="@@family.accounts.invites"
              >
                @for (invite of waiting(); track invite.id) {
                  <li [attr.data-row]="invite.id" [animate.leave]="'ui-collapse leaving'">
                    <div class="ui-collapse-inner">
                      <div class="ui-row waiting">
                        <span class="ui-row-text" [id]="'family-account-invite-' + invite.id">
                          <span class="ui-row-title">{{ invite.displayName }}</span>&ngsp;
                          <span class="ui-row-sub" i18n="@@family.accounts.invite"
                            >Convite aberto</span
                          >&ngsp;
                          <span class="ui-row-sub" i18n="@@family.link.until"
                            >Vale {{ invite.until }}</span
                          >
                        </span>
                        @if (asking() !== invite.id) {
                          <button
                            type="button"
                            class="ui-btn"
                            [disabled]="busy()"
                            [attr.aria-label]="invite.remove"
                            (click)="asking.set(invite.id)"
                            i18n="@@family.remove"
                          >
                            Remover
                          </button>
                        }
                      </div>
                      @if (asking() === invite.id) {
                        <div class="ui-collapse" [animate.leave]="'leaving'">
                          <div class="ui-collapse-inner">
                            <app-family-ask
                              question="Remover este convite? O link para de funcionar."
                              i18n-question="@@family.accounts.invite-question"
                              action="Remover"
                              i18n-action="@@family.remove"
                              [busy]="busy()"
                              (answered)="revoke(invite.id, $event)"
                            />
                          </div>
                        </div>
                      }
                    </div>
                  </li>
                }
              </ul>
            }
          </div>
        </div>
      </section>
    }
  `,
  styleUrl: './family.css',
})
export class FamilyAccounts {
  private readonly auth = inject(AuthService);
  private readonly api = inject(AuthApi);
  private readonly session = inject(SessionState);
  private readonly now = inject(ClockService).now;
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly accounts = signal<readonly GuestSummary[]>([]);
  private readonly invites = signal<readonly GuestInviteSummary[]>([]);

  /** Who is in the family is already in "Pessoas". */
  readonly family = input.required<ReadonlySet<string>>();

  protected readonly failed = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The invite that the screen asks about. */
  protected readonly asking = signal<string | null>(null);

  /** Who lost the access comes last; the others stay in the order of the server. */
  protected readonly rows = computed(() =>
    this.accounts()
      .filter(({ id }) => !this.family().has(id))
      .map((account) => ({
        ...account,
        initial: initialOf(account.displayName),
        removed: account.disabledAt !== null,
      }))
      .sort((a, b) => Number(a.removed) - Number(b.removed)),
  );
  protected readonly waiting = computed(() =>
    this.invites()
      .filter(({ status }) => status === 'pending')
      .map(({ id, displayName, expiresAt }) => ({
        id,
        displayName,
        until: untilText(expiresAt, this.now()).toLowerCase(),
        remove: $localize`:@@family.accounts.invite-remove:Remover convite de ${displayName}:name:`,
      })),
  );

  constructor() {
    const allowed = computed(
      () => this.session.status() === 'authenticated' && this.session.manages('people'),
    );
    // A session may only be confirmed after the page opened.
    effect(() => {
      if (allowed()) untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    try {
      const [accounts, invites] = await Promise.all([
        this.auth.authorized((token) => this.api.guests(token)),
        this.auth.authorized((token) => this.api.guestInvites(token)),
      ]);
      this.accounts.set(accounts);
      this.invites.set(invites);
      this.failed.set(false);
    } catch {
      this.failed.set(true);
    }
  }

  protected async revoke(id: string, yes: boolean): Promise<void> {
    if (!yes) return this.asking.set(null);
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.authorized((token) => this.api.revokeGuestInvite(token, id));
      const focusNext = focusAfterRow(this.host, id, this.injector);
      this.invites.update((invites) => invites.filter((invite) => invite.id !== id));
      this.asking.set(null);
      focusNext();
    } catch (error) {
      this.error.set(familyError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
