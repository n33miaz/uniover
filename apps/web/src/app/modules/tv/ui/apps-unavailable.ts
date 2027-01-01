import { Component, computed, inject, input, signal } from '@angular/core';
import { TvAccess } from '../data/tv-access';
import { TvAdbPermission } from '../data/tv-adb-permission';
import { AppsAvailability, appsAvailability } from '../data/tv-apps-availability';
import { TvStore } from '../data/tv-store';

/** O conserto de um toque que cada motivo oferece (nem todo motivo tem um). */
type Fix = 'ask-permission' | 'accepted' | 'search' | 'wake' | 'recheck';

/**
 * Diz por que a lista de apps da TV não está à vista e, quando existe, oferece o conserto de um toque: pedir a
 * permissão do ADB à TV (o mesmo pedido de "Atualizar lista", que faz o aviso aparecer nela), buscar a lista, ligar a TV
 * ou conferir de novo depois de reabrir o conector no computador (o instalador põe o ADB sozinho). Nunca deixa uma
 * lista vazia sem explicação. Cada botão só aparece para quem pode usá-lo. `compact` é a versão da fileira de atalhos.
 */
@Component({
  selector: 'app-tv-apps-unavailable',
  templateUrl: './apps-unavailable.html',
  styleUrl: './apps-unavailable.css',
  host: { '[class.compact]': 'compact()', '[class.short]': "reason() === 'empty'" },
})
export class AppsUnavailable {
  private readonly store = inject(TvStore);
  private readonly access = inject(TvAccess);
  private readonly permission = inject(TvAdbPermission);

  readonly compact = input(false);

  protected readonly busy = signal(false);

  /** Na fileira o botão escreve menos; o nome acessível dele continua o completo. */
  protected readonly searchName = $localize`:@@tv.apps-why.fix-search-name:Buscar Apps da TV`;

  readonly reason = computed<AppsAvailability>(() =>
    appsAvailability({
      shortcuts: this.store.shortcuts(),
      state: this.store.state(),
      tv: this.store.selectedTv(),
      phone: this.permission.phone(),
      byPhone: this.store.byPhone(),
      off: this.store.status() === 'tv-off',
    }),
  );

  protected readonly message = computed<string | null>(() => {
    switch (this.reason()) {
      case 'pc-off':
        return (
          this.store.disabledReason() ??
          $localize`:@@tv.apps-why.pc-off:O computador que controla a TV está desligado ou sem internet.`
        );
      case 'no-adb':
        return $localize`:@@tv.apps-why.no-adb:O computador da TV ainda não tem o ADB, que lista os apps. Abra o conector UniOver de novo no computador: ele instala o ADB sozinho.`;
      case 'adb-permission':
        return $localize`:@@tv.apps-why.permission:A TV ainda não liberou o UniOver para ver os apps.`;
      case 'adb-pending':
        return $localize`:@@tv.apps-why.pending:Aceite o aviso na tela da TV (marque "Sempre permitir").`;
      case 'tv-off':
        return $localize`:@@tv.apps-why.tv-off:A TV não está respondendo. Ligue a TV para ver os apps.`;
      case 'unlisted':
      case 'empty':
        // Na fileira, ao lado do botão, a frase é mais curta para caber na altura de um azulejo.
        return this.compact()
          ? $localize`:@@tv.apps-why.empty-short:A TV ainda não informou os apps.`
          : $localize`:@@tv.apps-why.empty:A TV ainda não informou os apps instalados.`;
      default:
        return null;
    }
  });

  protected readonly fix = computed<Fix | null>(() => {
    const launch = this.access.launch();
    switch (this.reason()) {
      case 'no-adb':
        return 'recheck';
      case 'adb-permission':
        return launch ? 'ask-permission' : null;
      case 'adb-pending':
        // O celular vê o aceite sozinho: não há o que conferir.
        return launch && this.permission.phone() !== 'pending' ? 'accepted' : null;
      case 'tv-off':
        return this.access.control() && this.store.canTurnOn() ? 'wake' : null;
      case 'empty':
        return launch ? 'search' : null;
      default:
        return null;
    }
  });

  /** Quem não pode consertar sabe a quem pedir (só onde o conserto é na TV). */
  protected readonly askOwner = computed(
    () => this.fix() === null && (this.reason() === 'adb-permission' || this.reason() === 'empty'),
  );

  /** Conferir de novo não fala com a TV, e ligá-la é uma nova tentativa; os outros consertos precisam de quem a alcance. */
  protected readonly blocked = computed(() => {
    const fix = this.fix();
    if (this.busy()) return true;
    if (fix === 'recheck') return false;
    return !(fix === 'wake' ? this.store.keysLive() : this.store.canSend());
  });

  protected async run(): Promise<void> {
    const fix = this.fix();
    if (!fix || this.blocked()) return;
    this.busy.set(true);
    try {
      if (fix === 'wake') await this.store.wake();
      else if (fix === 'ask-permission' && this.permission.phone()) await this.permission.askNow();
      else if (fix === 'recheck') await this.store.refresh();
      else await this.store.refreshShortcuts();
    } finally {
      this.busy.set(false);
    }
  }
}
