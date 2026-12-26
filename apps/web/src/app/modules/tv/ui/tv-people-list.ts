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
import { RouterLink } from '@angular/router';
import { isStepUpRequired, problemOf } from '../../../core/auth/api-problem';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { AdminMark } from '../../../shared/ui/admin-mark';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';
import { TvPerson, TvShareApi } from '../data/tv-share-api';

/**
 * "Quem Usa Esta TV": as pessoas que o administrador administra, cada uma com um interruptor, e um botão só para salvar.
 * Nada vai a cada toque: o que mudou aqui segue junto, num pedido, com uma confirmação (o `TvShareApi` relê a lista antes).
 * Só o administrador que é dono da TV a recebe: a API recusa a qualquer outra conta pôr alguém na lista.
 */
@Component({
  selector: 'app-tv-people-list',
  imports: [AdminMark, LoadingFrame, RouterLink, Skeleton],
  templateUrl: './tv-people-list.html',
  styleUrl: './tv-people-list.css',
})
export class TvPeopleList implements OnInit {
  private readonly api = inject(TvShareApi);
  private readonly injector = inject(Injector);
  private readonly question = viewChild<ElementRef<HTMLElement>>('question');
  private readonly saveButton = viewChild<ElementRef<HTMLElement>>('saveButton');

  readonly tvId = input.required<string>();
  readonly saved = output<void>();

  /** `null` enquanto a lista não chegou. */
  protected readonly people = signal<readonly TvPerson[] | null>(null);
  protected readonly loadFailed = signal(false);
  /** Só o que está diferente do que a API disse, por conta. */
  protected readonly changes = signal<ReadonlyMap<string, boolean>>(new Map());
  protected readonly asking = signal(false);
  protected readonly busy = signal(false);
  protected readonly done = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canSave = computed(() => this.changes().size > 0 && !this.busy());

  /** A pergunta de quem sai; `null` se ninguém sai. */
  protected readonly removal = computed(() => {
    const leaving = (this.people() ?? []).filter(({ id }) => this.changes().get(id) === false);
    if (leaving.length === 0) return null;
    return leaving.length === 1
      ? $localize`:@@tv.people.ask-one:Tirar ${this.nameOf(leaving[0])}:name: desta TV?`
      : $localize`:@@tv.people.ask-many:Tirar ${leaving.length}:count: pessoas desta TV?`;
  });

  constructor() {
    registerUnsavedWork(() => this.changes().size > 0);
  }

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      this.people.set(await this.api.people(this.tvId()));
    } catch {
      this.loadFailed.set(true);
    }
  }

  protected nameOf(person: TvPerson): string {
    return person.name || $localize`:@@tv.share.no-name:Conta sem nome`;
  }

  protected toggle(person: TvPerson, event: Event): void {
    const uses = (event.target as HTMLInputElement).checked;
    const changes = new Map(this.changes());
    if (uses === person.uses) changes.delete(person.id);
    else changes.set(person.id, uses);
    this.changes.set(changes);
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
    try {
      const members = new Set(await this.api.changeMembers(this.tvId(), this.changes()));
      this.people.update(
        (people) => people?.map((person) => ({ ...person, uses: members.has(person.id) })) ?? null,
      );
      this.changes.set(new Map());
      this.done.set(true);
      this.saved.emit();
    } catch (error) {
      this.error.set(errorText(error));
    } finally {
      this.busy.set(false);
    }
  }

  private focus(target: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender(() => target()?.nativeElement.focus(), { injector: this.injector });
  }
}

function errorText(error: unknown): string {
  const problem = problemOf(error);
  if (problem && isStepUpRequired(problem)) {
    return $localize`:@@tv.share.error.unconfirmed:Faltou a confirmação. Nada mudou.`;
  }
  if (problem?.isNetwork) {
    return $localize`:@@tv.share.error.offline:Sem sinal. Tente de novo quando voltar.`;
  }
  return $localize`:@@tv.people.error:Não deu para salvar. Tente de novo.`;
}
