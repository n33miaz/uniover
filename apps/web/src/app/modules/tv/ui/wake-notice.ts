import { Component, computed, inject, signal } from '@angular/core';
import { TvNoticeBoard } from '../data/tv-notice-board';
import { noticeButton, noticeLabel, wakeDetail } from '../data/tv-notice-texts';
import { TvStore } from '../data/tv-store';
import type { TvWakeHint } from '../data/tv-types';
import { TvPanel } from './tv-panel';

/**
 * Aviso curto de ligar a TV pelo celular (só TV TCL; o agente é quem sabe e conta em `wakeHints`). Dois casos:
 * - `screenless_off`: o "Screenless service" está desligado na TV, e o aviso diz o caminho no menu para ligá-lo;
 * - `replug`: ligar pela rede ficou sem resposta, numa TV que liga sozinha quando a energia volta.
 *
 * Só lê o estado: nada daqui grava na TV nem abre aviso nela. A linha de aviso (`TvNoticeBoard`) diz só o que fazer; "Ver"
 * abre um painel com a instrução inteira, e o "Ok" dele cala o aviso até o app abrir de novo.
 */
@Component({
  selector: 'app-tv-wake-notice',
  imports: [TvPanel],
  templateUrl: './wake-notice.html',
  styleUrl: './wake-notice.css',
})
export class WakeNotice {
  private readonly store = inject(TvStore);
  private readonly dismissed = signal<ReadonlySet<TvWakeHint>>(new Set());

  /** O aviso da vez: tirar da tomada vem antes (a TV não ligou agora), o ajuste do menu depois. */
  protected readonly hint = computed<TvWakeHint | null>(() => {
    const state = this.store.state();
    if (this.store.link() !== 'ok' || state?.agentOnline !== true) return null;
    const hints = state.wakeHints ?? [];
    const hidden = this.dismissed();
    return (
      (['replug', 'screenless_off'] as const).find(
        (item) => hints.includes(item) && !hidden.has(item),
      ) ?? null
    );
  });

  /** A instrução aberta por "Ver"; fica a mesma enquanto o painel está aberto. */
  protected readonly reading = signal<TvWakeHint | null>(null);
  protected readonly detail = wakeDetail;
  protected readonly label = (hint: TvWakeHint) =>
    noticeLabel(hint === 'replug' ? 'remote' : 'adjust');

  constructor() {
    inject(TvNoticeBoard).claim('wake', () => {
      const hint = this.hint();
      return (
        hint && {
          level: 'action',
          label: this.label(hint),
          detail: wakeDetail(hint),
          button: { text: noticeButton('show'), run: () => this.reading.set(hint) },
        }
      );
    });
  }

  protected dismiss(hint: TvWakeHint): void {
    this.dismissed.update((current) => new Set([...current, hint]));
  }
}
