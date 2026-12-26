import {
  Component,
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
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { TvPeopleChanges, TvPerson, tvPeopleError } from '../../../core/tv-people/tv-people';
import { TvPeopleAsk } from '../../../core/tv-people/tv-people-ask';
import { TvPeopleRows } from '../../../core/tv-people/tv-people-rows';
import { AdminMark } from '../../../shared/ui/admin-mark';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';
import { TvShareApi } from '../data/tv-share-api';

/**
 * "Quem Usa Esta TV": as pessoas que o administrador administra, cada uma com um interruptor, e um botão só para salvar.
 * Nada vai a cada toque: o que mudou aqui segue junto, num pedido, com uma confirmação (o `TvPeople` relê a lista antes).
 * Só o administrador que é dono da TV a recebe: a API recusa a qualquer outra conta pôr alguém na lista.
 */
@Component({
  selector: 'app-tv-people-list',
  imports: [AdminMark, LoadingFrame, RouterLink, Skeleton, TvPeopleAsk, TvPeopleRows],
  templateUrl: './tv-people-list.html',
  styleUrl: './tv-people-list.css',
})
export class TvPeopleList implements OnInit {
  private readonly api = inject(TvShareApi);
  private readonly injector = inject(Injector);
  private readonly ask = viewChild(TvPeopleAsk);

  readonly tvId = input.required<string>();
  readonly saved = output<void>();

  /** `null` enquanto a lista não chegou. */
  protected readonly people = signal<readonly TvPerson[] | null>(null);
  protected readonly loadFailed = signal(false);
  /** Só o que está diferente do que a API disse, por conta. */
  protected readonly changes = signal<TvPeopleChanges>(new Map());
  protected readonly busy = signal(false);
  protected readonly done = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canSave = computed(() => this.changes().size > 0 && !this.busy());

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

  protected mark(changes: TvPeopleChanges): void {
    this.changes.set(changes);
    this.done.set(false);
    this.error.set(null);
  }

  /** A pergunta só conhece o que mudou depois do desenho: um "Salvar" logo após o interruptor espera por ele. */
  protected save(): void {
    afterNextRender(
      () => {
        if (this.canSave()) this.ask()?.start();
      },
      { injector: this.injector },
    );
  }

  protected async send(): Promise<void> {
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
      this.error.set(
        tvPeopleError(error, $localize`:@@tv.people.error:Não deu para salvar. Tente de novo.`),
      );
    } finally {
      this.busy.set(false);
    }
  }
}
