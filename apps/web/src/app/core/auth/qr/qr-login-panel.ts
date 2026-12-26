import { DOCUMENT } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  InjectionToken,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
} from '@angular/core';
import { ApiProblem, networkProblem } from '../api-problem';
import { isIos, isStandalone, readInstallEnv } from '../../pwa/install-env';
import { LoadingSkeleton } from '../../../shared/ui/skeleton/loading-skeleton';
import { AuthApi, QrLoginStarted } from '../auth-api';
import { AuthGlyph } from '../auth-glyph';
import { AuthService } from '../auth.service';
import { QrCode } from './qr-code';

/**
 * Em que ponto está a entrada pelo QR: `idle` é fora de jogo (celular, sessão aberta ou início automático desligado).
 * `confirm`: o celular aprovou e a tela mostra QUAL conta, esperando o clique de quem está no computador.
 * Com o bloco aberto o QR é trocado sozinho antes de vencer, sem passar por um estado próprio; `error` só aparece
 * quando a API falha várias vezes seguidas (e mesmo assim as tentativas continuam, mais espaçadas).
 */
export type QrPanelPhase = 'idle' | 'starting' | 'waiting' | 'confirm' | 'approved' | 'error';

/** A conta que aprovou no celular, como a API a descreve. */
export interface QrApprover {
  readonly displayName: string;
  readonly email: string;
}

export interface QrPanelConfig {
  /** O primeiro QR é pedido assim que o bloco pode aparecer; desligado, o bloco fica fora de jogo. */
  readonly autoStart: boolean;
  /** Intervalo entre duas consultas (24 por minuto cabem folgados no limite da API). */
  readonly pollMs: number;
  /** Espera depois de a API pedir calma (429) antes de consultar ou pedir um QR de novo. */
  readonly backoffMs: number;
  /** O QR é trocado um pouco ANTES de vencer, para ninguém escanear um código nos últimos segundos. */
  readonly renewLeadMs: number;
  /** Validade usada se a resposta não trouxer uma validade que se possa ler (o servidor usa 120 s por padrão). */
  readonly fallbackLifetimeMs: number;
  /** Primeira espera para pedir outro QR depois de uma falha; dobra a cada falha seguida, até `retryMaxMs`. */
  readonly retryBaseMs: number;
  readonly retryMaxMs: number;
  /** Falhas seguidas toleradas em silêncio (o QR anterior ou o "gerando" continuam na tela) antes do aviso de erro. */
  readonly quietFailures: number;
  /** De quanto em quanto tempo a barra do tempo restante anda. */
  readonly tickMs: number;
  /** Prazo para confirmar a conta aprovada se a resposta não disser quanto falta (o servidor dá 60 s). */
  readonly confirmWindowMs: number;
}

export const QR_PANEL_CONFIG = new InjectionToken<QrPanelConfig>('QR_PANEL_CONFIG', {
  providedIn: 'root',
  factory: () => ({
    autoStart: true,
    pollMs: 2_500,
    backoffMs: 10_000,
    renewLeadMs: 5_000,
    fallbackLifetimeMs: 60_000,
    retryBaseMs: 2_000,
    retryMaxMs: 30_000,
    quietFailures: 3,
    tickMs: 1_000,
    confirmWindowMs: 60_000,
  }),
});

/** Um QR na tela: o link que ele leva, o segredo de consulta e os instantes (relógio deste navegador) que o regem. */
interface ShownQr {
  readonly code: string;
  readonly link: string;
  readonly secret: string;
  readonly shownAt: number;
  readonly renewAt: number;
  readonly expiresAt: number;
}

/**
 * Entrada pelo celular, como o WhatsApp Web: o computador mostra um QR, o celular onde a pessoa já entrou o escaneia e
 * aprova; este navegador mostra QUAL conta aprovou e só entra depois de um clique aqui (assim ninguém por perto põe o
 * computador na conta dele sem que quem está diante da tela concorde). O bloco só aparece em computador (ponteiro preciso com `hover`):
 * num celular não há como escanear a própria tela, e cada QR custa uma linha no servidor. Some também para quem já tem
 * sessão.
 *
 * O primeiro QR é pedido sozinho, assim que o bloco pode aparecer (computador, sessão já verificada e sem entrada). Com a
 * aba escondida nada é pedido até ela ser vista. O QR se renova sozinho alguns segundos antes de vencer (pela validade que
 * a API devolve), sem fim, e a barra embaixo dele mostra quanto falta para a troca. Com a aba escondida tudo pausa; ao
 * voltar, se o QR já estiver perto de vencer, outro é pedido na hora. O segredo de consulta fica só na memória deste
 * componente (nunca no QR, na URL nem no armazenamento do navegador); quem o tem e consulta recebe a sessão UMA vez.
 *
 * No app da tela de início de um iPhone o mesmo pedido aparece como um código para copiar, que o app antigo do mesmo aparelho
 * confirma (ADR 0055). Ali ele só começa com um toque, e a volta ao app consulta antes de trocar o código: a aprovação
 * acontece com esta janela escondida.
 */
@Component({
  selector: 'app-qr-login',
  imports: [QrCode, AuthGlyph, LoadingSkeleton],
  templateUrl: './qr-login-panel.html',
  styleUrl: './qr-login-panel.css',
})
export class QrLoginPanel {
  private readonly api = inject(AuthApi);
  private readonly auth = inject(AuthService);
  private readonly doc = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly config = inject(QR_PANEL_CONFIG);

  /** A sessão foi aberta (para a tela decidir o destino: a de entrada segue para o `next`). */
  readonly signedIn = output<void>();

  protected readonly phase = signal<QrPanelPhase>('idle');
  private readonly qr = signal<ShownQr | null>(null);
  /** O relógio da barra: anda a cada `tickMs` enquanto há QR na tela e a aba está à vista. */
  private readonly now = signal(Date.now());
  /** O celular recusou o QR anterior: o aviso fica sobre o QR novo até a próxima troca. */
  protected readonly refused = signal(false);
  /** Quem aprovou no celular (só na fase `confirm`). */
  protected readonly approver = signal<QrApprover | null>(null);
  /** "Confirmar Entrada" falhou (rede, 429, 5xx): o aviso fica até o próximo clique. */
  protected readonly confirmFailed = signal(false);

  /** O app da tela de início de um iPhone ou iPad: código para copiar no lugar do QR. */
  protected readonly byCode: boolean;
  protected readonly offered = signal(false);
  protected readonly copied = signal(false);
  protected readonly code = computed(() => this.qr()?.code ?? '');
  protected readonly spacedCode = computed(() => this.code().replace(/(.{4})(?=.)/g, '$1 '));

  protected readonly link = computed(() => this.qr()?.link ?? '');
  /** Quanto falta para a troca do QR, de 100 (acabou de chegar) a 0 (vai ser trocado). */
  protected readonly remaining = computed(() => {
    const qr = this.qr();
    if (!qr) return 0;
    const span = qr.renewAt - qr.shownAt;
    if (span <= 0) return 0;
    return Math.round(Math.min(1, Math.max(0, (qr.renewAt - this.now()) / span)) * 100);
  });
  protected readonly remainingText = computed(() => {
    const qr = this.qr();
    const seconds = qr ? Math.max(0, Math.ceil((qr.renewAt - this.now()) / 1_000)) : 0;
    return $localize`:@@auth.qr.timer-text:Novo QR em ${seconds}:seconds: s`;
  });

  /** Lido pela página: com o bloco à vista, o cartão largo o põe ao lado do formulário (ver `AuthLayout.aside`). */
  readonly visible = computed(() => this.phase() !== 'idle');
  /** O bloco está aberto e trabalhando (pedindo QR, mostrando, ou tentando de novo depois de falhas). */
  private readonly active = computed(
    () => this.phase() === 'starting' || this.phase() === 'waiting' || this.phase() === 'error',
  );
  /**
   * Cada pedido de QR tem um número; a resposta que chega depois de outro pedido ou da destruição se
   * reconhece por ele e é ignorada.
   */
  private generation = 0;
  private destroyed = false;
  /** Aba escondida: nada novo é agendado (o que já estava a caminho termina, para não perder uma aprovação). */
  private paused = false;
  /** Número do pedido de QR em trânsito (a volta à aba espera por ele em vez de pedir outro). */
  private requesting: number | null = null;
  /** Falhas seguidas ao pedir QR (zera no primeiro que chega). */
  private failures = 0;
  /** O próximo passo (consultar, trocar o QR ou tentar de novo): um só temporizador por vez. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  /** Até quando a conta aprovada pode ficar na tela (relógio deste navegador), e quem vigia esse prazo. */
  private confirmUntil = 0;
  private confirmWatch: ReturnType<typeof setInterval> | null = null;

  constructor() {
    const onVisibility = () => {
      if (this.doc.visibilityState === 'hidden') this.pause();
      else this.resume();
    };
    this.doc.addEventListener('visibilitychange', onVisibility);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.generation++;
      this.clearTimers();
      this.doc.removeEventListener('visibilitychange', onVisibility);
    });
    const win = this.doc.defaultView;
    const env = readInstallEnv(win);
    this.byCode = isIos(env) && isStandalone(env);
    // Só em computador; sem `matchMedia` (ambiente sem tela) o bloco nem tenta.
    if (!this.byCode && !win?.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
    // `pending` (a conferência da sessão não respondeu) não prova que a pessoa saiu: o QR aparece e some se a sessão se abrir.
    let checked = false;
    void this.auth.init().then(() => {
      checked = true;
      if (this.destroyed || this.auth.status() === 'authenticated') return;
      this.start();
    });
    effect(() => {
      const status = this.auth.status();
      untracked(() => {
        if (status === 'authenticated') this.close();
        // A sessão que se abriu por outro caminho acabou (a renovação recusou) e a tela segue no login: o QR volta.
        else if (status === 'anonymous' && checked && this.phase() === 'idle') this.start();
      });
    });
  }

  /** A sessão se abriu por outro caminho (renovação tardia, outra aba): o QR não serve mais e nada novo é pedido. */
  private close(): void {
    this.offered.set(false);
    if (this.phase() === 'idle' || this.phase() === 'approved') return;
    this.generation++;
    this.clearTimers();
    this.qr.set(null);
    this.approver.set(null);
    this.phase.set('idle');
  }

  /** "Confirmar Entrada": só aqui a sessão é aberta, com a conta que a tela mostrou. */
  protected async confirm(): Promise<void> {
    const qr = this.qr();
    if (this.phase() !== 'confirm' || !qr) return;
    const mine = ++this.generation;
    this.stopConfirmWatch();
    this.confirmFailed.set(false);
    this.phase.set('approved');
    try {
      // Uma saída que o servidor não confirmou vem antes: com a sessão antiga ainda viva, ele recusaria esta entrada.
      if (!(await this.auth.finishSignOut())) throw networkProblem();
      if (mine !== this.generation) return;
      const result = await this.api.qrConfirm(qr.secret);
      if (mine !== this.generation) return;
      if (result.status !== 'approved' || !result.accessToken) {
        // Venceu ou foi revogada enquanto a pessoa lia: um QR novo, sem beco sem saída.
        return void this.renew(result.status === 'denied');
      }
      await this.auth.signInWithTokens({
        accessToken: result.accessToken,
        expiresIn: Number(result.expiresIn ?? 0),
      });
      if (!this.destroyed) this.signedIn.emit();
    } catch (error) {
      if (mine !== this.generation) return;
      if (error instanceof ApiProblem && error.status === 409) {
        // Este navegador já tem uma sessão (outra entrada chegou antes): ela vale, o QR some.
        this.qr.set(null);
        this.approver.set(null);
        this.phase.set('idle');
        return void this.rereadSession(mine);
      }
      this.confirmFailed.set(true);
      this.phase.set('confirm');
      this.watchConfirm();
    }
  }

  /**
   * Relê a sessão que o 409 anunciou. Se ela não se abrir aqui (acabou nesse meio-tempo, ou não houve resposta), o QR
   * volta a partir do resultado: quem já estava `anonymous` segue assim, sem mudança de estado que o trouxesse.
   */
  private async rereadSession(mine: number): Promise<void> {
    const outcome = await this.auth.renew();
    // Destruída a tela, ou um QR já pedido pela mudança de estado: nada a fazer.
    if (mine !== this.generation) return;
    if (outcome !== 'renewed' && this.auth.status() !== 'authenticated') this.start();
  }

  /** "Não Sou Eu": nada é aberto e outro QR vem na hora (a aprovação esquecida vence sozinha no servidor). */
  protected decline(): void {
    if (this.phase() !== 'confirm') return;
    this.dropApproval();
  }

  /** Vigia o prazo pelo relógio, e não por um temporizador único, que atrasaria com o computador suspenso. */
  private watchConfirm(): void {
    this.stopConfirmWatch();
    if (this.destroyed) return;
    this.confirmWatch = setInterval(() => this.expireConfirm(), this.config.tickMs);
    this.expireConfirm();
  }

  /** Ninguém confirmou a tempo: o nome e o e-mail saem da tela junto com a aprovação, que o servidor já não aceita. */
  private expireConfirm(): void {
    if (this.phase() !== 'confirm' || Date.now() < this.confirmUntil) return;
    this.dropApproval();
  }

  /** A conta aprovada sai da tela e outro QR toma o lugar. */
  private dropApproval(): void {
    this.stopConfirmWatch();
    // Os botões somem com a troca de tela: quem usa o teclado fica no bloco, no palco, em vez de cair no corpo da página.
    const root = this.host.nativeElement;
    if (root.contains(this.doc.activeElement)) root.querySelector<HTMLElement>('.stage')?.focus();
    this.qr.set(null);
    void this.renew();
  }

  /**
   * Primeiro QR, sem toque e sem mexer no foco (o campo de e-mail segue com ele). Aba escondida: o bloco já aparece
   * (com o "gerando"), mas nada é pedido; `resume` pede o QR quando ela for vista.
   */
  private start(): void {
    if (!this.config.autoStart) return;
    if (this.byCode) this.offered.set(true);
    else this.open();
  }

  /** Começa a pedir o QR ou, depois do toque no app da tela de início, o código. */
  protected open(): void {
    this.offered.set(false);
    this.failures = 0;
    this.paused = this.doc.visibilityState === 'hidden';
    this.phase.set('starting');
    if (!this.paused) void this.renew();
  }

  protected async copyCode(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.code());
      this.copied.set(true);
    } catch {
      // Sem a área de transferência o código continua na tela, para selecionar.
      this.copied.set(false);
    }
  }

  /** "Tentar de novo" (depois de várias falhas seguidas): pede outro QR na hora, sem esperar o recuo. */
  protected retry(): void {
    void this.renew();
  }

  /** Pede um QR novo; o que estava na tela continua nela até o novo chegar (ou até vencer de verdade). */
  private async renew(refused = false): Promise<void> {
    const mine = ++this.generation;
    this.clearTimer();
    this.approver.set(null);
    if (!this.validQr()) {
      this.qr.set(null);
      this.stopTicker();
      if (this.phase() !== 'error') this.phase.set('starting');
    }
    // Aba escondida (uma consulta já em trânsito voltou vencida ou recusada): sem QR na memória, `resume` pede outro.
    if (this.paused) {
      this.qr.set(null);
      this.stopTicker();
      this.refused.set(refused);
      if (this.phase() !== 'error') this.phase.set('starting');
      return;
    }
    let started: QrLoginStarted;
    this.requesting = mine;
    try {
      started = await this.api.qrStart();
    } catch (error) {
      if (mine !== this.generation) return;
      this.requesting = null;
      this.failed(error);
      return;
    }
    if (mine !== this.generation) return;
    this.requesting = null;

    this.failures = 0;
    this.refused.set(refused);
    const origin = this.doc.defaultView?.location.origin ?? '';
    const now = Date.now();
    const expiresAt = now + this.lifetimeMs(started);
    // A margem nunca come mais que um quarto da validade: um QR curto ainda fica um tempo útil na tela.
    const lead = Math.min(this.config.renewLeadMs, (expiresAt - now) / 4);
    this.copied.set(false);
    this.qr.set({
      code: started.code,
      link: `${origin}/entrar/qr?codigo=${encodeURIComponent(started.code)}`,
      secret: started.pollSecret,
      shownAt: now,
      renewAt: expiresAt - lead,
      expiresAt,
    });
    this.now.set(now);
    this.phase.set('waiting');
    this.startTicker();
    this.schedule(this.config.pollMs);
  }

  /**
   * O pedido de QR falhou. As primeiras falhas passam em silêncio (o QR anterior, se ainda vale, ou o "gerando" ficam
   * na tela); depois aparece o aviso com "Tentar de novo". Em qualquer caso outra tentativa é agendada, com recuo.
   */
  private failed(error: unknown): void {
    this.failures++;
    if (!this.validQr()) {
      this.qr.set(null);
      this.stopTicker();
      this.phase.set(this.failures > this.config.quietFailures ? 'error' : 'starting');
    }
    const backoff = Math.min(
      this.config.retryBaseMs * 2 ** (this.failures - 1),
      this.config.retryMaxMs,
    );
    const calm = error instanceof ApiProblem && error.status === 429 ? this.config.backoffMs : 0;
    this.later(() => void this.renew(), Math.max(backoff, calm));
  }

  /** Validade do QR em ms: a duração que a API manda; senão o horário de vencimento; senão o valor de reserva. */
  private lifetimeMs(started: QrLoginStarted): number {
    const seconds = Number(started.expiresIn);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1_000;
    const until = Date.parse(started.expiresAt) - Date.now();
    if (Number.isFinite(until) && until > 0) return until;
    return this.config.fallbackLifetimeMs;
  }

  /** O QR na tela ainda pode ser escaneado (não venceu de verdade, mesmo que já passe da hora da troca). */
  private validQr(): boolean {
    const qr = this.qr();
    return !!qr && Date.now() < qr.expiresAt;
  }

  /** Próxima consulta em `ms`, ou a troca do QR, o que vier antes. */
  private schedule(ms: number): void {
    const qr = this.qr();
    if (!qr) return;
    const at = Math.min(Date.now() + ms, qr.renewAt);
    this.later(() => this.step(), at - Date.now());
  }

  private step(): void {
    const qr = this.qr();
    if (!qr || Date.now() >= qr.renewAt) {
      void this.renew();
      return;
    }
    void this.poll(qr);
  }

  private async poll(qr: ShownQr): Promise<void> {
    const mine = this.generation;
    try {
      const result = await this.api.qrPoll(qr.secret);
      if (mine !== this.generation) return;
      if (result.status === 'approved' && result.account) {
        // Nada se abre ainda: a conta vai para a tela e a pessoa no computador confirma (ou recusa).
        this.generation++;
        this.clearTimers();
        this.approver.set(result.account);
        this.confirmFailed.set(false);
        this.phase.set('confirm');
        const seconds = Number(result.expiresIn);
        this.confirmUntil =
          Date.now() + (seconds > 0 ? seconds * 1_000 : this.config.confirmWindowMs);
        this.watchConfirm();
        return;
      }
      // Recusado no celular: o aviso aparece sobre um QR novo, sem beco sem saída.
      if (result.status === 'denied') return void this.renew(true);
      if (result.status === 'expired') return void this.renew(this.refused());
      this.schedule(this.config.pollMs);
    } catch (error) {
      if (mine !== this.generation) return;
      // Sem rede ou servidor oscilando: segue consultando, em silêncio, até a hora da troca. A API pedindo calma: espera mais.
      const calm = error instanceof ApiProblem && error.status === 429;
      this.schedule(calm ? this.config.backoffMs : this.config.pollMs);
    }
  }

  /**
   * Aba escondida: ninguém está olhando o QR. Para os temporizadores, mas guarda o QR para quando ela voltar. O prazo da
   * conta aprovada segue correndo.
   */
  private pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.clearTimer();
    this.stopTicker();
  }

  /** Aba de volta: QR perto de vencer (ou nenhum) pede outro na hora; senão a barra e as consultas seguem de onde estavam. */
  private resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.expireConfirm();
    // O primeiro QR (ou a troca) ainda está a caminho: a resposta dele segue o fluxo, sem um segundo pedido.
    if (!this.active() || this.requesting === this.generation) return;
    const qr = this.qr();
    if (!qr || (!this.byCode && Date.now() >= qr.renewAt)) {
      this.failures = 0;
      void this.renew(this.refused());
      return;
    }
    this.now.set(Date.now());
    this.startTicker();
    if (this.byCode) void this.poll(qr);
    else this.schedule(0);
  }

  private later(run: () => void, ms: number): void {
    this.clearTimer();
    if (this.paused || this.destroyed) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        run();
      },
      Math.max(0, ms),
    );
  }

  private startTicker(): void {
    this.stopTicker();
    if (this.paused || this.destroyed) return;
    this.ticker = setInterval(() => this.now.set(Date.now()), this.config.tickMs);
  }

  private stopTicker(): void {
    if (this.ticker !== null) clearInterval(this.ticker);
    this.ticker = null;
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private stopConfirmWatch(): void {
    if (this.confirmWatch !== null) clearInterval(this.confirmWatch);
    this.confirmWatch = null;
  }

  private clearTimers(): void {
    this.clearTimer();
    this.stopTicker();
    this.stopConfirmWatch();
  }
}
