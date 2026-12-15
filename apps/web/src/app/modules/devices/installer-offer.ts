import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { CONNECTOR_URL } from './windows-pc';

/** O que a pessoa baixa no Windows: o instalador guiado (.exe) ou, enquanto ele não sai num release, o conector (.cmd). */
export type InstallerKind = 'exe' | 'cmd';

export interface InstallerOffer {
  readonly kind: InstallerKind;
  readonly file: string;
  readonly url: string;
  /** Código SHA-256 do arquivo, quando o site o publica; sem ele a página só aponta para o do release. */
  readonly sha256: string | null;
  readonly checksumUrl: string | null;
}

/** Descrição estática do que o release oferece, servida pelo próprio site (a CSP só deixa a página ler a mesma origem). */
export const INSTALLER_OFFER_PATH = '/conectar/instalador.json';

/** O conector de sempre: é o que a página oferece até o site descrever outra coisa, e quando a descrição falha. */
export const CMD_OFFER: InstallerOffer = {
  kind: 'cmd',
  file: 'conectar-uniover.cmd',
  url: CONNECTOR_URL,
  sha256: null,
  checksumUrl: null,
};

const FILES: Readonly<Record<string, InstallerKind>> = {
  'UniOver-Instalador.exe': 'exe',
  'conectar-uniover.cmd': 'cmd',
};
const RELEASES = 'https://github.com/n33miaz/uniover/releases/';

/** Só dois lugares valem: um arquivo do próprio site em `/conectar/` ou um anexo dos releases do projeto. */
function safeUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.includes('..')) return null;
  return /^\/conectar\/[\w.-]+$/.test(value) || value.startsWith(RELEASES) ? value : null;
}

/** Lê a descrição; qualquer coisa fora do formato esperado volta ao conector, que sempre existe. */
export function readInstallerOffer(json: unknown): InstallerOffer {
  const entry = (json as { windows?: Record<string, unknown> } | null)?.windows;
  const file = typeof entry?.['file'] === 'string' ? entry['file'] : '';
  const kind = FILES[file];
  const url = safeUrl(entry?.['url']);
  if (!entry || !kind || !url) return CMD_OFFER;
  const sha = entry['sha256'];
  return {
    kind,
    file,
    url,
    sha256: typeof sha === 'string' && /^[0-9a-f]{64}$/i.test(sha) ? sha.toLowerCase() : null,
    checksumUrl: safeUrl(entry['checksumUrl']),
  };
}

/** O arquivo oferecido para o Windows, pedido uma vez por sessão do app. */
@Injectable({ providedIn: 'root' })
export class InstallerOffers {
  private readonly http = inject(HttpClient);
  private requested = false;
  readonly windows = signal<InstallerOffer>(CMD_OFFER);

  load(): void {
    if (this.requested) return;
    this.requested = true;
    firstValueFrom(this.http.get<unknown>(INSTALLER_OFFER_PATH)).then(
      (json) => this.windows.set(readInstallerOffer(json)),
      () => undefined,
    );
  }
}
