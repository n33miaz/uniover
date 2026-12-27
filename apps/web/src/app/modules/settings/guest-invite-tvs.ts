import { Signal, computed, signal } from '@angular/core';
import { GuestInviteSummary } from '../../core/auth/auth-api';
import { AccountTv, PeopleApi } from './people-api';
import { TV_MODULE, modelOf } from './people-permissions';

/** As TVs de um convite novo: as da conta, o que a pessoa marcou e o que o convite de fato compartilha. */
export class GuestInviteTvs {
  /** As TVs que a conta vê: as dela são oferecidas no convite; as outras só dão nome aos convites pendentes. */
  private readonly tvs = signal<readonly AccountTv[] | null>(null);
  private readonly failed = signal(false);
  /** O que a pessoa marcou; `null` enquanto ela não mexeu e vale o padrão do modelo. */
  private readonly chosen = signal<readonly string[] | null>(null);

  readonly grantsTv = computed(() => this.permissions().includes(TV_MODULE));
  readonly own = computed(() => (this.tvs() ?? []).filter((tv) => tv.own));
  readonly unavailable = computed(() => this.tvs() === null && this.failed());
  /** A lista já veio, ou já se sabe que não virá. */
  readonly settled = computed(() => this.tvs() !== null || this.failed());
  /**
   * As TVs que o convite compartilha. Nenhuma sem a pessoa marcar, menos em "só controlar a TV", que sem uma TV não
   * daria acesso a nada: ali vem marcada uma só, a padrão (ou a primeira).
   */
  readonly shared = computed<readonly string[]>(() => {
    if (!this.grantsTv()) return [];
    const own = this.own();
    const chosen = this.chosen();
    if (chosen) return own.filter((tv) => chosen.includes(tv.id)).map((tv) => tv.id);
    if (modelOf(this.permissions()) !== 'tv-control') return [];
    const preset = own.find((tv) => tv.isDefault) ?? own[0];
    return preset ? [preset.id] : [];
  });

  constructor(
    private readonly people: Pick<PeopleApi, 'tvs'>,
    private readonly permissions: Signal<readonly string[]>,
  ) {}

  choose(ids: readonly string[]): void {
    this.chosen.set(ids);
  }

  /**
   * Chamar antes de trocar as permissões: entrar em "só controlar a TV" sem nenhuma TV marcada devolve a marca que o
   * modelo traz.
   */
  permissionsChanging(next: readonly string[]): void {
    const entering = modelOf(next) === 'tv-control' && modelOf(this.permissions()) !== 'tv-control';
    if (entering && !this.chosen()?.length) this.chosen.set(null);
  }

  /** Fixa o que está compartilhado agora, para uma lista relida não fazer o modelo marcar outra TV no lugar. */
  keepShared(): void {
    this.chosen.set(this.shared());
  }

  reset(): void {
    this.chosen.set(null);
  }

  /** Falhar em ler as TVs não atrapalha o resto da tela, e uma lista já lida continua valendo. */
  async load(): Promise<void> {
    this.failed.set(false);
    try {
      this.tvs.set(await this.people.tvs());
    } catch {
      this.failed.set(true);
    }
  }

  /** As TVs que o convite pendente compartilha, pelo nome; a que não existe mais fica de fora. */
  sharedText(invite: GuestInviteSummary): string | null {
    const names = (this.tvs() ?? [])
      .filter((tv) => invite.tvIds?.includes(tv.id))
      .map((tv) => tv.name);
    if (names.length === 0) return null;
    return names.length === 1
      ? $localize`:@@settings.guests.shares-tv:TV compartilhada: ${names[0]}:name:`
      : $localize`:@@settings.guests.shares-tvs:TVs compartilhadas: ${names.join(', ')}:names:`;
  }
}
