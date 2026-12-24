import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { CONNECTOR_URL } from './windows-pc';

/** O que a pessoa baixa no Windows: o instalador guiado (.exe) ou, sem a descrição dele, o conector (.cmd). */
export type InstallerKind = 'exe' | 'cmd';

export interface InstallerOffer {
  readonly kind: InstallerKind;
  readonly file: string;
  readonly url: string;
  /** Código SHA-256 do arquivo, quando o site o publica. */
  readonly sha256: string | null;
}

/** Descrição estática do que se baixa, servida pelo próprio site (a CSP só deixa a página ler a mesma origem). */
export const INSTALLER_OFFER_PATH = '/conectar/instalador.json';

/** O conector de sempre: é o que a página oferece até o site descrever outra coisa, e quando a descrição falha. */
export const CMD_OFFER: InstallerOffer = {
  kind: 'cmd',
  file: 'conectar-uniover.cmd',
  url: CONNECTOR_URL,
  sha256: null,
};

const FILES: Readonly<Record<string, InstallerKind>> = {
  'uniover.exe': 'exe',
  'conectar-uniover.cmd': 'cmd',
};

/** Só vale um arquivo do próprio site, em `/conectar/`. */
function siteUrl(value: unknown): string | null {
  return typeof value === 'string' && /^\/conectar\/[\w.-]+$/.test(value) ? value : null;
}

/** Lê a descrição; qualquer coisa fora do formato esperado volta ao conector, que sempre existe. */
export function readInstallerOffer(json: unknown): InstallerOffer {
  const entry = (json as { windows?: Record<string, unknown> } | null)?.windows;
  const file = typeof entry?.['file'] === 'string' ? entry['file'] : '';
  // Só o nome próprio vale: "constructor" e cia. existem em qualquer objeto e não são instaladores.
  const kind = Object.hasOwn(FILES, file) ? FILES[file] : undefined;
  const url = siteUrl(entry?.['url']);
  // O endereço tem de servir o arquivo nomeado, senão a página anuncia um nome e a pessoa baixa outro.
  if (!entry || !kind || !url || !url.endsWith(`/${file}`)) return CMD_OFFER;
  const sha = entry['sha256'];
  return {
    kind,
    file,
    url,
    sha256: typeof sha === 'string' && /^[0-9a-f]{64}$/i.test(sha) ? sha.toLowerCase() : null,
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
