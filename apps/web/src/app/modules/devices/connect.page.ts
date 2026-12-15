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
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthLayout } from '../../core/auth/auth-layout';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { ConnectNews } from './connect-news';
import { DevicesApi, type DeviceAgent } from './devices-api';
import { DownloadHelp } from './download-help';
import { type InstallerOffer, InstallerOffers } from './installer-offer';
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
 * Página pública `/conectar`: "Instale no Seu PC" com a mesma estrutura para Windows, Mac e Linux. O Windows tem uma ação
 * principal (baixar o arquivo que o release oferece: o instalador guiado ou, até ele sair, o conector), o nome do arquivo,
 * três passos que combinam com esse arquivo e, recolhidos, o que será instalado e como conferir o arquivo. Ao baixar,
 * mostra como guardar o arquivo no navegador em uso e passar pelo aviso do Windows, com capturas reais. Mac e Linux
 * dizem que ainda não há programa, sem oferecer download. Com a conta aberta, a página pergunta pelos computadores da
 * conta e oferece pelo nome o novo que se conectar: a API não diz de quem ele é, então só vira o estado "conectado" quando
 * a pessoa confirma. Fica fora da casca e sem guarda de login.
 */
@Component({
  selector: 'app-connect-page',
  imports: [AuthLayout, RouterLink, NgTemplateOutlet, ConnectNews, DownloadHelp, TransientNotice],
  templateUrl: './connect.page.html',
  styleUrl: './connect.page.css',
})
export class ConnectPage {
  private readonly offers = inject(InstallerOffers);
  private readonly session = inject(SessionState);
  private readonly openedAt = Date.now();
  private readonly doc = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Celular ou TV: nada se instala aqui, a página manda abrir no computador. */
  protected readonly notDesktop = desktopSystem(navigator) === null;
  protected readonly phone = isPhone(navigator);
  protected readonly browser = browserName(navigator);
  protected readonly system = signal<DesktopSystem>(desktopSystem(navigator) ?? 'windows');
  protected readonly otherSystems = computed(() => SYSTEMS.filter((s) => s.id !== this.system()));
  protected readonly offer = this.offers.windows;
  /** O arquivo que a pessoa baixou: a ajuda segue esse, mesmo que a oferta mude depois. */
  protected readonly downloaded = signal<InstallerOffer | null>(null);
  protected readonly connectedPc = signal<DeviceAgent | null>(null);
  /** Os computadores que se conectaram depois da abertura, para a pessoa dizer se algum é o dela. */
  protected readonly newPcs = signal<readonly DeviceAgent[]>([]);
  /** A vigia chegou ao limite de tempo; a pessoa pode religá-la. */
  protected readonly stopped = signal(false);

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
  protected readonly welcome = computed(() => {
    if (!this.drawn() || this.notDesktop || this.connectedPc() || !this.signedIn()) return null;
    const name = this.session.user()?.displayName;
    return name
      ? $localize`:@@devices.connect-page.signed-in-as:Você entrou como ${name}:name:.`
      : $localize`:@@devices.connect-page.signed-in:Você entrou na sua conta.`;
  });
  /** O aviso do que acabou de acontecer; sai da vista sozinho. */
  protected readonly notice = signal<{ readonly text: string } | null>(null);

  constructor() {
    // Só descobre se há sessão (renovando o cookie); nunca leva a outra tela, porque a página é pública.
    void inject(AuthService).init();
    this.offers.load();
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const timer = setTimeout(() => this.drawn.set(true), REGION_MS);
      destroyRef.onDestroy(() => clearTimeout(timer));
    });

    const devices = inject(DevicesApi);
    const config = inject(PC_WATCH_CONFIG);
    effect((onCleanup) => {
      if (this.notDesktop || !this.signedIn() || this.connectedPc() || this.stopped()) return;
      const stop = watchNewPc({
        ...config,
        list: () => devices.list(),
        doc: this.doc,
        openedAt: this.openedAt,
        others: (agents) => this.newPcs.set(agents.filter((a) => a.connected)),
        expired: () => this.stopped.set(true),
      });
      onCleanup(stop);
    });
  }

  /** O clique em baixar: o navegador guarda o arquivo e a página mostra o que fazer se aparecer um aviso. */
  protected startDownload(): void {
    this.downloaded.set(this.offer());
    this.say($localize`:@@devices.connect-page.download-started:Download iniciado.`);
  }

  protected choose(system: DesktopSystem): void {
    this.system.set(system);
    this.focusTitle();
  }

  protected confirm(pc: DeviceAgent): void {
    this.connectedPc.set(pc);
    this.focusTitle();
  }

  protected lookAgain(): void {
    this.stopped.set(false);
    this.focusTitle();
  }

  /** O botão tocado sai da tela; o foco que se perderia vai ao título. Foco em outro lugar fica onde está. */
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
  /** Copia o endereço desta página; recusado pelo navegador, o endereço continua à vista para digitar. */
  protected async copyAddress(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.fullAddress);
      this.say($localize`:@@devices.connect-page.copied:Endereço copiado.`);
    } catch {
      this.notice.set(null);
    }
  }

  private say(text: string): void {
    this.notice.set({ text });
  }
}
