import { Component, computed, input } from '@angular/core';
import type { InstallerKind } from './installer-offer';
import type { BrowserName } from './windows-pc';

/** Um passo da ajuda: o texto com os botões exatos e, quando há, a captura real da tela em que ele acontece. */
export interface HelpStep {
  readonly text: string;
  readonly image: string | null;
}

/** Capturas reais (navegador e Windows), feitas pelo workflow `capture-download-help` e servidas em `/conectar/ajuda/`. */
const SHOTS: ReadonlySet<string> = new Set<string>([]);
const shot = (name: string) => (SHOTS.has(name) ? `/conectar/ajuda/${name}.webp` : null);

const BROWSERS: Readonly<Record<Exclude<BrowserName, 'other'>, string>> = {
  edge: 'Edge',
  chrome: 'Chrome',
  firefox: 'Firefox',
};

/** Os passos de cada navegador para guardar um arquivo pouco baixado, com os nomes dos botões em português. */
function browserSteps(browser: BrowserName, kind: InstallerKind): readonly HelpStep[] {
  const texts: Readonly<Record<BrowserName, readonly string[]>> = {
    edge: [
      $localize`:@@devices.download-help.edge-1:Na lista de downloads, clique em ••• ao lado do arquivo e depois em Manter.`,
      $localize`:@@devices.download-help.edge-2:Clique em Mostrar mais e em Manter mesmo assim.`,
    ],
    chrome: [
      $localize`:@@devices.download-help.chrome-1:Na lista de downloads, clique em Manter ao lado do arquivo.`,
      $localize`:@@devices.download-help.chrome-2:Confirme em Manter mesmo assim.`,
    ],
    firefox: [
      $localize`:@@devices.download-help.firefox-1:Na lista de downloads, clique no aviso do arquivo e depois em Permitir download.`,
    ],
    other: [
      $localize`:@@devices.download-help.other-1:Se o navegador perguntar, escolha manter o arquivo.`,
    ],
  };
  return texts[browser].map((text, i) => ({ text, image: shot(`${browser}-${kind}-${i + 1}`) }));
}

function windowsSteps(kind: InstallerKind): readonly HelpStep[] {
  const steps: HelpStep[] = [
    {
      text: $localize`:@@devices.download-help.windows-1:Se aparecer “O Windows protegeu o computador”, clique em Mais informações.`,
      image: shot(`windows-${kind}-1`),
    },
    {
      text: $localize`:@@devices.download-help.windows-2:Confira o nome do arquivo e clique em Executar assim mesmo.`,
      image: shot(`windows-${kind}-2`),
    },
  ];
  if (kind === 'cmd') {
    steps.push({
      text: $localize`:@@devices.download-help.windows-3:No pedido de permissão do Windows, clique em Sim.`,
      image: null,
    });
  }
  return steps;
}

/**
 * A ajuda que aparece depois do clique em baixar: o aviso de que o download começou e, passo a passo, como guardar o
 * arquivo no navegador em uso e passar pelo aviso do Windows. Só capturas reais; sem captura, fica o texto.
 */
@Component({
  selector: 'app-download-help',
  templateUrl: './download-help.html',
  styleUrl: './download-help.css',
})
export class DownloadHelp {
  readonly kind = input.required<InstallerKind>();
  readonly file = input.required<string>();
  readonly browser = input.required<BrowserName>();

  protected readonly browserLabel = computed(() => {
    const browser = this.browser();
    return browser === 'other' ? null : BROWSERS[browser];
  });
  protected readonly browserSteps = computed(() => browserSteps(this.browser(), this.kind()));
  protected readonly windowsSteps = computed(() => windowsSteps(this.kind()));
}
