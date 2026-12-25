import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { canUseModule } from '../../core/auth/guest-home';
import { PcAvailability } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { AdminMark } from '../../shared/ui/admin-mark';
import { offeredTours } from './offered-tours';
import { revealFragment } from './reveal-fragment';
import { settingsGroups } from './settings-entries';
import { SettingsGlyph } from './settings-glyph';
import { SettingsPageSkeleton } from './settings-page-skeleton';
import { SettingsPlace, searchSettings, settingsPlaces } from './settings-search';
import { ThemeSegment } from './theme-segment';

/**
 * Configurações: a busca, o tema e as telas em grupos pelo que a pessoa quer fazer. Cada linha diz o que há dentro e, quando
 * o app já sabe, como está agora. As do administrador vêm no fim do grupo, com a marca.
 *
 * Só esconde o que o servidor também recusa, e nunca chama a API: o estado de uma linha é o que outra tela já leu, e a busca
 * só procura no que esta conta abre. Com o papel ainda desconhecido (sessão a confirmar, sem lembrança do papel) a lista
 * mostra só o que vale para todos: as linhas do administrador aparecem quando o papel chega.
 */
@Component({
  selector: 'app-settings-page',
  imports: [
    AdminMark,
    NgTemplateOutlet,
    RouterLink,
    RouterLinkActive,
    SettingsGlyph,
    ThemeSegment,
    SettingsPageSkeleton,
  ],
  templateUrl: './settings.page.html',
  styleUrls: ['./settings-shared.css', './settings.page.css'],
})
export class SettingsPage {
  private readonly session = inject(SessionState);
  private readonly pc = inject(PcAvailability);
  private readonly router = inject(Router);
  private readonly tours = offeredTours();

  /** Só enquanto a sessão ainda não respondeu: sem conexão (`pending`) a lista segue com o que vale para todos. */
  protected readonly loading = computed(
    () => this.session.status() === 'unknown' && this.session.role() === null,
  );

  protected readonly groups = computed(() => {
    const role = this.session.role();
    const permissions = this.session.knownPermissions();
    return settingsGroups({
      role,
      canUse: (module) => canUseModule(role, permissions, module),
      hasTours: this.tours().length > 0,
      managesPeople: this.session.manages('people'),
    });
  });
  private readonly places = computed(() => settingsPlaces(this.groups()));

  /** O estado de agora, pelo `id` da linha, só do que o app já leu nesta visita. */
  protected readonly states = computed((): Readonly<Record<string, string>> => {
    const pcs = this.pc.status()?.pcs;
    if (!pcs) return {};
    const online = pcs.filter((pc) => pc.online).length;
    return {
      devices:
        online === 0
          ? $localize`:@@settings.state.pcs-none:Nenhum PC conectado agora`
          : online === 1
            ? $localize`:@@settings.state.pcs-one:1 PC conectado`
            : $localize`:@@settings.state.pcs:${online}:count: PCs conectados`,
    };
  });

  protected readonly typed = signal('');
  protected readonly searching = computed(() => this.typed().trim().length > 0);
  protected readonly results = computed(() => searchSettings(this.places(), this.typed()));
  protected readonly resultText = computed(() => {
    const count = this.results().length;
    if (!this.searching()) return '';
    if (count === 0) return $localize`:@@settings.search.none-spoken:Nada encontrado`;
    return count === 1
      ? $localize`:@@settings.search.one:1 resultado`
      : $localize`:@@settings.search.many:${count}:count: resultados`;
  });

  constructor() {
    revealFragment();
  }

  /** Enter abre o primeiro resultado, como quem toca nele. */
  protected openFirst(event: Event): void {
    event.preventDefault();
    const first = this.results().at(0);
    if (first) void this.open(first);
  }

  private async open(place: SettingsPlace): Promise<void> {
    this.clear();
    await this.router.navigate([place.link], { fragment: place.fragment });
  }

  /** O tema fica nesta mesma lista: com a busca limpa, ela volta a aparecer por baixo do resultado escolhido. */
  protected clear(): void {
    this.typed.set('');
  }
}
