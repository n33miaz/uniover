import { Component, computed, inject, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AppHandover } from '../../../core/native/app-handover/app-handover.service';
import { SessionState } from '../../../core/session/session-state';
import { TvAccess } from '../data/tv-access';
import { TvPcOffer } from '../data/tv-pc-offer';
import { TvOwnPcs } from '../data/tv-own-pcs';
import { TV_SETUP_ROUTE, TvHelpGuides } from '../data/tv-help-guides';
import { TvPrefs } from '../data/tv-prefs';
import { TvRoundKeys } from '../data/tv-round-keys';
import { TvStore } from '../data/tv-store';
import { TvSelection } from '../data/tv-selection';
import { tvHasLivre } from '../livre/data/livre-types';
import { AdminMark } from '../../../shared/ui/admin-mark';
import { ReceivedFrom } from '../../../shared/ui/received-from';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { TvPanel } from './tv-panel';

/**
 * O que o menu pede à tela (o menu fecha antes): abrir o painel Apps, o Mais botões, a folha Personalizar, a de limpar a TV
 * ou a de ajuda, ou uma ação na própria TV, que só roda por este toque (a tela de rede, as configurações ou a lista de
 * entradas).
 */
export type TvMenuChoice =
  'apps' | 'keys' | 'customize' | 'cleanup' | 'help' | 'network' | 'add' | 'pc-access';

/** Onde o administrador gerencia as TVs: quais existem, qual computador controla cada uma e quem usa (ajustes do sistema). */
export const TV_BINDING_ROUTE = '/ajustes/sistema';

/**
 * Conteúdo do menu de três pontos do cabeçalho (vai dentro de um `TvPanel`), em quatro blocos: o que é da pessoa (os apps da
 * TV, mais botões e Personalizar), as ações na própria TV em botões lado a lado, o que vale para todos (só do administrador:
 * TV Livre e escolher qual computador controla a TV) e a ajuda. As escolhas de aparência e de uso são da pessoa e ficam neste
 * aparelho, em chave própria por conta (`TvPrefs`): mudar aqui não muda nada para os outros. O título "Para todos" diz que o
 * grupo afeta quem usa a TV, uma vez só. Cada linha só existe para quem pode usá-la.
 */
@Component({
  selector: 'app-tv-menu',
  imports: [AdminMark, ReceivedFrom, RouterLink, TvIcon],
  templateUrl: './tv-menu.html',
  styleUrl: './tv-menu.css',
})
export class TvMenu {
  protected readonly access = inject(TvAccess);
  protected readonly prefs = inject(TvPrefs);
  protected readonly roundKeys = inject(TvRoundKeys);
  protected readonly store = inject(TvStore);
  protected readonly guides = inject(TvHelpGuides);
  protected readonly hasTour = this.guides.hasTour();
  /** Continuing in the installed app, where the browser can open it. */
  protected readonly handover = inject(AppHandover);
  private readonly selection = inject(TvSelection);
  private readonly session = inject(SessionState);
  private readonly ownPcs = inject(TvOwnPcs);
  protected readonly pcOffer = inject(TvPcOffer);
  protected readonly isGuest = this.session.isGuest;

  readonly choose = output<TvMenuChoice>();

  /** Só o administrador (a conta dona) escolhe o computador da TV; a rota também é só dele. */
  protected readonly canBind = computed(() => !this.isGuest());
  /**
   * "Conectar nova TV" também aqui, para o administrador com uma TV só (sem a folha de trocar de TV). Sem nenhuma TV
   * configurada vale o "Configurar TV" do mesmo grupo.
   */
  protected readonly canAdd = computed(
    () => this.session.role() === 'owner' && !this.unconfigured(),
  );
  /** The same entry for the other accounts: a block of its own, not "Para todos". */
  protected readonly ownEntry = computed(() => (this.isGuest() ? this.ownPcs.entry() : null));
  /**
   * "Convidar" da família com a TV em uso escolhida, se ela é desta conta: a API diz isso, com ou sem computador. A de antes
   * só dizia o computador, e só ao dono.
   */
  protected readonly shareOf = computed(() => {
    const tv = this.selection.selected();
    return tv && (tv.isOwner ?? tv.agentSlug !== null)
      ? { modulo: 'module:tv', coisa: tv.id }
      : null;
  });
  /** A TV em uso, se outra pessoa a compartilhou: o menu diz de quem é e até quando, também para quem só tem ela. */
  protected readonly received = computed(() => {
    const tv = this.selection.selected();
    return tv?.sharedBy ? tv : null;
  });
  private readonly panel = inject(TvPanel, { optional: true });
  /** Mesma regra da página: sem TV configurada, ou lista vazia com o agente fora do ar. */
  private readonly unconfigured = computed(
    () =>
      this.store.status() === 'unconfigured' ||
      (this.store.tvs()?.length === 0 && this.store.status() === 'agent-off'),
  );
  protected readonly canOpenLivre = computed(
    () => !this.isGuest() && tvHasLivre(this.selection.selected()),
  );
  protected readonly bindingRoute = computed(() =>
    this.unconfigured() ? TV_SETUP_ROUTE : TV_BINDING_ROUTE,
  );
  protected readonly bindingLabel = computed(() =>
    this.unconfigured()
      ? $localize`:@@tv.menu.configure:Configurar TV`
      : $localize`:@@tv.menu.manage:Gerenciar TVs`,
  );

  /** O nome do botão de limpar diz também o que está acontecendo. */
  protected readonly cleanLabel = computed(() =>
    this.store.cleaning()
      ? $localize`:@@tv.menu.cleaning:Limpando…`
      : $localize`:@@tv.menu.cleanup:Limpar`,
  );

  /**
   * Sugestões removidas que podem voltar por esta linha: só para quem edita os atalhos (quem as vê) e não tem Personalizar,
   * que é onde elas voltam para quem controla.
   */
  protected readonly canRestoreHere = computed(
    () =>
      this.access.editShortcuts() &&
      !this.access.control() &&
      this.prefs.dismissedSuggestions().length > 0,
  );

  /** The choice is kept on this device; closing the menu shows it was taken. */
  protected chooseApp(use: boolean): void {
    if (use) this.handover.useApp();
    else this.handover.stayInBrowser();
    this.panel?.close();
  }

  protected restoreSuggestions(): void {
    this.prefs.set({ dismissedSuggestions: [] });
  }

  /**
   * Limpar abre a folha de confirmação (o menu fecha antes). Apagado e focável, não `disabled`: sem agente, ou com uma
   * limpeza em curso, o toque não faz nada e o menu continua aberto.
   */
  protected clean(): void {
    if (!this.store.canSend() || this.store.cleaning() || !this.access.cleanup()) return;
    this.choose.emit('cleanup');
  }
}
