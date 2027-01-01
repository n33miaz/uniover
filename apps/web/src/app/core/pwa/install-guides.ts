import app from '../../../../public/instalar/app.json';

export type System = 'Android' | 'iPhone' | 'Windows' | 'Mac';

export const isPhoneSystem = (system: System): boolean =>
  system === 'Android' || system === 'iPhone';

/** How one system installs the app. The icons are strokes on a 24 grid. */
export interface Guide {
  readonly name: System;
  readonly icon: string;
  readonly lead: string;
  /** The file to download: straight from the site, or on the page (`route`) that hands it over. */
  readonly download?: { readonly label: string } & (
    | { readonly route: string }
    | { readonly url: string; readonly file: string; readonly sha256: string }
  );
  /** The one action of the page: the label of the download, or the title of the steps when there is no file. */
  readonly main?: string;
  /** What to do after the download; without a file, how to install (on the Mac, one way for each browser). */
  readonly steps?: readonly { readonly icon: string; readonly text: string }[];
  readonly note?: string;
  /** The button that opens the install dialog, where the browser of the system may hand it over. */
  readonly action?: string;
  /** The second way, when the main one is the download. */
  readonly shortcut?: string;
}

/** Also the last step of an invite (`core/auth/invite-ready.ts`): the file and the steps have this one source. */
export const ANDROID_GUIDE = {
  name: 'Android',
  icon: 'M8 2.5h8a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zM12 5.5h.01M10 18.5h4',
  lead: $localize`:@@install.page.android.lead:O app do celular, com as telas sempre atualizadas.`,
  download: { label: $localize`:@@install.page.android.action:Baixar o app`, ...app.android },
  main: $localize`:@@install.page.android.main:Baixar o App para Android`,
  steps: [
    {
      icon: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14',
      text: $localize`:@@install.page.android.open:Abra o arquivo baixado`,
    },
    {
      icon: 'M12 3l7.5 3v5.5c0 4.5-3 7.8-7.5 9.5-4.5-1.7-7.5-5-7.5-9.5V6zM8.5 12l2.5 2.5 4.5-5',
      text: $localize`:@@install.page.android.allow:O Android pede para liberar instalações por este navegador: permita para ele`,
    },
    {
      icon: 'M5 12.5l4.5 4.5L19 7.5',
      text: $localize`:@@install.page.android.install:Toque em Instalar`,
    },
  ],
  note: $localize`:@@install.page.android.note:É o aviso de sempre para apps de fora da loja.`,
  action: $localize`:@@install.page.android.shortcut-action:Criar um atalho`,
  shortcut: $localize`:@@install.page.android.shortcut:Crie um atalho: no menu do navegador, escolha instalar ou adicionar à tela inicial.`,
} satisfies Guide;

const IPHONE: Guide = {
  name: 'iPhone',
  icon: 'M8 2.5h8a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zM10.5 5.5h3',
  lead: $localize`:@@install.page.iphone.lead:O Safari cria o atalho em três toques.`,
  main: $localize`:@@install.page.iphone.title:Adicionar à Tela de Início`,
  steps: [
    {
      icon: 'M12 15V3M8 7l4-4 4 4M8 11H5.5v10h13V11H16',
      text: $localize`:@@install.page.iphone.share:Toque em Compartilhar`,
    },
    {
      icon: 'M6 3.5h12A2.5 2.5 0 0 1 20.5 6v12a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 18V6A2.5 2.5 0 0 1 6 3.5zM12 8v8M8 12h8',
      text: $localize`:@@install.page.iphone.add:Escolha Adicionar à Tela de Início`,
    },
    {
      icon: 'M5 12.5l4.5 4.5L19 7.5',
      text: $localize`:@@install.page.iphone.confirm:Toque em Adicionar`,
    },
  ],
};

const WINDOWS: Guide = {
  name: 'Windows',
  icon: 'M4 4h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM12 16v4M8 20h8',
  lead: $localize`:@@install.page.windows.lead:O programa deixa você controlar este PC pelo celular.`,
  download: {
    label: $localize`:@@install.page.windows.action:Baixar para Windows`,
    route: '/conectar',
  },
  note: $localize`:@@install.page.windows.note:O Windows pode mostrar um aviso de editor desconhecido. Toque em Mais informações e depois em Executar assim mesmo.`,
};

const MAC_ICON = 'M5.5 5h13a1 1 0 0 1 1 1v9h-15V6a1 1 0 0 1 1-1zM2.5 19h19';

const MAC: Guide = {
  name: 'Mac',
  icon: MAC_ICON,
  lead: $localize`:@@install.page.mac.lead:Use o UniOver no Mac pelo navegador.`,
  action: $localize`:@@install.page.mac.browser:Instalar pelo Chrome ou Edge`,
  main: $localize`:@@install.page.mac.title:Instalar pelo navegador`,
  steps: [
    {
      icon: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14',
      text: $localize`:@@install.page.mac.browser:Instalar pelo Chrome ou Edge`,
    },
    {
      icon: MAC_ICON,
      text: $localize`:@@install.page.mac.safari:No Safari: Arquivo > Adicionar ao Dock`,
    },
  ],
  note: $localize`:@@install.page.mac.note:Ainda não há programa para controlar o Mac.`,
};

/** Every system, phones first. */
export const GUIDES: readonly Guide[] = [ANDROID_GUIDE, IPHONE, WINDOWS, MAC];
