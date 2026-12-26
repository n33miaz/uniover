import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { problemOf } from '../../core/auth/api-problem';
import { AuthApi, GuestSummary } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { modulePermission } from '../../core/auth/guest-home';
import { SessionState } from '../../core/session/session-state';
import { PeopleApi, PersonTime } from './people-api';
import { PersonTvs } from './person-page.tvs';
import { PersonTimeCard } from './person-time-card';
import { PersonTrail } from './person-trail';
import { SettingsGlyph } from './settings-glyph';
import { personProblemText } from './usage-limits';
import { UsageView } from './usage-view';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';

type Phase = 'loading' | 'ready' | 'gone' | 'offline' | 'error';

/**
 * Uma pessoa: o tempo de uso da TV e do PC, quanto usou e o que fez. O dono também decide aqui quais
 * TVs dele ela usa e se ela administra pessoas.
 * Quem administra pessoas (ADR 0051) não abre a página de outro administrador nem a própria: a API recusa, e a tela diz.
 */
@Component({
  selector: 'app-person-page',
  imports: [
    LoadingSkeleton,
    PersonTimeCard,
    PersonTrail,
    PersonTvs,
    RouterLink,
    SettingsGlyph,
    UsageView,
  ],
  templateUrl: './person-page.html',
  styleUrls: ['./settings-shared.css', './person-page.css'],
})
export class PersonPage {
  private readonly auth = inject(AuthService);
  private readonly authApi = inject(AuthApi);
  private readonly api = inject(PeopleApi);
  private readonly session = inject(SessionState);

  readonly personId = input.required<string>();

  protected readonly phase = signal<Phase>('loading');
  protected readonly person = signal<GuestSummary | null>(null);
  protected readonly time = signal<PersonTime | null>(null);
  protected readonly busy = signal(false);
  protected readonly note = signal<{ text: string; bad: boolean } | null>(null);

  /** As TVs são do administrador: quem só administra pessoas não as dá. */
  protected readonly givesTvs = computed(() => this.session.role() === 'owner');
  protected readonly canAppoint = computed(() => this.session.manages('people-managers'));
  /** Só os módulos que a pessoa pode abrir, e os que ainda têm um limite guardado. */
  protected readonly limited = computed(() => {
    const permissions = this.person()?.permissions ?? [];
    return (this.time()?.modules ?? []).filter(
      ({ module, limits }) => permissions.includes(module) || limits.length > 0,
    );
  });
  protected readonly hasTimed = computed(() =>
    ['tv', 'pc'].some((id) => this.person()?.permissions.includes(modulePermission(id))),
  );

  constructor() {
    effect(() => {
      const ready = this.session.isAuthenticated() && this.session.manages('people');
      this.personId();
      if (ready) untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    const id = this.personId();
    this.phase.set('loading');
    this.note.set(null);
    try {
      const guests = await this.auth.authorized((token) => this.authApi.guests(token));
      const person = guests.find((guest) => guest.id === id && guest.disabledAt === null);
      const time = person ? await this.api.time(id) : null;
      if (id !== this.personId()) return;
      this.person.set(person ?? null);
      this.time.set(time);
      this.phase.set(person ? 'ready' : 'gone');
    } catch (error) {
      if (id !== this.personId()) return;
      const problem = problemOf(error);
      const gone = problem?.status === 404 || problem?.kind === 'person-protected';
      this.phase.set(problem?.isNetwork ? 'offline' : gone ? 'gone' : 'error');
    }
  }

  protected async appoint(field: HTMLInputElement): Promise<void> {
    const person = this.person();
    if (!person || this.busy()) return;
    const manages = field.checked;
    this.busy.set(true);
    this.note.set(null);
    try {
      // Sem a confirmação recente com a passkey a API recusa (403) e o interceptador abre o diálogo e repete.
      await this.api.setPeopleManager(person.id, manages);
      this.person.set({ ...person, managesPeople: manages });
      this.note.set({
        text: manages
          ? $localize`:@@settings.person.appointed:${person.displayName}:name: agora administra pessoas.`
          : $localize`:@@settings.person.dismissed:${person.displayName}:name: não administra mais pessoas.`,
        bad: false,
      });
    } catch (error) {
      field.checked = person.managesPeople === true;
      this.note.set({ text: personProblemText(problemOf(error)), bad: true });
    } finally {
      this.busy.set(false);
    }
  }
}
