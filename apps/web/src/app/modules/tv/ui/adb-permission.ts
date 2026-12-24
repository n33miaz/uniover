import { Component, DestroyRef, computed, effect, inject, untracked } from '@angular/core';
import { TvAccess } from '../data/tv-access';
import { TvAdbPermission } from '../data/tv-adb-permission';
import { adbEndDetail, adbEndLabel } from '../data/tv-adb-permission-texts';
import { NoticeClaim, TvNoticeBoard } from '../data/tv-notice-board';
import {
  adbClearedDetail,
  adbDoneDetail,
  adbWaitingDetail,
  noticeButton,
  noticeLabel,
} from '../data/tv-notice-texts';
import { TvStore } from '../data/tv-store';
import { TvNoticeLine } from '../tv-page.notice';

/**
 * Os avisos da permissão do ADB na TV, na linha única da tela (`TvNoticeBoard`): "Aceite na TV" com "Pedir", que faz o
 * pedido que mostra a pergunta na TV, e "Marque Sempre permitir" enquanto ela está lá, também quando foi um caminho
 * automático que a abriu. O "x" ("Agora não") cala o aviso por um dia. Nada disso bloqueia o controle nem rouba o foco.
 *
 * A dúvida "é a mesma TV?" precisa de uma escolha, e o que se ajusta no menu da TV (ela não mostrou o pedido, ou o recusou)
 * precisa ser lido inteiro: esses têm uma folha própria (também sem bloquear). A lógica toda é de
 * `TvAdbPermission`; o que o agente e o celular contam no estado entra aqui, porque só este controle recebe o fluxo da TV.
 * Quando o celular leva a TV e ela ainda não o aceitou, o mesmo aviso oferece o pedido, com ou sem computador. Numa tela que
 * não desenha a linha de aviso (TV Livre), este componente a desenha.
 */
@Component({
  selector: 'app-tv-adb-permission',
  imports: [TvNoticeLine],
  templateUrl: './adb-permission.html',
  styleUrl: './adb-permission.css',
})
export class AdbPermissionNotice {
  protected readonly permission = inject(TvAdbPermission);
  private readonly store = inject(TvStore);
  private readonly access = inject(TvAccess);
  protected readonly board = inject(TvNoticeBoard);
  protected readonly doneText = adbDoneDetail();
  protected readonly endText = computed(() => adbEndDetail(this.permission.phase()));
  /** A pergunta sobre a mesma TV está aberta e é a vez dela. */
  protected readonly dialogShows = this.board.claim('permission-sheet', () => this.sheetClaim());
  protected readonly dialogOpen = computed(() => this.sheetClaim() === 'dialog');

  private sheetClaim(): NoticeClaim {
    if (!this.permission.sheetOpen()) return null;
    const phase = this.permission.phase();
    if (phase === 'confirmsame' || (phase === 'notfound' && this.permission.canRebind())) {
      return 'dialog';
    }
    if (phase === 'noprompt' || phase === 'refused') return 'dialog';
    const detail = adbEndDetail(phase);
    if (phase === 'asking') {
      return { level: 'action', label: noticeLabel('always'), detail, busy: true };
    }
    const dismiss = () => this.permission.dismiss();
    if (phase === 'notfound') {
      return { level: 'action', label: noticeLabel('owner'), detail, dismiss };
    }
    const broken = phase === 'noanswer' || phase === 'unreachable' || phase === 'failed';
    return {
      level: 'action',
      label: adbEndLabel(phase),
      detail,
      button: {
        text: noticeButton(broken ? 'retry' : 'ask'),
        run: () => void this.permission.ask(),
      },
      dismiss,
    };
  }

  constructor() {
    this.board.claim('permission-wait', () =>
      this.permission.waiting()
        ? {
            level: 'action',
            label: noticeLabel('always'),
            detail: adbWaitingDetail(),
            busy: true,
          }
        : null,
    );
    // O registro foi apagado porque a TV mudou: um aviso calmo, nunca em silêncio.
    this.board.claim('permission-note', () =>
      this.permission.cleared() && !this.permission.waiting()
        ? {
            level: 'info',
            label: noticeLabel('accept'),
            detail: adbClearedDetail(),
            button: { text: noticeButton('ask'), run: () => void this.permission.askNow() },
          }
        : null,
    );
    // O estado do agente só vale com a conexão em dia: um estado guardado (sem rede) não diz o que a TV pensa agora.
    effect(() => {
      const state = this.store.state();
      const live = this.store.link() === 'ok' && state?.agentOnline === true;
      const value = live ? (state?.adbPermission ?? null) : null;
      const reason = live ? (state?.adbPermissionReason ?? null) : null;
      const phone = this.permission.phone();
      const offers = phone === 'missing' && this.access.launch();
      untracked(() => {
        if (this.permission.heldByPhone(phone)) return;
        // A folha aberta é a do celular: a TV já ter aceitado o computador não a fecha.
        const keep = offers && value === 'granted' && this.permission.sheetOpen();
        if (!keep) this.permission.observe(live ? value : phone, reason);
        if (offers) this.permission.offer();
      });
    });
    // Uma TV só deste celular conta os apps dela assim que o aceita, e a cada abertura da tela.
    effect(() => {
      if (!this.permission.phoneLists() || this.permission.needs()) return;
      untracked(() => void this.store.refreshShortcuts({ quiet: true, quietIntervalMs: 0 }));
    });
    // Sem tela que a hospede, a falta de permissão vira só o erro curto (nada aparece sozinho em outra tela).
    this.permission.attach();
    // Um painel modal que fecha libera a folha que ficou esperando por ele (o evento não sobe: vale a captura).
    const onClose = () => this.permission.modalClosed();
    document.addEventListener('close', onClose, true);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('close', onClose, true);
      this.permission.detach();
    });
  }
}
