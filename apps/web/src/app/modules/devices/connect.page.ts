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
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthLayout } from '../../core/auth/auth-layout';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { AccountSwitch } from './account-switch';
import { ConnectLink } from './connect-link';
import { ConnectProgress } from './connect-progress';
import { ConnectSteps } from './connect-steps';
import { ConnectVisit } from './connect-visit';
import { ConnectHandOver } from './connect.page.hand-over';
import type { ApprovedPc } from './devices-api';
import { DownloadHelp } from './download-help';
import { GuestPairSheet, hasTvModule } from './guest-pair-sheet';
import { type InstallerOffer, InstallerOffers } from './installer-offer';
import { pairApprover } from './pair-approver';
import { type PairOutcome, PairSheet } from './pair-sheet';
import { PcOwner } from './pc-owner';
import { TransientNotice } from './transient-notice';
import { type DesktopSystem, browserName, desktopSystem, isPhone, isWindowsPc } from './windows-pc';

/** Caminho desta página, para o endereço que a pessoa leva do celular (ou de outro computador) ao PC. */
const PAGE_PATH = '/conectar';

/** Chegada pela ajuda da folha de conectar ("Se o navegador avisar"): o arquivo já baixou lá, a página abre no passo dele. */
const HAVE_FILE_PARAM = 'tenho-arquivo';

/** O leitor de tela precisa deste instante para conhecer a região dos avisos antes do primeiro texto. */
const REGION_MS = 100;

const SYSTEMS: readonly { readonly id: DesktopSystem; readonly name: string }[] = [
  { id: 'windows', name: 'Windows' },
  { id: 'mac', name: 'Mac' },
  { id: 'linux', name: 'Linux' },
];

/**
 * Página `/conectar`. No Windows mostra um passo de cada vez. A conta vem antes do programa: o computador que sai desta
 * instalação já é de quem entrou aqui. O instalador abre esta página no navegador padrão com a porta local dele; a página lhe
 * entrega um bilhete curto e, em todas as abas, muda sozinha quando a API diz que aquele computador entrou. Com a página em
 * outro navegador, vale uma leitura do QR pelo celular ou, com as folhas de Dispositivos, o código digitado com a passkey ou a
 * senha. Mac e Linux dizem que ainda não há programa. Fica fora da casca e sem guarda de login.
 */
@Component({
  selector: 'app-connect-page',
  imports: [
    AuthLayout,
    RouterLink,
    NgTemplateOutlet,
    ConnectProgress,
    ConnectSteps,
    DownloadHelp,
    GuestPairSheet,
    PairSheet,
    PcOwner,
    TransientNotice,
  ],
  providers: [ConnectVisit, ConnectHandOver],
  templateUrl: './connect.page.html',
  styleUrls: ['./fold.css', './connect.page.css'],
})
export class ConnectPage {
  private readonly offers = inject(InstallerOffers);
  private readonly session = inject(SessionState);
  private readonly visit = inject(ConnectVisit);
  private readonly link = inject(ConnectLink);
  private readonly delivery = inject(ConnectHandOver);
  private readonly accounts = inject(AccountSwitch);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly doc = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Celular ou TV: nada se instala aqui, a página manda abrir no computador. */
  protected readonly notDesktop = desktopSystem(navigator) === null;
  protected readonly phone = isPhone(navigator);
  /** Só o Windows mostra o aviso dele, mesmo com o arquivo do Windows à vista em outro sistema. */
  protected readonly windowsPc = isWindowsPc(navigator);
  protected readonly browser = browserName(navigator);
  protected readonly phase = this.visit.phase;
  protected readonly pc = this.visit.pc;
  protected readonly canGoBack = this.visit.canGoBack;
  /** Com a instalação em curso, recarregar volta ao Windows mesmo num computador que abriu como outro sistema. */
  protected readonly system = signal<DesktopSystem>(
    this.phase() === 'start' ? (desktopSystem(navigator) ?? 'windows') : 'windows',
  );
  /**
   * O computador guardado é de uma conta: enquanto não se sabe quem está aqui, nem ele nem o passo dele aparecem.
   */
  private readonly unidentified = computed(
    () =>
      this.pc() !== null &&
      this.phase() !== 'start' &&
      this.session.user() === null &&
      this.session.status() !== 'anonymous',
  );
  /** A fase que a tela desenha. */
  protected readonly shownPhase = computed(() => (this.unidentified() ? 'start' : this.phase()));
  /** Um dos passos depois do primeiro está na tela. */
  protected readonly underway = computed(
    () =>
      this.shownPhase() === 'connected' ||
      (this.system() === 'windows' && this.shownPhase() !== 'start'),
  );
  protected readonly otherSystems = computed(() => SYSTEMS.filter((s) => s.id !== this.system()));
  private readonly downloaded = signal<InstallerOffer | null>(null);
  /** O arquivo que a pessoa baixou: os passos seguem esse, mesmo que a oferta mude depois. */
  protected readonly offer = computed(() => this.downloaded() ?? this.offers.windows());

  protected readonly hashCommand = computed(
    () => `Get-FileHash $HOME\\Downloads\\${this.offer().file}`,
  );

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
  /** Ainda conferindo se há conta: nem o pedido para entrar nem o download aparecem antes da resposta. */
  protected readonly checking = computed(
    () => this.session.status() === 'unknown' || this.unidentified(),
  );
  /** O aviso do que acabou de acontecer; sai sozinho ou quando o passo muda. */
  protected readonly notice = signal<{ readonly text: string } | null>(null);

  /** A pessoa já mudou de passo: só então a troca se anima, e para que lado. */
  protected readonly moved = signal<'forward' | 'back' | null>(null);

  /** A instalação desta conta que a página acompanha; nenhuma até a pessoa começar. */
  private readonly installation = signal<string | null>(null);
  /** A instalação venceu; pedir de novo começa outra. */
  protected readonly stopped = signal(false);
  protected readonly canWatch = computed(() => this.signedIn() && !this.stopped());
  protected readonly linking = this.delivery.linking;
  protected readonly linkFailed = this.delivery.linkFailed;

  private readonly pairing = pairApprover(this.session);
  protected readonly approver = this.pairing.approver;
  protected readonly approving = signal(false);
  /** O código digitado antes de trocar de conta; vazio na folha aberta pelo botão. */
  protected readonly keptCode = signal('');
  private readonly ownerSheet = viewChild(PairSheet);
  protected readonly withTv = computed(() => hasTvModule(this.session));
  /** Para onde voltar depois de entrar, com o programa que espera. */
  protected readonly returnTo = computed(() => {
    const program = this.delivery.program();
    return program ? `${PAGE_PATH}#pc=${program.port}.${program.state}` : PAGE_PATH;
  });
  private account: string | null | undefined;

  constructor() {
    // Só descobre se há sessão (renovando o cookie); nunca leva a outra tela, porque a página é pública.
    void inject(AuthService).init();
    this.offers.load();
    // Só sobre uma visita parada ou já concluída: uma instalação no meio do caminho continua no passo dela.
    const idle = this.phase() === 'start' || this.phase() === 'connected';
    if (!this.notDesktop && idle && this.route.snapshot.queryParamMap.has(HAVE_FILE_PARAM)) {
      // Como o botão "já tenho o arquivo": a instalação que já deu um computador não serve para este.
      if (this.phase() === 'connected') this.visit.restart();
      this.startOver();
      this.visit.begin('open');
    }
    this.dropHaveFile();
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

    effect(() => {
      const sheet = this.ownerSheet();
      const code = this.keptCode();
      if (sheet && code) untracked(() => sheet.prefill(code));
    });

    this.delivery.takeProgram();
    effect(() => {
      const user = this.session.user()?.id;
      if (!user || this.session.status() !== 'authenticated' || !this.approver()) return;
      const program = this.delivery.program();
      const stopped = this.stopped();
      const underway = this.phase() !== 'start' && this.phase() !== 'connected';
      untracked(() => {
        if (program) void this.delivery.handOver(user, program);
        else if (underway && !stopped) void this.follow(user);
      });
    });
    // Só o fim importa à vigia: mudar de passo não pode cancelar a consulta pendente e abrir outra.
    const finished = computed(() => this.phase() === 'connected');
    effect((onCleanup) => {
      const id = this.installation();
      if (!id || this.stopped() || finished()) return;
      onCleanup(
        this.link.watch(id, {
          connected: (pc) => this.move(() => this.visit.connected(pc)),
          ended: () => this.stopped.set(true),
        }),
      );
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
    this.startOver();
    this.move(() => this.visit.begin('download'));
    this.say($localize`:@@devices.connect-page.download-started:Download iniciado.`);
  }

  protected haveFile(): void {
    this.startOver();
    this.move(() => this.visit.begin('open'));
  }

  /** Uma instalação por vez: a que já deu um computador não serve para o próximo. */
  private startOver(): void {
    this.link.startOver();
    this.installation.set(null);
    this.stopped.set(false);
  }

  protected next(): void {
    this.move(() => this.visit.next());
  }

  protected back(): void {
    this.move(() => this.visit.back(), 'back');
  }

  protected restart(): void {
    this.downloaded.set(null);
    this.startOver();
    this.move(() => this.visit.restart(), 'back');
  }

  protected openApproval(): void {
    this.keptCode.set('');
    this.approving.set(true);
  }

  /** Sai desta conta e volta a este passo; com `code`, volta também à folha do código. */
  protected switchAccount(code?: string): void {
    if (this.accounts.leaving()) return;
    this.visit.release();
    void this.accounts.leave({
      path: PAGE_PATH,
      returnTo: this.returnTo(),
      ...(code === undefined ? {} : { sheet: 'pair', code }),
    });
  }

  protected onPaired(outcome: PairOutcome): void {
    this.approving.set(false);
    if (outcome.kind === 'approved') this.onApproved(outcome.pc);
    else this.say($localize`:@@devices.connect-page.denied:Código recusado. Nada foi conectado.`);
  }

  protected onApproved(pc: ApprovedPc | undefined): void {
    this.approving.set(false);
    this.move(() => (pc ? this.visit.connected(pc) : this.visit.next()));
  }

  /** Começa outra instalação depois que a anterior venceu. */
  protected lookAgain(): void {
    this.startOver();
    this.focusTitle();
  }

  protected tryLinkAgain(): void {
    const user = this.session.user()?.id;
    const program = this.delivery.program();
    if (user && program) void this.delivery.handOver(user, program);
  }

  /** A chegada pela folha vale uma vez: sem limpar o endereço, voltar ao começo e recarregar pularia de novo para o arquivo. */
  private dropHaveFile(): void {
    if (!this.route.snapshot.queryParamMap.has(HAVE_FILE_PARAM)) return;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { [HAVE_FILE_PARAM]: null },
      queryParamsHandling: 'merge',
      preserveFragment: true,
      replaceUrl: true,
    });
  }

  private async follow(user: string): Promise<void> {
    if (this.installation()) return;
    try {
      const id = this.link.current(user) ?? (await this.link.begin(user));
      if (this.session.user()?.id === user) this.installation.set(id);
    } catch {
      // Sem a instalação a página não acompanha; o computador ainda entra pelo QR ou pelo código.
      if (this.session.user()?.id === user) this.stopped.set(true);
    }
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
    this.installation.set(null);
    this.stopped.set(false);
    this.delivery.reset();
    this.approving.set(false);
    this.notice.set(null);
    const restarted = this.visit.belongsTo(user);
    const kept = user ? this.accounts.resume(PAGE_PATH) : null;
    if (!restarted) {
      if (kept && this.phase() === 'approve') {
        this.keptCode.set(kept.code);
        this.approving.set(true);
      }
      return;
    }
    this.system.set(desktopSystem(navigator) ?? 'windows');
    this.downloaded.set(null);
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
