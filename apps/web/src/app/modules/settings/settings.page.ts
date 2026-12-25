import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { offeredTours } from './offered-tours';
import { SettingsGlyph, SettingsGlyphName } from './settings-glyph';
import { SETTINGS_TITLES } from './settings-titles';
import { ThemeSegment } from './theme-segment';
import { SettingsPageSkeleton } from './settings-page-skeleton';

/** Uma linha da lista de Configurações: leva a uma tela. Só o nome: a lista nunca chama a API nem repete o que a tela diz. */
interface SettingsEntry {
  readonly id: string;
  readonly link: string;
  readonly glyph: SettingsGlyphName;
  readonly title: string;
}

/**
 * Configurações: o seletor de tema (a única porta do tema) e a lista das telas, cada uma com ícone, nome e a seta; no bloco
 * Aplicativo, a página de instalar vem primeiro. Todos veem a área pessoal, essa página e
 * Sobre; o administrador vê também a administração da casa.
 *
 * Só esconde o que o servidor também recusa, e nunca chama a API: nenhuma linha daqui faz pedido, então quem não é
 * administrador não gera nenhuma chamada a rota de administrador. Com o papel ainda desconhecido (sessão a confirmar, sem
 * lembrança do papel) a lista mostra só o que vale para todos: as linhas do administrador aparecem quando o papel chega.
 */
@Component({
  selector: 'app-settings-page',
  imports: [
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

  protected readonly isAdmin = computed(() => this.session.role() === 'owner');
  /** Só enquanto a sessão ainda não respondeu: sem conexão (`pending`) a lista segue com o que vale para todos. */
  protected readonly loading = computed(
    () => this.session.status() === 'unknown' && this.session.role() === null,
  );

  private readonly profileEntry: SettingsEntry = {
    id: 'profile',
    link: '/ajustes/perfil',
    glyph: 'user',
    title: SETTINGS_TITLES.profile,
  };

  /**
   * A área pessoal: Perfil e Segurança para todos (cada conta cuida lá das próprias sessões e passkeys) e o conector
   * do PC para todo convidado. Com o papel desconhecido a Segurança espera: não se sabe o que mostrar nela.
   */
  protected readonly personal = computed<readonly SettingsEntry[]>(() => {
    const entries = [this.profileEntry];
    const role = this.session.role();
    if (role !== null) {
      entries.push({
        id: 'security',
        link: '/ajustes/seguranca',
        glyph: 'shield',
        title: SETTINGS_TITLES.security,
      });
    }
    // Todo convidado chega ao download do conector, ao pareamento e à lista dos próprios PCs por aqui.
    if (role === 'guest') {
      entries.push({
        id: 'devices',
        link: '/ajustes/dispositivos',
        glyph: 'laptop',
        title: $localize`:@@settings.devices.link:Dispositivos`,
      });
    }
    return entries;
  });

  protected readonly administration = computed<readonly SettingsEntry[]>(() =>
    this.isAdmin()
      ? [
          {
            id: 'people',
            link: '/ajustes/pessoas',
            glyph: 'users',
            title: SETTINGS_TITLES.people,
          },
          {
            id: 'tv-people',
            link: '/ajustes/tvs-por-pessoa',
            glyph: 'tv',
            title: SETTINGS_TITLES.tvPeople,
          },
          {
            id: 'devices',
            link: '/ajustes/dispositivos',
            glyph: 'laptop',
            title: $localize`:@@settings.devices.link:Dispositivos`,
          },
          {
            id: 'system',
            link: '/ajustes/sistema',
            glyph: 'gear',
            title: SETTINGS_TITLES.system,
          },
          {
            id: 'audit',
            link: '/ajustes/auditoria',
            glyph: 'audit',
            title: SETTINGS_TITLES.audit,
          },
        ]
      : [],
  );

  private readonly tours = offeredTours();

  /** Os Tours só entram com um tour que a conta possa ver; com o papel desconhecido, esperam como a Segurança. */
  protected readonly application = computed<readonly SettingsEntry[]>(() =>
    this.session.role() !== null && this.tours().length > 0
      ? [this.installEntry, this.toursEntry, this.about]
      : [this.installEntry, this.about],
  );

  /** Para todos e em todo aparelho: dentro do app Android a página diz se há uma versão mais nova. */
  private readonly installEntry: SettingsEntry = {
    id: 'install',
    link: '/instalar',
    glyph: 'download',
    title: SETTINGS_TITLES.install,
  };

  private readonly toursEntry: SettingsEntry = {
    id: 'tours',
    link: '/ajustes/tours',
    glyph: 'compass',
    title: SETTINGS_TITLES.tours,
  };

  private readonly about: SettingsEntry = {
    id: 'about',
    link: '/ajustes/sobre',
    glyph: 'info',
    title: SETTINGS_TITLES.about,
  };
}
