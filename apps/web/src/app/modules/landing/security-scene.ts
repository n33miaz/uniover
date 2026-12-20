import { Component, computed, inject, signal } from '@angular/core';
import { InView } from './in-view';
import { LandingPhone } from './landing-phone';

type Beat = 'pair' | 'tv' | 'send' | 'update' | 'revoke';

const CODE = 'https://github.com/n33miaz/uniover/blob/develop/apps/';
const PC_RTC = 'api/src/Modules/Devices/UniOver.Modules.Devices/Features/PcControl/';
/** Passos de cada momento da cena: 0 começa, 3 é o fim (o que fica parado para quem pediu menos movimento). */
const STEPS = 4;

/** Um momento da cena: a frase do dia a dia (em destaque) e a técnica (discreta), com o arquivo que a prova. */
interface Moment {
  readonly id: Beat;
  readonly tab: string;
  readonly says: string;
  readonly how: string;
  readonly url: string;
}

const MOMENTS: readonly Moment[] = [
  {
    id: 'pair',
    tab: $localize`:@@landing.security.tab-pair:QR do PC`,
    says: $localize`:@@landing.security.says-pair:PC novo só entra quando você lê o QR da tela dele com o seu celular.`,
    how: $localize`:@@landing.security.how-pair:O agente do PC mostra um QR com um código público de pareamento; só a conta já conectada no celular aprova o PC.`,
    url: `${CODE}agent/src/uniover_agent/adapters/pairing_page.py`,
  },
  {
    id: 'tv',
    tab: $localize`:@@landing.security.tab-tv:Aviso da TV`,
    says: $localize`:@@landing.security.says-tv:A TV só pede permissão enquanto o seu celular está esperando a resposta.`,
    how: $localize`:@@landing.security.how-tv:O pedido de depuração da Android TV só sai enquanto o celular segura a concessão da tela de espera; sem ela o agente recusa a ação.`,
    url: `${CODE}agent/src/uniover_agent/core/tv/prompt_lease.py`,
  },
  {
    id: 'send',
    tab: $localize`:@@landing.security.tab-send:Comandos`,
    says: $localize`:@@landing.security.says-send:Só você e quem você convidar controlam o PC. Um estranho bate na porta e volta.`,
    how: $localize`:@@landing.security.how-send:O canal direto exige a permissão module:pc ou tv:control, e ver a tela do PC pede uma permissão própria, que nunca vem junto com o controle.`,
    url: `${CODE}${PC_RTC}PcRtcScopes.cs`,
  },
  {
    id: 'update',
    tab: $localize`:@@landing.security.tab-update:Atualização`,
    says: $localize`:@@landing.security.says-update:Atualização só entra se cada arquivo for igual ao código publicado.`,
    how: $localize`:@@landing.security.how-update:Antes de instalar, o agente compara o hash de cada arquivo do pacote com a árvore do commit no GitHub; diferença ou árvore indisponível recusa o pacote.`,
    url: `${CODE}agent/src/uniover_agent/adapters/self_update.py`,
  },
  {
    id: 'revoke',
    tab: $localize`:@@landing.security.tab-revoke:Remover`,
    says: $localize`:@@landing.security.says-revoke:Trocou de PC? Remova nos Ajustes e o acesso dele acaba ali.`,
    how: $localize`:@@landing.security.how-revoke:Os Ajustes revogam o acesso de um PC e encerram sessões da conta; remover uma TV apaga os atalhos e os agendamentos dela.`,
    url: `${CODE}web/src/app/modules/devices/devices.page.ts`,
  },
];

/** O que vale para todos os momentos, só na lista técnica. */
const ALWAYS = [
  {
    how: $localize`:@@landing.security.how-tls:O agente fala com o servidor por WebSocket sobre TLS (wss://); sem TLS, só em desenvolvimento e com aviso.`,
    url: `${CODE}agent/src/uniover_agent/adapters/transport_ws.py`,
  },
  {
    how: $localize`:@@landing.security.how-invite:O convite vale uma vez, tem prazo e pode ser cancelado; o servidor guarda só o SHA-256 do link, e o convidado cria a própria senha.`,
    url: `${CODE}api/src/Modules/Identity/UniOver.Modules.Identity/Domain/GuestInvite.cs`,
  },
  {
    how: $localize`:@@landing.security.how-retention:A trilha de segurança (entradas, convites, permissões e pareamentos) fica guardada por 180 dias; os comandos enviados à TV, por 30 dias.`,
    url: `${CODE}api/src/UniOver.BuildingBlocks.Persistence/Audit/AppendOnlyTables.cs`,
  },
];

/** Um QR de mentira (21 por 21): os três quadrados de canto e um miolo sorteado sempre igual. */
function fakeQr(): string {
  const finder = (x: number, y: number) =>
    `M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`;
  let d = finder(0, 0) + finder(14, 0) + finder(0, 14);
  let seed = 7;
  for (let y = 0; y < 21; y++) {
    for (let x = 0; x < 21; x++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const corner = (x < 8 || x > 12) && (y < 8 || (y > 12 && x < 8));
      if (!corner && (seed >> 16) % 2 === 0) d += `M${x} ${y}h1v1h-1z`;
    }
  }
  return d;
}

/**
 * Cinco momentos de segurança contados com o celular e um aparelho desenhados. Em cima, a frase do dia a dia; embaixo, mais
 * discreta, a explicação técnica com o arquivo que a prova. Os dados são de mentira; as regras descritas são as do código.
 */
@Component({
  selector: 'app-landing-security-scene',
  imports: [LandingPhone],
  templateUrl: './security-scene.html',
  styleUrls: ['./scene.css', './security-scene.css'],
  providers: [InView],
})
export class SecurityScene {
  protected readonly view = inject(InView);
  protected readonly moments = MOMENTS;
  protected readonly always = ALWAYS;
  protected readonly shield = 'M12 3l7 3v5c0 4.6-3 8.2-7 10-4-1.8-7-5.4-7-10V6z';
  protected readonly lock = 'M9.5 11.5V10a2.5 2.5 0 0 1 5 0v1.5M8.5 11.5h7v5h-7z';
  /** Os arquivos de mentira do pacote: cada passo confere mais um. */
  protected readonly qr = fakeQr();
  protected readonly files = ['main.py', 'pc.py', 'tv.py'];
  protected readonly at = signal(0);
  /** Começa no fim do primeiro momento: quem pediu menos movimento vê o cadeado já fechado. */
  protected readonly step = signal(STEPS - 1);
  protected readonly moment = computed(() => MOMENTS[this.at()]);

  constructor() {
    this.view.demo(
      ...MOMENTS.flatMap((_, index) =>
        Array.from({ length: STEPS }, (_, step) => () => {
          this.at.set(index);
          this.step.set(step);
        }),
      ),
    );
  }

  protected show(index: number): void {
    this.at.set(index);
    this.step.set(STEPS - 1);
  }
}
