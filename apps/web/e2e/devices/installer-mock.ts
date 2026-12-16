import { BrowserContext } from '@playwright/test';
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
 * Interrompe o pedido do anexo do release: nenhum teste sai para a rede nem baixa um programa de verdade. A página fica
 * onde está, como num download. O WebKit não avisa o download de uma resposta simulada de outra origem, então os testes
 * conferem o pedido (`page.waitForRequest(INSTALLER.url)`).
 */
export async function mockInstallerDownload(context: BrowserContext): Promise<void> {
  await context.route(INSTALLER.url, (route) => route.abort('aborted'));
}

/** O site sem a descrição do instalador: a página volta ao conector que ela mesma serve. */
export async function mockMissingInstaller(context: BrowserContext): Promise<void> {
  await context.route('**/conectar/instalador.json', (route) => route.fulfill({ status: 404 }));
}
