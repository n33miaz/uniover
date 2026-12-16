import { BrowserContext, Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface PublishedInstaller {
  readonly file: string;
  readonly url: string;
  readonly sha256: string;
  readonly checksumUrl: string;
}

/** O instalador que o site publica em `/conectar/instalador.json`. */
export const INSTALLER: PublishedInstaller = JSON.parse(
  readFileSync(resolve(__dirname, '../../public/conectar/instalador.json'), 'utf8'),
).windows;

/**
 * Clica no link do instalador sem baixar nada: o arquivo só existe na imagem publicada, e o download de um link da mesma
 * origem não passa pelas rotas simuladas. A página trata o clique normalmente; só a ação padrão do navegador é cancelada.
 */
export async function clickInstallerLink(link: Locator): Promise<void> {
  await link.evaluate((a) =>
    a.addEventListener('click', (event) => event.preventDefault(), { once: true }),
  );
  await link.click();
}

/** O site sem a descrição do instalador: a página volta ao conector que ela mesma serve. */
export async function mockMissingInstaller(context: BrowserContext): Promise<void> {
  await context.route('**/conectar/instalador.json', (route) => route.fulfill({ status: 404 }));
}
