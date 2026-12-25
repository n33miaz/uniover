import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvAccess } from './data/tv-access';
import { TvNoticeBoard } from './data/tv-notice-board';
import { TvStore } from './data/tv-store';
import { TvPageClaims } from './tv-page-claims';
import { createFakeTvStore } from './tv-test-kit';

describe('TvPageClaims', () => {
  it('sends who cannot control the TV to whoever can, with no button to ask', () => {
    const store = createFakeTvStore();
    store.status.set('permission-needed');
    store.disabledReason.set('reason');
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        // Power without control: a button still goes dim, but this account cannot answer the TV.
        {
          provide: TvAccess,
          useValue: {
            view: signal(true),
            control: signal(false),
            power: signal(true),
            launch: signal(false),
          },
        },
      ],
    });

    TestBed.runInInjectionContext(() =>
      new TvPageClaims({
        strip: signal(null),
        noPcEver: signal(false),
        unconfigured: signal(false),
        notPaired: signal(false),
        canPair: signal(false),
        showToast: signal(false),
        openPairing: () => undefined,
      }).claim(),
    );

    expect(TestBed.inject(TvNoticeBoard).current()).toEqual({
      level: 'error',
      label: 'Fale com o Dono',
      detail: 'Peça a quem controla a TV para escolher Permitir na tela dela.',
    });
  });
});
