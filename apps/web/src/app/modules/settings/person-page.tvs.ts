import {
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { isStepUpRequired, problemOf } from '../../core/auth/api-problem';
import type { GuestSummary } from '../../core/auth/auth-api';
import { registerUnsavedWork } from '../../core/pwa/unsaved-work';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { AccountTv, GuestPermissions, PeopleApi } from './people-api';
import { TV_MODULE } from './people-permissions';
import { PeoplePermissionsSheet } from './people-permissions-sheet';
import { PeopleTvShare } from './people-tv-share';
import { SettingsGlyph } from './settings-glyph';
import { SystemApi } from './system-api';

/**
 * As TVs do administrador que uma pessoa usa: um interruptor por TV e um botão para salvar o que mudou. A API guarda a lista
 * de pessoas de cada TV, então cada TV mudada é um pedido, com uma confirmação só. Sem o módulo da TV a pessoa não vê TV
 * nenhuma: a tela diz e abre as permissões, sem dar nada sozinha.
 */
@Component({
  selector: 'app-person-tvs',
  imports: [LoadingSkeleton, PeoplePermissionsSheet, PeopleTvShare, SettingsGlyph],
  templateUrl: './person-page.tvs.html',
  styleUrls: ['./settings-shared.css', './person-page.tvs.css'],
})
export class PersonTvs implements OnInit {
  private readonly api = inject(PeopleApi);
  private readonly system = inject(SystemApi);
  private readonly injector = inject(Injector);
  private readonly question = viewChild<ElementRef<HTMLElement>>('question');
  private readonly saveButton = viewChild<ElementRef<HTMLElement>>('saveButton');

  readonly person = input.required<GuestSummary>();
  /** A pessoa com as permissões que a API devolveu. */
  readonly changed = output<GuestSummary>();

  /** As TVs da conta; `null` enquanto não chegaram. */
  protected readonly tvs = signal<readonly AccountTv[] | null>(null);
  protected readonly loadFailed = signal(false);
  /** As que a pessoa usa, como o servidor disse por último, e as marcadas na tela. */
  private readonly used = signal<readonly string[]>([]);
  protected readonly marked = signal<readonly string[]>([]);
  protected readonly asking = signal(false);
  protected readonly busy = signal(false);
  protected readonly editing = signal(false);
  protected readonly done = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly opensTv = computed(() => this.person().permissions.includes(TV_MODULE));
  private readonly changes = computed(() =>
    (this.tvs() ?? []).filter(({ id }) => this.used().includes(id) !== this.marked().includes(id)),
  );
  protected readonly canSave = computed(() => this.changes().length > 0 && !this.busy());
  /** A pergunta do que sai; `null` se nada sai. */
  protected readonly removal = computed(() => {
    const leaving = this.changes().filter(({ id }) => this.used().includes(id));
    const name = this.person().displayName;
    if (leaving.length === 0) return null;
    return leaving.length === 1
      ? $localize`:@@settings.person.tvs.ask-one:Tirar ${leaving[0].name}:tv: de ${name}:name:?`
      : $localize`:@@settings.person.tvs.ask-many:Tirar ${leaving.length}:count: TVs de ${name}:name:?`;
  });

  constructor() {
    registerUnsavedWork(() => this.changes().length > 0);
  }

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    const id = this.person().id;
    try {
      const [tvs, access] = await Promise.all([this.api.tvs(), this.system.tvAccess([id])]);
      const used = access.find(({ userId }) => userId === id)?.tvIds ?? [];
      this.used.set(used);
      this.marked.set(used);
      this.tvs.set(tvs.filter((tv) => tv.own));
    } catch {
      this.loadFailed.set(true);
    }
  }

  protected mark(ids: readonly string[]): void {
    this.marked.set(ids);
    this.asking.set(false);
    this.done.set(false);
    this.error.set(null);
  }

  protected save(): void {
    if (!this.canSave()) return;
    if (this.removal()) {
      this.asking.set(true);
      this.focus(this.question);
    } else void this.send();
  }

  protected goBack(): void {
    this.asking.set(false);
    this.focus(this.saveButton);
  }

  protected async send(): Promise<void> {
    if (!this.canSave()) return;
    if (this.asking()) this.goBack();
    this.busy.set(true);
    this.done.set(false);
    this.error.set(null);
    const marked = this.marked();
    let sent = 0;
    try {
      for (const { id } of this.changes()) {
        const uses = marked.includes(id);
        await this.api.setTvMember(id, this.person().id, uses);
        this.used.update((used) => (uses ? [...used, id] : used.filter((item) => item !== id)));
        sent++;
      }
      this.done.set(true);
    } catch (error) {
      this.error.set(errorText(error, sent > 0));
    } finally {
      this.busy.set(false);
    }
  }

  protected permissionsSaved(person: GuestPermissions): void {
    this.editing.set(false);
    this.changed.emit({ ...this.person(), permissions: person.permissions });
  }

  private focus(target: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender(() => target()?.nativeElement.focus(), { injector: this.injector });
  }
}

function errorText(error: unknown, some: boolean): string {
  const problem = problemOf(error);
  if (some) {
    return $localize`:@@settings.person.tvs.error-some:Só uma parte foi salva. Tente de novo.`;
  }
  if (problem && isStepUpRequired(problem)) {
    return $localize`:@@settings.person.tvs.error-unconfirmed:Faltou a confirmação. Nada mudou.`;
  }
  if (problem?.isNetwork) {
    return $localize`:@@settings.person.tvs.error-offline:Sem sinal. Tente de novo quando voltar.`;
  }
  return $localize`:@@settings.person.tvs.error:Não deu para salvar. Tente de novo.`;
}
