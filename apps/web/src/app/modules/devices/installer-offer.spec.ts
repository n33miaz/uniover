import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
  CMD_OFFER,
  INSTALLER_OFFER_PATH,
  InstallerOffers,
  readInstallerOffer,
} from './installer-offer';

const EXE_URL =
  'https://github.com/n33miaz/uniover/releases/latest/download/UniOver-Instalador.exe';
const SHA = 'a'.repeat(64);

describe('readInstallerOffer', () => {
  it('offers the published installer with its checksum', () => {
    expect(
      readInstallerOffer({
        windows: {
          file: 'UniOver-Instalador.exe',
          url: EXE_URL,
          sha256: SHA,
          checksumUrl: `${EXE_URL}.sha256`,
        },
      }),
    ).toEqual({
      kind: 'exe',
      file: 'UniOver-Instalador.exe',
      url: EXE_URL,
      sha256: SHA,
      checksumUrl: `${EXE_URL}.sha256`,
    });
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
      'another host',
      {
        windows: {
          file: 'UniOver-Instalador.exe',
          url: 'https://example.com/UniOver-Instalador.exe',
        },
      },
    ],
    [
      'another repository',
      {
        windows: {
          file: 'UniOver-Instalador.exe',
          url: 'https://github.com/x/y/releases/latest/download/UniOver-Instalador.exe',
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
        file: 'UniOver-Instalador.exe',
        url: EXE_URL,
        sha256: 'xyz',
        checksumUrl: 'https://example.com/x',
      },
    });
    expect(offer.kind).toBe('exe');
    expect(offer.sha256).toBeNull();
    expect(offer.checksumUrl).toBeNull();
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
    http
      .expectOne(INSTALLER_OFFER_PATH)
      .flush({ windows: { file: 'UniOver-Instalador.exe', url: EXE_URL } });
    await Promise.resolve();
    expect(offers.windows().file).toBe('UniOver-Instalador.exe');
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
