/// <reference types="node" />
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CMD_OFFER,
  INSTALLER_OFFER_PATH,
  InstallerOffers,
  readInstallerOffer,
} from './installer-offer';

const EXE_URL = 'https://github.com/n33miaz/uniover/releases/download/v0.89.0/uniover.exe';
const SHA = 'a'.repeat(64);

describe('readInstallerOffer', () => {
  it('offers the published installer with its checksum', () => {
    expect(
      readInstallerOffer({
        windows: {
          file: 'uniover.exe',
          url: EXE_URL,
          sha256: SHA,
          checksumUrl: `${EXE_URL}.sha256`,
        },
      }),
    ).toEqual({
      kind: 'exe',
      file: 'uniover.exe',
      url: EXE_URL,
      sha256: SHA,
      checksumUrl: `${EXE_URL}.sha256`,
    });
  });

  it('accepts the latest-release address that github redirects to the asset', () => {
    const latest = 'https://github.com/n33miaz/uniover/releases/latest/download/uniover.exe';
    const offer = readInstallerOffer({
      windows: { file: 'uniover.exe', url: latest, sha256: SHA, checksumUrl: `${latest}.sha256` },
    });
    expect(offer.url).toBe(latest);
    expect(offer.checksumUrl).toBe(`${latest}.sha256`);
  });

  it.each([
    ['an encoded climb', 'https://github.com/n33miaz/uniover/releases/%2e%2e/x/uniover.exe.sha256'],
    ['a query', `${EXE_URL}.sha256?x=1`],
    [
      'a backslash the browser rewrites',
      'https://github.com/n33miaz/uniover/releases/download\\v1/x.sha256',
    ],
  ])('drops a checksum address with %s', (_name, checksumUrl) => {
    const offer = readInstallerOffer({
      windows: { file: 'uniover.exe', url: EXE_URL, sha256: SHA, checksumUrl },
    });
    expect(offer.url).toBe(EXE_URL);
    expect(offer.checksumUrl).toBeNull();
  });

  it('keeps the connector script while the release has no installer', () => {
    expect(
      readInstallerOffer({
        windows: { file: 'conectar-uniover.cmd', url: '/conectar/conectar-uniover.cmd' },
      }),
    ).toEqual(CMD_OFFER);
    expect(CMD_OFFER).toEqual({
      kind: 'cmd',
      file: 'conectar-uniover.cmd',
      url: '/conectar/conectar-uniover.cmd',
      sha256: null,
      checksumUrl: null,
    });
  });

  it.each([
    ['nothing', null],
    ['no windows entry', {}],
    ['an unknown file', { windows: { file: 'setup.exe', url: EXE_URL } }],
    [
      'a name inherited from Object',
      { windows: { file: 'constructor', url: '/conectar/constructor' } },
    ],
    [
      'a url that serves another file',
      { windows: { file: 'uniover.exe', url: '/conectar/instalador.json' } },
    ],
    [
      'a query that only names the file',
      {
        windows: {
          file: 'uniover.exe',
          url: 'https://github.com/n33miaz/uniover/releases/download/v1/other.zip?/uniover.exe',
        },
      },
    ],
    [
      'a fragment that only names the file',
      {
        windows: {
          file: 'uniover.exe',
          url: 'https://github.com/n33miaz/uniover/releases/download/v1/other.zip#/uniover.exe',
        },
      },
    ],
    [
      'an encoded climb out of the releases',
      {
        windows: {
          file: 'uniover.exe',
          url: 'https://github.com/n33miaz/uniover/releases/%2e%2e/%2E%2E/x/releases/download/v1/uniover.exe',
        },
      },
    ],
    [
      'another host',
      {
        windows: {
          file: 'uniover.exe',
          url: 'https://example.com/uniover.exe',
        },
      },
    ],
    [
      'another repository',
      {
        windows: {
          file: 'uniover.exe',
          url: 'https://github.com/x/y/releases/download/v0.89.0/uniover.exe',
        },
      },
    ],
    [
      'a path outside the page',
      { windows: { file: 'conectar-uniover.cmd', url: '/conectar/../x.cmd' } },
    ],
    [
      'a protocol-relative address',
      { windows: { file: 'conectar-uniover.cmd', url: '//example.com/conectar/x.cmd' } },
    ],
  ])('falls back to the connector script for %s', (_name, json) => {
    expect(readInstallerOffer(json)).toEqual(CMD_OFFER);
  });

  it('drops a malformed checksum instead of showing it', () => {
    const offer = readInstallerOffer({
      windows: {
        file: 'uniover.exe',
        url: EXE_URL,
        sha256: 'xyz',
        checksumUrl: 'https://example.com/x',
      },
    });
    expect(offer.kind).toBe('exe');
    expect(offer.sha256).toBeNull();
    expect(offer.checksumUrl).toBeNull();
  });

  it('links the checksum only on the releases, never to a page of the site', () => {
    // O worker do app só deixa os instaladores locais seguirem para a rede: um código servido pelo site
    // abriria a página guardada no cache em vez do arquivo.
    const offer = readInstallerOffer({
      windows: {
        file: 'uniover.exe',
        url: '/conectar/uniover.exe',
        sha256: SHA,
        checksumUrl: '/conectar/uniover.exe.sha256',
      },
    });
    expect(offer.url).toBe('/conectar/uniover.exe');
    expect(offer.checksumUrl).toBeNull();
  });

  it.each([
    [
      'another file',
      'https://github.com/n33miaz/uniover/releases/download/v1/conectar-uniover.cmd.sha256',
    ],
    [
      'the same file of another release',
      'https://github.com/n33miaz/uniover/releases/download/v0.0.1/uniover.exe.sha256',
    ],
    ['the installer itself', EXE_URL],
    [
      'a name that only ends like it',
      'https://github.com/n33miaz/uniover/releases/download/v1/fakeuniover.exe.sha256',
    ],
  ])('drops a checksum address that points to %s', (_name, checksumUrl) => {
    // O código tem de ser o do arquivo oferecido: outro código faria a conferência falhar sem motivo.
    const offer = readInstallerOffer({
      windows: { file: 'uniover.exe', url: EXE_URL, sha256: SHA, checksumUrl },
    });
    expect(offer.url).toBe(EXE_URL);
    expect(offer.checksumUrl).toBeNull();
  });
});

describe('the installer the site publishes', () => {
  const published = JSON.parse(
    readFileSync(resolve(process.cwd(), 'public/conectar/instalador.json'), 'utf8'),
  ).windows;

  it('is served by the site and copied from one version, because the checksum only matches that file', () => {
    expect(published.url).toBe('/conectar/uniover.exe');
    expect(published.source).toMatch(
      /^https:\/\/github\.com\/n33miaz\/uniover\/releases\/download\/v\d+\.\d+\.\d+\/uniover(?:-[0-9a-f]{9})?\.exe$/,
    );
    expect(published.checksumUrl).toBe(`${published.source}.sha256`);
  });

  it('has a 64-digit checksum', () => {
    expect(published.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is accepted whole by the page', () => {
    expect(readInstallerOffer({ windows: published })).toEqual({
      kind: 'exe',
      file: published.file,
      url: published.url,
      sha256: published.sha256,
      checksumUrl: published.checksumUrl,
    });
  });
});

describe('InstallerOffers', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }),
  );

  it('starts with the connector script and switches to what the site publishes, asking once', async () => {
    const offers = TestBed.inject(InstallerOffers);
    const http = TestBed.inject(HttpTestingController);
    expect(offers.windows()).toEqual(CMD_OFFER);
    offers.load();
    offers.load();
    http.expectOne(INSTALLER_OFFER_PATH).flush({ windows: { file: 'uniover.exe', url: EXE_URL } });
    await Promise.resolve();
    expect(offers.windows().file).toBe('uniover.exe');
    http.verify();
  });

  it('keeps the connector script when the description cannot be read', async () => {
    const offers = TestBed.inject(InstallerOffers);
    const http = TestBed.inject(HttpTestingController);
    offers.load();
    http.expectOne(INSTALLER_OFFER_PATH).flush('', { status: 404, statusText: 'Not Found' });
    await Promise.resolve();
    expect(offers.windows()).toEqual(CMD_OFFER);
  });
});
