import { NgTemplateOutlet } from '@angular/common';
import { Component, Injectable, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { canUseModule } from '../../core/auth/guest-home';
import { VacuumAvailability } from '../../core/modules/vacuum-availability';
import { SessionState } from '../../core/session/session-state';
import { AdminMark } from '../../shared/ui/admin-mark';
import { offeredTours } from './offered-tours';
import { revealFragment } from './reveal-fragment';
import { SettingsGroup, settingsGroups } from './settings-entries';
import { SettingsGlyph } from './settings-glyph';
import { SettingsPageSkeleton } from './settings-page-skeleton';
import { SettingsPlace, searchSettings, settingsPlaces } from './settings-search';
import { ThemeSegment } from './theme-segment';

/** Se a lista já entrou nesta visita ao app: quem volta a ela a encontra parada, sem a entrada de novo. */
@Injectable({ providedIn: 'root' })
class SettingsEntrance {
  played = false;
}

/**
 * Configurações: o tema, a busca e as telas em grupos pelo que a pessoa quer fazer. Cada linha diz só o nome da tela; o
 * estado de cada coisa está dentro dela. As do administrador ficam no último grupo, com a marca.
 *
 * O tema fica fora da espera e da busca: está sempre no mesmo lugar. A lista só esconde o que o servidor também recusa, nunca
 * chama a API, e a busca só procura no que esta conta abre. Com o papel ainda desconhecido (sessão a confirmar, sem
 * lembrança do papel) a lista mostra só o que vale para todos: as linhas do administrador aparecem quando o papel chega.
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
  private readonly router = inject(Router);
  private readonly tours = offeredTours();
  private readonly vacuum = inject(VacuumAvailability);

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
      connectsVacuum: this.vacuum.canConnect(),
    });
  });
  private readonly places = computed(() => settingsPlaces(this.groups()));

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

  /** Os grupos entram um depois do outro só na primeira abertura, e nunca depois de uma busca. */
  protected readonly entering = signal(false);
  /** Depois da primeira busca, a lista e os resultados trocam de lugar com um esmaecer curto. */
  protected readonly swapped = signal(false);

  constructor() {
    revealFragment();
    const entrance = inject(SettingsEntrance);
    this.entering.set(!entrance.played);
    entrance.played = true;
  }

  protected type(text: string): void {
    this.typed.set(text);
    if (!this.searching()) return;
    this.entering.set(false);
    this.swapped.set(true);
  }

  /** O grupo de uma linha só com o nome dela não repete o nome em cima. */
  protected untitled({ title, entries }: SettingsGroup): boolean {
    return entries.length === 1 && entries[0].title === title;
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

  /** O tema fica nesta mesma página: com a busca limpa, a lista volta por baixo dele. */
  protected clear(): void {
    this.typed.set('');
  }
}
