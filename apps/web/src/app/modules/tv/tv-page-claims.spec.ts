import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvAccess } from './data/tv-access';
import { TvNoticeBoard } from './data/tv-notice-board';
import { TvStore } from './data/tv-store';
import { TvPageClaims } from './tv-page-claims';
import { FakeTvStore, HOT, createFakeTvStore } from './tv-test-kit';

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
        offersPc: signal(false),
        openPcAccess: () => undefined,
        takesCode: signal(false),
        openPcCode: () => undefined,
      }).claim(),
    );

    expect(TestBed.inject(TvNoticeBoard).current()).toEqual({
      level: 'error',
      label: 'Fale com o Dono',
      detail: 'Peça a quem controla a TV para escolher Permitir na tela dela.',
    });
  });

  describe('a TV that is off or does not answer', () => {
    let store: FakeTvStore;
    const control = signal(true);
    const notice = () => TestBed.inject(TvNoticeBoard).current();

    beforeEach(() => {
      control.set(true);
      store = createFakeTvStore();
      TestBed.configureTestingModule({
        providers: [
          { provide: TvStore, useValue: store },
          {
            provide: TvAccess,
            useValue: { view: signal(true), control, power: signal(true), launch: signal(false) },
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
          offersPc: signal(false),
          openPcAccess: () => undefined,
          takesCode: signal(false),
          openPcCode: () => undefined,
        }).claim(),
      );
    });

    it.each([
      ['tv-off', 'tv_off', false, 'TV desligada', 'info'],
      ['tv-off', null, true, 'TV sem Resposta', 'info'],
      ['tv-unreachable', 'tv_unresponsive', false, 'TV sem Resposta', 'action'],
      ['unresponsive', null, false, 'TV sem Resposta', 'action'],
      ['hot', 'tv_standby', false, 'TV em standby', 'info'],
    ] as const)(
      'offers "Ligar" with the status %s and the link %s',
      async (status, link, unanswered, label, level) => {
        store.status.set(status);
        store.linkState.set(link);
        store.unanswered.set(unanswered);
        store.state.set({ ...HOT, power: 'off' });
        if (status !== 'hot') store.disabledReason.set('reason');

        expect(notice()).toMatchObject({
          level,
          label,
          button: { text: 'Ligar', name: 'Ligar a TV' },
        });
        notice()!.button!.run();
        await vi.waitFor(() => expect(store.wake).toHaveBeenCalledOnce());
      },
    );

    it.each(['tv-unreachable', 'unresponsive'] as const)(
      'offers only a new try with the status %s when nothing can turn the TV on',
      (status) => {
        store.status.set(status);
        store.disabledReason.set('reason');
        store.canTurnOn.set(false);
        expect(notice()).toMatchObject({ level: 'action', button: { text: 'Tentar' } });
      },
    );

    it('never offers it to who cannot control the TV', () => {
      control.set(false);
      store.status.set('tv-unreachable');
      store.disabledReason.set('reason');
      expect(notice()?.button?.text).toBe('Tentar');
      store.disabledReason.set(null);
      store.state.set({ ...HOT, power: 'off' });
      store.status.set('hot');
      store.linkState.set('tv_standby');
      expect(notice()).toBeNull();
    });

    it.each(['ready', 'tv_sleep'] as const)('says nothing of a TV that is on (%s)', (link) => {
      store.linkState.set(link);
      store.state.set({ ...HOT, power: link === 'ready' ? 'on' : 'off' });
      expect(notice()).toBeNull();
    });

    it.each(['pc-off', 'agent-off'] as const)('does not offer it with the PC away (%s)', (away) => {
      store.status.set(away);
      store.pcOff.set(away === 'pc-off');
      store.disabledReason.set('reason');
      expect(notice()?.button?.text).toBe('Tentar');
    });
  });
});
