import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthLayout } from '../../core/auth/auth-layout';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { ConnectNews } from './connect-news';
import { ConnectProgress } from './connect-progress';
import { ConnectSteps } from './connect-steps';
import { ConnectVisit } from './connect-visit';
import { type ApprovedPc, type DeviceAgent, DevicesApi } from './devices-api';
import { GuestPairSheet } from './guest-pair-sheet';
import { type InstallerOffer, InstallerOffers } from './installer-offer';
import { pairApprover } from './pair-approver';
import { type PairOutcome, PairSheet } from './pair-sheet';
import { PC_WATCH_CONFIG, watchNewPc } from './pc-watch';
import { TransientNotice } from './transient-notice';
import { type DesktopSystem, browserName, desktopSystem, isPhone } from './windows-pc';

/** Caminho desta página, para o endereço que a pessoa leva do celular (ou de outro computador) ao PC. */
const PAGE_PATH = '/conectar';

/** O leitor de tela precisa deste instante para conhecer a região dos avisos antes do primeiro texto. */
const REGION_MS = 100;

/** Onde conferir o código do release e ler o conector antes de abrir. */
const REPO = 'https://github.com/n33miaz/uniover';

const SYSTEMS: readonly { readonly id: DesktopSystem; readonly name: string }[] = [
  { id: 'windows', name: 'Windows' },
  { id: 'mac', name: 'Mac' },
  { id: 'linux', name: 'Linux' },
];

/**
 * Página pública `/conectar`. No Windows mostra um passo de cada vez (baixar, abrir, instalar, aprovar, pronto) e muda
 * sozinha com o que dá para observar: o clique em baixar, a volta à aba, e, com a conta do administrador, a conexão do
 * computador aprovado aqui. O que o navegador não conta (arquivo guardado, QR na tela) avança por um botão, e um
 * computador aprovado em outro lugar só entra quando a pessoa o confirma pelo nome: a API não diz de quem ele é. A
 * aprovação usa as mesmas folhas de Dispositivos: a pessoa digita o código que o PC mostra e confirma com a passkey ou a
 * senha. Mac e Linux dizem que ainda não há programa. Fica fora da casca e sem guarda de login.
 */
@Component({
  selector: 'app-connect-page',
  imports: [
    AuthLayout,
    RouterLink,
    NgTemplateOutlet,
    ConnectNews,
    ConnectProgress,
    ConnectSteps,
    GuestPairSheet,
    PairSheet,
    TransientNotice,
  ],
  providers: [ConnectVisit],
  templateUrl: './connect.page.html',
  styleUrl: './connect.page.css',
})
export class ConnectPage {
  private readonly offers = inject(InstallerOffers);
  private readonly session = inject(SessionState);
  private readonly visit = inject(ConnectVisit);
  private readonly doc = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Celular ou TV: nada se instala aqui, a página manda abrir no computador. */
  protected readonly notDesktop = desktopSystem(navigator) === null;
  protected readonly phone = isPhone(navigator);
  protected readonly browser = browserName(navigator);
  protected readonly phase = this.visit.phase;
  protected readonly pc = this.visit.pc;
  protected readonly canGoBack = this.visit.canGoBack;
  /** Com a instalação em curso, recarregar volta ao Windows mesmo num computador que abriu como outro sistema. */
  protected readonly system = signal<DesktopSystem>(
    this.phase() === 'start' ? (desktopSystem(navigator) ?? 'windows') : 'windows',
  );
  /** Um dos passos depois do primeiro está na tela. */
  protected readonly underway = computed(
    () => this.phase() === 'connected' || (this.system() === 'windows' && this.phase() !== 'start'),
  );
  protected readonly otherSystems = computed(() => SYSTEMS.filter((s) => s.id !== this.system()));
  private readonly downloaded = signal<InstallerOffer | null>(null);
  /** O arquivo que a pessoa baixou: os passos seguem esse, mesmo que a oferta mude depois. */
  protected readonly offer = computed(() => this.downloaded() ?? this.offers.windows());

  protected readonly hashCommand = computed(
    () => `Get-FileHash $HOME\\Downloads\\${this.offer().file}`,
  );
  protected readonly releasesUrl = `${REPO}/releases/latest`;
  protected readonly cmdSourceUrl = `${REPO}/blob/main/apps/web/public/conectar/conectar-uniover.cmd`;

  /** O endereço mostrado (sem o esquema, mais curto de digitar) e o copiado (completo). */
  protected readonly address = `${location.host}${PAGE_PATH}`;
  private readonly fullAddress = `${location.origin}${PAGE_PATH}`;
  protected readonly canCopy = typeof navigator.clipboard?.writeText === 'function';

  /** Há conta aberta (também a sessão ainda por confirmar, sem rede): a página mostra quem é em vez de pedir a entrada. */
  protected readonly signedIn = computed(
    () => this.session.status() === 'authenticated' || this.session.status() === 'pending',
  );
  /** A página já apareceu: só então entra um aviso, numa região que o leitor de tela já conhece. */
  private readonly drawn = signal(false);
  /** Quem é, só no primeiro passo e uma vez: voltar a ele não repete o aviso. */
  protected readonly welcome = computed(() => {
    if (
      !this.drawn() ||
      this.notDesktop ||
      this.moved() ||
      this.phase() !== 'start' ||
      !this.signedIn()
    )
      return null;
    const name = this.session.user()?.displayName;
    return name
      ? $localize`:@@devices.connect-page.signed-in-as:Você entrou como ${name}:name:.`
      : $localize`:@@devices.connect-page.signed-in:Você entrou na sua conta.`;
  });
  /** O aviso do que acabou de acontecer; sai sozinho ou quando o passo muda. */
  protected readonly notice = signal<{ readonly text: string } | null>(null);

  /** A pessoa já mudou de passo: só então a troca se anima, e para que lado. */
  protected readonly moved = signal<'forward' | 'back' | null>(null);

  /** A conta não lista computadores (convidado): a página não vê a conexão e deixa a pessoa dizer que aprovou. */
  private readonly listRefused = signal(false);
  protected readonly canWatch = computed(() => this.signedIn() && !this.listRefused());
  /** A vigia chegou ao limite de tempo; mudar de passo ou pedir de novo a religa. */
  protected readonly stopped = signal(false);
  /** Dito só nos passos em que a pessoa espera o computador. */
  protected readonly stopNotice = computed(
    () =>
      this.stopped() &&
      this.canWatch() &&
      (this.phase() === 'approve' || this.phase() === 'approved'),
  );
  /** Os computadores novos que não foram aprovados aqui, para a pessoa dizer se algum é o dela. */
  private readonly others = signal<readonly DeviceAgent[]>([]);
  /** Com a folha do código aberta nada se oferece: o computador pode ser justamente o que ela está aprovando. */
  protected readonly news = computed(() => {
    if (!this.canWatch() || this.approving() || this.phase() === 'connected') return [];
    const windows = this.system() === 'windows';
    if (windows && this.phase() === 'start') return [];
    // No Mac e no Linux não há passos na tela: ali só serve o computador já conectado.
    return this.others().filter((a) => a.id !== this.pc()?.id && (windows || a.connected));
  });
  /** Só vigia com a instalação em curso: um computador de outra pessoa não cobre o botão de baixar. */
  private readonly watching = computed(
    () =>
      !this.notDesktop &&
      this.canWatch() &&
      !this.stopped() &&
      this.phase() !== 'connected' &&
      (this.system() !== 'windows' || this.phase() !== 'start'),
  );

  private readonly pairing = pairApprover(this.session);
  protected readonly approver = this.pairing.approver;
  protected readonly guestHasTv = this.pairing.guestHasTv;
  protected readonly approving = signal(false);
  private account: string | null | undefined;

  constructor() {
    // Só descobre se há sessão (renovando o cookie); nunca leva a outra tela, porque a página é pública.
    void inject(AuthService).init();
    this.offers.load();
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const timer = setTimeout(() => this.drawn.set(true), REGION_MS);
      destroyRef.onDestroy(() => clearTimeout(timer));
    });

    effect(() => {
      const user = this.session.user()?.id ?? null;
      if (user || this.session.status() === 'anonymous') {
        untracked(() => this.onAccount(user));
      }
    });

    const devices = inject(DevicesApi);
    const config = inject(PC_WATCH_CONFIG);
    effect((onCleanup) => {
      if (!this.watching()) return;
      const openedAt = untracked(this.visit.startedAt);
      const stop = watchNewPc({
        ...config,
        list: async () => (await devices.list()).filter((a) => !this.visit.wasSeen(a.id)),
        doc: this.doc,
        openedAt,
        // Com a folha aberta a aprovação ainda não chegou aqui: nada termina por baixo dela.
        expected: () => (this.approving() ? null : (this.visit.pc()?.id ?? null)),
        found: (pc) => this.move(() => this.visit.connected(pc)),
        others: (pcs) => this.others.set(pcs),
        expired: () => this.stopped.set(true),
        refused: () => this.listRefused.set(true),
      });
      onCleanup(stop);
    });

    let hiddenAt: number | null = null;
    const onVisibility = () => {
      if (this.doc.visibilityState === 'hidden') {
        hiddenAt = Date.now();
      } else if (hiddenAt !== null) {
        const away = Date.now() - hiddenAt;
        hiddenAt = null;
        this.move(() => this.visit.returned(away));
      }
    };
    this.doc.addEventListener('visibilitychange', onVisibility);
    destroyRef.onDestroy(() => this.doc.removeEventListener('visibilitychange', onVisibility));
  }

  protected choose(system: DesktopSystem): void {
    this.system.set(system);
    this.focusTitle();
  }

  /** O clique em baixar: o navegador guarda o arquivo e a página passa ao que fazer com ele. */
  protected startDownload(): void {
    this.downloaded.set(this.offers.windows());
    this.move(() => this.visit.begin('download'));
    this.say($localize`:@@devices.connect-page.download-started:Download iniciado.`);
  }

  protected haveFile(): void {
    this.move(() => this.visit.begin('open'));
  }

  protected next(): void {
    this.move(() => this.visit.next());
  }

  protected back(): void {
    this.move(() => this.visit.back(), 'back');
  }

  protected restart(): void {
    this.downloaded.set(null);
    this.move(() => this.visit.restart(), 'back');
  }

  protected onPaired(outcome: PairOutcome): void {
    this.approving.set(false);
    if (outcome.kind === 'approved') this.onApproved(outcome.pc);
    else this.say($localize`:@@devices.connect-page.denied:Código recusado. Nada foi conectado.`);
  }

  protected onApproved(pc: ApprovedPc | undefined): void {
    this.approving.set(false);
    this.move(() => (pc ? this.visit.approved(pc) : this.visit.next()));
  }

  /** A pessoa reconheceu pelo nome um computador aprovado em outro lugar (o celular, quase sempre). */
  protected confirm(pc: DeviceAgent): void {
    this.lookAgain();
    this.move(() => (pc.connected ? this.visit.connected(pc) : this.visit.approved(pc)));
  }

  protected lookAgain(): void {
    this.stopped.set(false);
    this.focusTitle();
  }

  /** Copia o endereço desta página; recusado pelo navegador, o endereço continua à vista para digitar. */
  protected async copyAddress(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.fullAddress);
      this.say($localize`:@@devices.connect-page.copied:Endereço copiado.`);
    } catch {
      this.notice.set(null);
    }
  }

  /** Outra conta nesta aba: a visita recomeça e nada do que a anterior via continua na tela. */
  private onAccount(user: string | null): void {
    if (user === this.account) return;
    this.account = user;
    this.others.set([]);
    this.listRefused.set(false);
    this.stopped.set(false);
    if (!this.visit.belongsTo(user)) return;
    this.system.set(desktopSystem(navigator) ?? 'windows');
    this.downloaded.set(null);
    this.approving.set(false);
    this.notice.set(null);
    this.moved.set(null);
  }

  private say(text: string): void {
    this.notice.set({ text });
  }

  /** Muda a fase e, se ela mudou mesmo, tira o que era do passo anterior e leva o foco ao título novo. */
  private move(change: () => void, direction: 'forward' | 'back' = 'forward'): void {
    const before = this.phase();
    change();
    if (this.phase() === before) return;
    this.moved.set(direction);
    this.notice.set(null);
    this.approving.set(false);
    this.stopped.set(false);
    this.focusTitle();
  }

  /** O botão tocado sai da tela com o passo; o foco que se perderia vai ao título. Foco em outro lugar fica onde está. */
  private focusTitle(): void {
    afterNextRender(
      () => {
        const active = this.doc.activeElement;
        if (!active || active === this.doc.body)
          this.host.nativeElement.querySelector<HTMLElement>('h1')?.focus();
      },
      { injector: this.injector },
    );
  }
}
