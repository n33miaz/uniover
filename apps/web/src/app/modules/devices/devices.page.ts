import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DOCUMENT,
  DestroyRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { SessionState } from '../../core/session/session-state';
import { AdminMark } from '../../shared/ui/admin-mark';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { AccountSwitch, type SwitchSheet } from './account-switch';
import { ConnectSheet } from './connect-sheet';
import { AgentLogSheet } from './agent-log-sheet';
import { AgentBeacon, StartupLine, agoText, startupLine } from './agent-beacon';
import { AgentUpdateStatus } from './agent-update-status';
import { AgentAlert, DeviceAgent, DeviceTv, DevicesApi, MaintenanceAction } from './devices-api';
import { DownloadHelp } from './download-help';
import {
  connection,
  lastSeen,
  pairedAt,
  platform,
  showsLastSeen,
  tvSummary,
  updateReady,
  updateWarning,
  uptime,
  version,
} from './devices.page.agent-text';
import { type GuestPairOutcome, GuestPairSheet, hasTvModule } from './guest-pair-sheet';
import { InstallerOffers } from './installer-offer';
import {
  maintenanceErrorText,
  maintenanceQuestion,
  maintenanceSentText,
  outdatedText,
  restartLabel,
  revokeErrorText,
  revokeLabel,
  revokeQuestion,
  rollbackLabel,
  updateLabel,
  viewLogLabel,
} from './maintenance-text';
import { OwnPcs } from './own-pcs';
import { OwnPcName } from './own-pcs.name';
import { PairOutcome, PairSheet } from './pair-sheet';
import { PcOwner } from './pc-owner';
import { PcShare } from './pc-share';
import { PrelogonAccess } from './prelogon-access';
import { ScanConnect, type ScanReading } from './scan-connect';
import { formatCodeInput } from './pairing-code';
import { UnlockGate, UnlockTrustCard, UnlockTrustGate } from './unlock-trust-card';
import { browserName, isWindowsPc } from './windows-pc';

/** Parâmetro do endereço que o QR do agente traz (`?codigo=XXXX-XXXX`). */
const CODE_PARAM = 'codigo';

/** Esta tela, para voltar a ela depois de trocar de conta. */
const PAGE_PATH = '/ajustes/dispositivos';

/** A permissão que a API pede para a conta abrir a trava de tela dos próprios computadores. */
const PC_MODULE = 'module:pc';

/** De quanto em quanto tempo o "Ligado há" é recalculado com a página aberta. */
export const UPTIME_REFRESH_MS = 30_000;
/** De quanto em quanto tempo a lista se atualiza sozinha enquanto a página está à vista. */
export const LIST_REFRESH_MS = 30_000;

/**
 * Dispositivos: lista dos agentes pareados, pareamento por código (com passkey), recusa de código e revogação.
 * Escrita nunca passa pela fila offline: sem rede, os botões ficam desabilitados e a tela explica.
 *
 * O QR que o agente mostra no PC abre esta tela com o código no endereço: a folha de aprovação já sobe com ele
 * preenchido e o parâmetro sai do endereço na hora (o código não fica no histórico nem em cópia do link). Quem não
 * pode aprovar para os outros (convidado) vê só os PCs que ele mesmo pareou (`OwnPcs`; a trava de tela pede o módulo do PC), baixa o conector
 * e aprova o PC dele como a PRÓPRIA TV (folha própria, com a senha reconfirmada). Em PC com Windows há ainda a folha "Conectar este PC".
 *
 * Manutenção remota (só o administrador, que é quem chega até aqui): cada aparelho mostra a versão instalada, o sistema,
 * a TV e o último contato, e oferece "Ver registro" (folha com o fim do registro do agente), "Atualizar agora" e
 * "Reiniciar o agente". As duas últimas pedem uma confirmação na tela e a passkey (o interceptador abre o diálogo).
 */
@Component({
  selector: 'app-devices-page',
  host: { 'data-screen-ready': 'settings-data' },
  imports: [
    AdminMark,
    PairSheet,
    ConnectSheet,
    DownloadHelp,
    AgentLogSheet,
    AgentUpdateStatus,
    GuestPairSheet,
    LoadingSkeleton,
    ScanConnect,
    RouterLink,
    NgTemplateOutlet,
    OwnPcs,
    OwnPcName,
    PcOwner,
    PcShare,
    PrelogonAccess,
    UnlockTrustCard,
  ],
  templateUrl: './devices.page.html',
  styleUrls: ['./fold.css', './devices.page.css'],
})
export class DevicesPage {
  private readonly api = inject(DevicesApi);
  private readonly unlockTrust = inject(UnlockTrustGate);
  private readonly connectivity = inject(ConnectivityService);
  private readonly session = inject(SessionState);
  private readonly accounts = inject(AccountSwitch);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly online = this.connectivity.online;
  protected readonly agents = signal<readonly DeviceAgent[] | null>(null);
  /** A lista já foi lida: o que chega agora abre o lugar dele, em vez de entrar em cascata. */
  protected readonly settled = signal(false);
  protected readonly loadFailed = signal(false);
  /** Avisos de queda ainda não vistos; falhar em lê-los nunca atrapalha a lista. */
  protected readonly alerts = signal<readonly AgentAlert[]>([]);
  protected readonly dismissingAlertId = signal<string | null>(null);
  /** A última baliza de partida e a última conexão recusada, por computador; falhar em lê-las nunca atrapalha a lista. */
  protected readonly beacons = signal<readonly AgentBeacon[]>([]);
  /** As TVs e o computador de cada uma; sem elas a seção some. */
  protected readonly tvs = signal<readonly DeviceTv[]>([]);
  protected readonly unlockGate = signal<UnlockGate>('off');
  /** Só na tela do administrador: o PC em uso que aceita aprovar agora. A lista própria já diz isso de cada PC. */
  protected readonly unlockPc = signal<string | null>(null);
  protected readonly pairing = signal(false);
  protected readonly connecting = signal(false);
  /** Código vindo do endereço (já no formato da tela) para a folha de aprovação. */
  protected readonly linkedCode = signal('');
  /** A API só deixa o dono listar e aprovar; o convidado que chega pelo QR vê um aviso no lugar. */
  protected readonly canManage = !this.session.isGuest();
  /** Toda conta que não administra baixa o conector e aprova o PC dela sozinha (a API confere a senha recente e o limite). */
  protected readonly canPairSelf = !this.canManage;
  /** Sem saber as permissões, pergunta à API. */
  private readonly canUnlockOwn = computed(
    () => this.session.knownPermissions()?.includes(PC_MODULE) ?? true,
  );
  protected readonly withTv = computed(() => hasTvModule(this.session));
  private readonly ownPcs = viewChild(OwnPcs);
  protected readonly guestPairing = signal(false);
  /** A leitura que a câmera do celular trouxe: conecta sem botão (`ScanConnect`). */
  protected readonly scanned = signal<ScanReading | null>(null);
  private readonly installers = inject(InstallerOffers);
  protected readonly offer = this.installers.windows;
  protected readonly loadingLabel = $localize`:@@devices.loading:Carregando os computadores…`;
  /** O conector só existe para Windows: nos outros aparelhos a tela diz isso em vez de oferecer o download. */
  protected readonly windowsPc = isWindowsPc(navigator);
  protected readonly browser = browserName(navigator);
  protected readonly revokingId = signal<string | null>(null);
  /**
   * Com que dobras a manutenção volta depois da confirmação em linha, que troca o bloco inteiro. Só muda quando a pergunta
   * abre: escrita a cada toque, chegaria depois do toque seguinte e desfaria o que a pessoa acabou de fazer.
   */
  protected readonly maintenanceOpen = signal<ReadonlySet<string>>(new Set());
  private readonly openFolds = new Set<string>();
  /** O pedido de atualizar ou reiniciar que espera a confirmação do dono, ou que está em andamento. */
  protected readonly maintaining = signal<{ id: string; action: MaintenanceAction } | null>(null);
  /** O aparelho cujo registro está aberto na folha. */
  protected readonly viewingLog = signal<DeviceAgent | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal<string | null>(null);
  protected readonly messageIsError = signal(false);
  /** O aviso é o de um computador recém-aprovado: diz também de quem ele é. */
  protected readonly justPaired = signal(false);
  private readonly uptimeTick = signal(0);
  private refreshing = false;
  protected readonly contactFormat = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  protected readonly pairedAt = pairedAt;
  protected readonly showsLastSeen = showsLastSeen;
  protected readonly lastSeen = lastSeen;
  protected readonly platform = platform;
  protected readonly version = version;
  protected readonly updateWarning = updateWarning;
  protected readonly tvSummary = tvSummary;
  protected readonly connection = connection;

  constructor() {
    const timer = setInterval(() => this.uptimeTick.update((tick) => tick + 1), UPTIME_REFRESH_MS);
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => clearInterval(timer));
    if (this.canManage) {
      void this.load();
      this.keepFresh(inject(DOCUMENT), destroyRef);
    } else if (this.canUnlockOwn()) void this.loadUnlockGate();
    if (this.canPairSelf && this.windowsPc) this.installers.load();
    const kept = this.accounts.resume(PAGE_PATH);
    if (kept?.sheet === 'pair') this.confirmScanned(kept.code);
    else if (kept?.sheet === 'connect' && this.canManage) this.connecting.set(true);
    // Assina em vez de ler uma vez: com o app já aberto nesta tela, um novo QR muda só o endereço.
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const raw = params.get(CODE_PARAM);
      if (raw === null) return;
      this.dropCodeFromUrl();
      if (raw.trim() && (this.canManage || this.canPairSelf)) {
        this.closeSheets();
        this.scanned.set({ code: formatCodeInput(raw) });
      }
    });
  }

  /** Só o cartão com a linha "Ligado há" acompanha o relógio da página. */
  protected uptime(agent: DeviceAgent): string | null {
    const text = uptime(agent);
    if (text) this.uptimeTick();
    return text;
  }

  protected noteFold(agent: DeviceAgent, event: Event): void {
    if ((event.target as HTMLDetailsElement).open) this.openFolds.add(agent.id);
    else this.openFolds.delete(agent.id);
  }

  protected viewLogLabel(agent: DeviceAgent): string {
    return viewLogLabel(agent);
  }

  protected readonly updateReady = updateReady;

  protected updateLabel(agent: DeviceAgent): string {
    return updateLabel(agent);
  }

  protected restartLabel(agent: DeviceAgent): string {
    return restartLabel(agent);
  }

  protected rollbackLabel(agent: DeviceAgent): string {
    return rollbackLabel(agent);
  }

  protected maintenanceQuestion(agent: DeviceAgent, action: MaintenanceAction): string {
    return maintenanceQuestion(agent, action);
  }

  /** O registro: sem a capacidade (agente antigo) a tela já explica, sem gastar um pedido que a API recusaria. */
  protected openLog(agent: DeviceAgent): void {
    this.say(null);
    this.revokingId.set(null);
    this.maintaining.set(null);
    if (!agent.canReadLogs) {
      this.say(outdatedText(), true);
      return;
    }
    this.viewingLog.set(agent);
  }

  protected askMaintenance(agent: DeviceAgent, action: MaintenanceAction): void {
    this.say(null);
    this.revokingId.set(null);
    if (!agent.canMaintain || (action === 'rollback' && !agent.canRollback)) {
      this.maintaining.set(null);
      this.say(outdatedText(), true);
      return;
    }
    this.maintenanceOpen.set(new Set(this.openFolds));
    this.maintaining.set({ id: agent.id, action });
  }

  protected async confirmMaintenance(agent: DeviceAgent): Promise<void> {
    const pending = this.maintaining();
    if (!pending || pending.id !== agent.id || this.busy() || !this.online()) return;
    this.busy.set(true);
    try {
      await this.api.maintain(agent.id, pending.action);
      this.maintaining.set(null);
      this.say(maintenanceSentText(pending.action), false);
    } catch (error) {
      this.maintaining.set(null);
      this.say(maintenanceErrorText(error), true);
    } finally {
      this.busy.set(false);
    }
  }

  protected revokeLabel(agent: DeviceAgent): string {
    return revokeLabel(agent);
  }

  protected revokeQuestion(agent: DeviceAgent): string {
    return revokeQuestion(agent);
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    void this.loadExtras();
    void this.loadUnlockGate();
    try {
      const agents = await this.api.list();
      this.settled.set(this.agents() !== null);
      this.agents.set(agents);
    } catch {
      this.loadFailed.set(true);
    }
  }

  private keepFresh(doc: Document, destroyRef: DestroyRef): void {
    const refresh = () => {
      if (doc.visibilityState === 'visible') void this.refresh();
    };
    const timer = setInterval(refresh, LIST_REFRESH_MS);
    doc.addEventListener('visibilitychange', refresh);
    destroyRef.onDestroy(() => {
      clearInterval(timer);
      doc.removeEventListener('visibilitychange', refresh);
    });
  }

  /**
   * Atualiza a lista e os avisos sem esqueleto e sem erro: o que falhar fica como estava. Antes da primeira lista, quem
   * cuida é `load()`.
   */
  private async refresh(): Promise<void> {
    const agents = this.agents();
    if (this.refreshing || !agents) return;
    this.refreshing = true;
    this.settled.set(true);
    const alerts = this.alerts();
    try {
      await Promise.allSettled([
        this.api.list().then((next) => {
          // A lista mudou na tela durante o pedido: a resposta pode ser anterior à mudança.
          if (this.agents() === agents) this.agents.set(next);
        }),
        this.api.alerts().then((next) => {
          if (this.alerts() === alerts) this.alerts.set(next);
        }),
      ]);
    } finally {
      this.refreshing = false;
    }
  }

  protected async loadUnlockGate(): Promise<void> {
    const gate = await this.unlockTrust.read();
    if (gate === 'ready' && this.canManage) {
      try {
        const pc = await this.api.currentPc();
        this.unlockPc.set(pc?.unlock ? pc.id : null);
      } catch {
        // A falha só esconde o botão; a lista segue.
        this.unlockPc.set(null);
      }
    }
    this.unlockGate.set(gate);
  }

  protected hasActivePc(): boolean {
    // Na lista da própria conta, `OwnPcs` só mostra o aviso quando há computador.
    if (!this.canManage) return true;
    return this.agents()?.some((agent) => !agent.revoked) ?? false;
  }

  /** Avisos e TVs são acréscimos: se falharem, a lista de computadores segue como está. */
  private async loadExtras(): Promise<void> {
    // `then` captura também o erro síncrono de um cliente incompleto: ler o acréscimo nunca derruba a tela.
    const [alerts, tvs, beacons] = await Promise.allSettled([
      Promise.resolve().then(() => this.api.alerts()),
      Promise.resolve().then(() => this.api.tvs()),
      Promise.resolve().then(() => this.api.beacons()),
    ]);
    this.alerts.set(alerts.status === 'fulfilled' ? alerts.value : []);
    this.tvs.set(tvs.status === 'fulfilled' ? tvs.value : []);
    this.beacons.set(beacons.status === 'fulfilled' ? beacons.value : []);
  }

  /**
   * Por que um computador desconectado está fora, quando o próprio computador ou o servidor deixou pista disso depois do
   * último contato: "Não conseguiu iniciar: ..." ou "Credencial recusada". Conectado, revogado ou sem pista: nada.
   */
  protected startup(agent: DeviceAgent): StartupLine | null {
    if (agent.revoked) return null;
    const beacon = this.beacons().find((item) => item.agentId === agent.id);
    return startupLine(agent.connected, agent.lastSeenAt ?? null, beacon);
  }

  protected startupAgo(line: StartupLine): string {
    return agoText(line.at, Date.now());
  }

  protected alertTitle(alert: AgentAlert): string {
    const name = alert.agentName;
    if (alert.kind === 'update_failed') {
      // Título curto, que cabe numa linha ao lado do botão; o nome do computador vai na linha de baixo.
      return $localize`:@@devices.alert.update-failed:Falha de Atualização`;
    }
    return alert.recoveredAt
      ? $localize`:@@devices.alert.back:${name}:name: voltou`
      : $localize`:@@devices.alert.down:${name}:name: está sem sinal`;
  }

  protected alertDetail(alert: AgentAlert): string {
    const since = this.contactFormat.format(new Date(alert.recoveredAt ?? alert.detectedAt));
    if (alert.kind === 'update_failed') {
      const name = alert.agentName;
      return $localize`:@@devices.alert.update-failed-at:${name}:name:, em ${since}:time:`;
    }
    return alert.recoveredAt
      ? $localize`:@@devices.alert.back-at:Voltou em ${since}:time:`
      : $localize`:@@devices.alert.down-at:Sem sinal desde ${since}:time:`;
  }

  protected async dismissAlert(alert: AgentAlert): Promise<void> {
    if (this.dismissingAlertId()) return;
    this.dismissingAlertId.set(alert.id);
    try {
      await this.api.markAlertSeen(alert.id);
      this.alerts.update((items) => items.filter((item) => item.id !== alert.id));
    } catch {
      this.say(
        $localize`:@@devices.alert.dismiss-failed:Não foi possível dispensar o aviso agora.`,
        true,
      );
    } finally {
      this.dismissingAlertId.set(null);
    }
  }

  /** O computador que controla a TV, pelo nome (a TV só guarda o identificador dele). Sem a lista lida, não se sabe. */
  protected tvComputer(tv: DeviceTv): string | null {
    const agents = this.agents();
    if (!agents) return null;
    const agent = agents.find((item) => item.slug === tv.agentSlug);
    return agent
      ? $localize`:@@devices.tv.computer:Computador: ${agent.name}:name:`
      : $localize`:@@devices.tv.no-computer:Sem computador`;
  }

  protected tvState(tv: DeviceTv): string {
    return tv.online
      ? $localize`:@@devices.tv.online:Online`
      : $localize`:@@devices.tv.offline:Sem Conexão`;
  }

  /** A API não sabe de quem é o computador: a pessoa confere e confirma na folha de sempre. */
  protected confirmScanned(code: string): void {
    this.scanned.set(null);
    if (this.canManage) this.openPair(code);
    else this.openGuestPair(code);
  }

  /** Sai desta conta e volta a esta tela; com uma folha, ela reabre, e a do código com o que já estava digitado. */
  protected switchAccount(sheet?: SwitchSheet, code?: string): void {
    void this.accounts.leave({ path: PAGE_PATH, sheet, code });
  }

  protected onScanChanged(): void {
    if (this.canManage) void this.load();
    else this.loadOwn();
  }

  protected loadOwn(): void {
    const own = this.ownPcs();
    if (!own) return;
    void own.load();
    void this.loadUnlockGate();
  }

  private closeSheets(): void {
    this.say(null);
    this.pairing.set(false);
    this.guestPairing.set(false);
    this.connecting.set(false);
  }

  protected openPair(code = ''): void {
    this.revokingId.set(null);
    this.say(null);
    this.connecting.set(false);
    this.linkedCode.set(code);
    this.pairing.set(true);
  }

  protected openGuestPair(code = ''): void {
    this.say(null);
    this.linkedCode.set(code);
    this.guestPairing.set(true);
  }

  protected onGuestPaired(outcome: GuestPairOutcome): void {
    this.guestPairing.set(false);
    if (outcome.kind === 'denied') {
      this.sayDenied();
      return;
    }
    this.loadOwn();
    this.say(
      outcome.tv
        ? $localize`:@@devices.guest-paired:Computador conectado. A sua TV já aparece no controle.`
        : $localize`:@@devices.guest-paired-pc:Computador conectado. Ele já aparece na lista de computadores.`,
      false,
    );
    this.justPaired.set(true);
  }

  private sayDenied(): void {
    this.say($localize`:@@devices.denied:Código recusado. Nenhum computador foi conectado.`, false);
  }

  protected openConnect(): void {
    this.revokingId.set(null);
    this.say(null);
    this.connecting.set(true);
  }

  /** Tira o código do endereço sem empilhar histórico: voltar não reabre a folha com um código já usado. */
  private dropCodeFromUrl(): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { [CODE_PARAM]: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  protected closePair(): void {
    this.pairing.set(false);
  }

  protected async onPaired(outcome: PairOutcome): Promise<void> {
    this.pairing.set(false);
    if (outcome.kind === 'denied') {
      this.sayDenied();
      return;
    }
    const name = outcome.name;
    this.say(
      name
        ? $localize`:@@devices.approved-named:Computador ${name}:name: conectado.`
        : $localize`:@@devices.approved:Computador conectado.`,
      false,
    );
    this.justPaired.set(true);
    await this.load();
  }

  protected onRenamed(agent: DeviceAgent, name: string): void {
    this.agents.update(
      (list) => list?.map((item) => (item.id === agent.id ? { ...item, name } : item)) ?? null,
    );
    this.say($localize`:@@devices.renamed:Nome do computador alterado.`);
    // Os avisos de queda trazem o nome do computador.
    void this.loadExtras();
  }

  protected askRevoke(agent: DeviceAgent): void {
    this.say(null);
    this.maintenanceOpen.set(new Set(this.openFolds));
    this.maintaining.set(null);
    this.revokingId.set(agent.id);
  }

  protected async confirmRevoke(agent: DeviceAgent): Promise<void> {
    if (this.busy() || !this.online()) return;
    this.busy.set(true);
    try {
      await this.api.revoke(agent.id);
      this.agents.update(
        (list) =>
          list?.map((item) => (item.id === agent.id ? { ...item, revoked: true } : item)) ?? null,
      );
      this.revokingId.set(null);
      this.say($localize`:@@devices.revoked:Acesso do computador removido.`, false);
    } catch (error) {
      this.revokingId.set(null);
      this.say(revokeErrorText(error), true);
    } finally {
      this.busy.set(false);
    }
  }

  protected say(text: string | null, isError = false): void {
    this.message.set(text);
    this.messageIsError.set(isError);
    this.justPaired.set(false);
  }
}
