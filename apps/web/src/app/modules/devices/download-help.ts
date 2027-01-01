import { Component, computed, input } from '@angular/core';
import type { InstallerKind } from './installer-offer';
import type { BrowserName } from './windows-pc';

/** Uma captura real servida pelo site, com o tamanho dela (o espaço fica reservado antes de a imagem chegar). */
export interface HelpShot {
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

/** As telas do aviso desenhadas na própria página: o menu do arquivo na lista e a confirmação. */
export type HelpDrawing = 'menu' | 'confirm';

/** Um passo da ajuda: o texto com os botões exatos e, quando há, a captura real ou o desenho da tela em que ele acontece. */
export interface HelpStep {
  readonly text: string;
  readonly image: HelpShot | null;
  readonly drawing: HelpDrawing | null;
}

/** Capturas reais (navegador e Windows), feitas pelo workflow `capture-download-help` e servidas em `/conectar/ajuda/`. */
const SHOTS: Readonly<Record<string, readonly [width: number, height: number]>> = {
  'edge-cmd-1': [360, 146],
};

/** Desenhos no lugar de captura: levam o nome do arquivo que a página oferece. */
const DRAWINGS: Readonly<Record<string, HelpDrawing>> = {
  'edge-exe-1': 'menu',
  'edge-exe-2': 'confirm',
};

function shot(name: string): HelpShot | null {
  const size = SHOTS[name];
  return size ? { src: `/conectar/ajuda/${name}.webp`, width: size[0], height: size[1] } : null;
}

const BROWSERS: Readonly<Record<Exclude<BrowserName, 'other'>, string>> = {
  edge: 'Edge',
  chrome: 'Chrome',
  firefox: 'Firefox',
};

/** Os passos de cada navegador para guardar um arquivo pouco baixado, com os nomes dos botões em português. */
function browserSteps(browser: BrowserName, kind: InstallerKind): readonly HelpStep[] {
  const texts: Readonly<Record<BrowserName, readonly string[]>> = {
    // O Edge avisa de um jeito para o script (um botão na própria lista) e de outro para o programa (menu e confirmação).
    edge:
      kind === 'cmd'
        ? [
            $localize`:@@devices.download-help.edge-cmd-1:Na lista de downloads, clique em Manter, abaixo do nome do arquivo.`,
          ]
        : [
            $localize`:@@devices.download-help.edge-1:Na lista de downloads, passe o mouse no arquivo, clique em ••• e depois em Manter.`,
            $localize`:@@devices.download-help.edge-2:Clique na seta ao lado de Excluir e depois em Manter mesmo assim.`,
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
  return texts[browser].map((text, i) => step(text, `${browser}-${kind}-${i + 1}`));
}

function step(text: string, screen: string): HelpStep {
  return { text, image: shot(screen), drawing: DRAWINGS[screen] ?? null };
}

function windowsSteps(kind: InstallerKind): readonly HelpStep[] {
  return [
    step(
      $localize`:@@devices.download-help.windows-1:Se aparecer “O Windows protegeu o computador”, clique em Mais informações.`,
      `windows-${kind}-1`,
    ),
    step(
      $localize`:@@devices.download-help.windows-2:Confira o nome do arquivo e clique em Executar assim mesmo.`,
      `windows-${kind}-2`,
    ),
  ];
}

/**
 * A dica do aviso que pode aparecer no passo em curso, recolhida: quem viu o aviso abre, quem não viu segue adiante.
 * `browser` ensina a guardar o arquivo no navegador em uso; `windows`, a passar pelo aviso ao abrir. Captura real ou
 * desenho; sem um dos dois, fica o texto.
 */
@Component({
  selector: 'app-download-help',
  templateUrl: './download-help.html',
  styleUrls: ['./fold.css', './download-help.css'],
})
export class DownloadHelp {
  readonly from = input.required<'browser' | 'windows'>();
  readonly kind = input.required<InstallerKind>();
  readonly browser = input.required<BrowserName>();
  /** Ao lado do download, antes do clique: o aviso do Windows ainda pode vir. */
  readonly ahead = input(false);

  /** Só o programa tem desenho. */
  protected readonly drawnFile = 'uniover.exe';
  protected readonly browserLabel = computed(() => {
    const browser = this.browser();
    return browser === 'other' ? null : BROWSERS[browser];
  });
  protected readonly steps = computed(() =>
    this.from() === 'browser'
      ? browserSteps(this.browser(), this.kind())
      : windowsSteps(this.kind()),
  );
}
