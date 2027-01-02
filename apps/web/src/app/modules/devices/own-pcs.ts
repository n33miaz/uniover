import { Component, DestroyRef, inject, input, output, signal } from '@angular/core';
import { problemOf } from '../../core/auth/api-problem';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { DevicesApi, OwnPc } from './devices-api';
import { OwnPcName } from './own-pcs.name';
import { PcShare } from './pc-share';
import { PrelogonAccess } from './prelogon-access';
import { UnlockApprove } from './unlock-approve';
import { UnlockTrustCard } from './unlock-trust-card';

/** Os computadores que a própria conta pareou: vê, renomeia, tira o acesso e abre a trava de cada um, sem o administrador. */
@Component({
  selector: 'app-own-pcs',
  imports: [LoadingSkeleton, OwnPcName, PcShare, PrelogonAccess, UnlockApprove, UnlockTrustCard],
  templateUrl: './own-pcs.html',
  styleUrls: ['./fold.css', './devices.page.css'],
})
export class OwnPcs {
  private readonly api = inject(DevicesApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly unlockReady = input(false);
  readonly retried = output<void>();
  /** O resultado para a página mostrar; `text` nulo limpa o anterior. */
  readonly notice = output<{ text: string | null; error: boolean }>();

  protected readonly online = inject(ConnectivityService).online;
  protected readonly pcs = signal<readonly OwnPc[] | null>(null);
  /** A lista já foi lida: o computador que chega agora abre o lugar dele. */
  protected readonly settled = signal(false);
  protected readonly loadFailed = signal(false);
  /** 403: a API recusou a conta, então não há lista a mostrar. */
  protected readonly denied = signal(false);
  protected readonly revokingId = signal<string | null>(null);
  protected readonly busy = signal(false);
  private readonly sinceFormat = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  private request = 0;

  constructor() {
    void this.load();
  }

  /** Só a leitura mais nova vale: uma antiga não traz de volta o PC removido nem esconde o recém-pareado. */
  async load(): Promise<void> {
    const request = ++this.request;
    this.loadFailed.set(false);
    try {
      const pcs = await this.api.listOwn();
      if (request !== this.request) return;
      this.settled.set(this.pcs() !== null);
      this.pcs.set(pcs);
      this.denied.set(false);
    } catch (error) {
      if (request !== this.request) return;
      const denied = problemOf(error)?.status === 403;
      this.denied.set(denied);
      this.loadFailed.set(!denied);
    }
  }

  protected connection(pc: OwnPc): string {
    if (pc.connected) return $localize`:@@devices.connected:Conectado agora`;
    if (!pc.lastSeenAt) return $localize`:@@devices.disconnected:Desconectado`;
    const since = this.sinceFormat.format(new Date(pc.lastSeenAt));
    return $localize`:@@devices.no-contact-since:Sem contato desde ${since}:time:`;
  }

  protected revokeLabel(pc: OwnPc): string {
    return $localize`:@@devices.revoke-label:Tirar o acesso de ${pc.name}:name:`;
  }

  protected revokeQuestion(pc: OwnPc): string {
    return $localize`:@@devices.revoke-question:Tirar o acesso de ${pc.name}:name:? Ele para de receber comandos na hora.`;
  }

  protected askRevoke(pc: OwnPc): void {
    this.say(null);
    this.revokingId.set(pc.id);
  }

  protected async confirmRevoke(pc: OwnPc): Promise<void> {
    if (this.busy() || !this.online()) return;
    this.busy.set(true);
    try {
      await this.api.revokeOwn(pc.id);
      this.pcs.update((list) => list?.filter((item) => item.id !== pc.id) ?? null);
      this.say($localize`:@@devices.revoked:Acesso do computador removido.`);
      void this.load();
    } catch (error) {
      const problem = problemOf(error);
      if (problem?.status === 404) void this.load();
      else {
        this.say(
          problem?.isNetwork
            ? $localize`:@@devices.network:Sem conexão. Tente de novo.`
            : $localize`:@@devices.revoke-failed:Não foi possível tirar o acesso agora. Tente de novo.`,
          true,
        );
      }
    } finally {
      this.revokingId.set(null);
      this.busy.set(false);
    }
  }

  protected onRenamed(pc: OwnPc, name: string): void {
    this.pcs.update(
      (list) => list?.map((item) => (item.id === pc.id ? { ...item, name } : item)) ?? null,
    );
    this.say($localize`:@@devices.renamed:Nome do computador alterado.`);
    // Passa à frente de uma leitura em andamento, que ainda traria o nome antigo.
    void this.load();
  }

  private say(text: string | null, error = false): void {
    // A resposta pode chegar com a tela já fechada, e emitir ali lança erro.
    if (!this.destroyRef.destroyed) this.notice.emit({ text, error });
  }
}
