import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ClientTelemetry } from '../../core/telemetry/client-telemetry';
import { SessionState } from '../../core/session/session-state';
import {
  type FakeTvPlugin,
  SEALED,
  createFakeTvPlugin,
  nativeError,
} from './data/transport/fake-tv-plugin';
import { PhoneTvs } from './data/transport/phone-tvs';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvPhoneAccessApi } from './data/tv-phone-access-api';
import { TvSelection } from './data/tv-selection';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { type FakeTvStore, createFakeTvStore, makeTv } from './tv-test-kit';

const ENTRY = 'Usar Também pelo PC';
const PC = { slug: 'pc-sala', name: 'Notebook', online: true };
const OFFER = {
  agentId: 'pc-sala',
  tvId: 'nearby-1',
  transferId: '00000000-0000-4000-8000-000000000001',
  publicKey: 'chave-publica-inventada',
};

describe('TvPage: the permission of the phone for a PC', () => {
  const routes = { begin: vi.fn(), put: vi.fn() };
  const reachablePcs = vi.fn();
  let plugin: FakeTvPlugin;
  let give: ReturnType<FakeTvPlugin['givesPermission']>;
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      for (let turn = 0; turn < 30; turn++) await Promise.resolve();
      fixture.detectChanges();
      await fixture.whenStable();
    }
  };
  const signIn = (id: string) =>
    TestBed.inject(SessionState).setUser({
      id,
      email: `${id}@example.com`,
      displayName: id,
      role: 'owner',
    });
  const button = (name: string) =>
    [...root.querySelectorAll('button')].find(
      (one) => (one.getAttribute('aria-label') ?? one.textContent?.trim()) === name,
    );
  const tap = async (...names: string[]) => {
    for (const name of names) {
      expect(button(name), name).toBeDefined();
      button(name)!.click();
      await settle();
    }
  };
  const sheet = () => root.querySelector('app-tv-pc-access-sheet');
  const title = () => root.querySelector('#pc-access-step')?.textContent;
  const line = () => root.querySelector('.tv-notice.shown .label')?.textContent?.trim() ?? null;

  const open = async (owner = true) => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: { hasPcPairingHistory: vi.fn().mockResolvedValue(true) } },
        {
          provide: TvAddApi,
          useValue: { pcs: vi.fn().mockResolvedValue([]), reachablePcs },
        },
        { provide: TvPhoneAccessApi, useValue: routes },
      ],
    });
    signIn('1');
    const phones = TestBed.inject(PhoneTvs);
    await phones.start();
    phones.move('n1', 'sala');
    const tv = makeTv('sala', { kind: 'samsung', appOnly: true, agentSlug: null, isOwner: owner });
    store.tvs.set([tv]);
    TestBed.inject(TvSelection).setTvs([tv]);
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await settle();
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.resetAllMocks();
    store = createFakeTvStore();
    routes.begin.mockResolvedValue(OFFER);
    routes.put.mockResolvedValue('ok');
    reachablePcs.mockResolvedValue([PC]);
    plugin = createFakeTvPlugin();
    give = plugin.givesPermission();
    plugin.has('n1', 'Sala', 'samsung');
    plugin.install();
  });
  afterEach(() => {
    plugin.remove();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('offers it in one calm line, which opens nothing by itself', async () => {
    await open();
    expect(line()).toBe(ENTRY);
    expect(root.querySelector('.tv-notice')?.getAttribute('data-level')).toBe('info');
    expect(root.querySelector('dialog[open]')).toBeNull();
    expect(routes.begin).not.toHaveBeenCalled();
    await tap('Ver');
    expect(title()).toBe('Veja o Código no PC');
    expect(line()).toBeNull();
  });

  it('keeps the entry of the menu after the person sends the line away', async () => {
    await open();
    await tap('Agora Não');
    expect(line()).toBeNull();
    await tap('Mais opções', ENTRY);
    expect(title()).toBe('Veja o Código no PC');
  });

  it('shows nothing new to who received the TV', async () => {
    await open(false);
    expect(line()).toBeNull();
    await tap('Mais opções');
    expect(root.textContent).not.toContain(ENTRY);
  });

  it('gives way to any other notice', async () => {
    await open();
    store.notice.set({ kind: 'error', text: 'Não deu certo.' });
    await settle();
    expect(line()).toBe('Toque de Novo');
  });

  it('finds a PC that was turned on after the page opened', async () => {
    reachablePcs.mockResolvedValue([]);
    await open();
    expect(line()).toBeNull();
    reachablePcs.mockResolvedValue([PC]);
    await tap('Mais opções', ENTRY);
    expect(sheet()).not.toBeNull();
  });

  it('closes when another account takes the session, and sends nothing of the first one', async () => {
    let sealed: (value: { sealed: string }) => void = () => undefined;
    give.mockReturnValue(new Promise((done) => (sealed = done)));
    await open();
    await tap('Ver', 'Digitar Código');
    signIn('2');
    await settle();
    expect(sheet()).toBeNull();
    sealed({ sealed: SEALED });
    await settle();
    expect(routes.put).not.toHaveBeenCalled();
  });

  it('has one main button in each end, and the alert only for a problem', async () => {
    routes.put.mockResolvedValue('tv_standby');
    await open();
    await tap('Ver', 'Digitar Código');
    expect(title()).toBe('A TV Está Desligada');
    expect(root.querySelector('#pc-access-step')?.closest('[role=alert]')).not.toBeNull();
    expect(root.querySelectorAll('app-tv-pc-access-sheet .footer .primary')).toHaveLength(1);
    routes.begin.mockResolvedValue('already_allowed');
    await tap('Tentar de Novo');
    expect(root.querySelector('#pc-access-step')?.closest('[role=status]')).not.toBeNull();
    await tap('Pronto');
    expect(sheet()).toBeNull();
    expect(line()).toBeNull();
    expect(store.refreshTvs).toHaveBeenCalled();
  });

  it('keeps the key, the sealed text and the delivery out of storage, console, page and telemetry', async () => {
    const written: unknown[] = [];
    const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const spies = methods.map((method) =>
      vi.spyOn(console, method).mockImplementation((...args) => void written.push(args)),
    );
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    await open();
    const record = vi.spyOn(TestBed.inject(ClientTelemetry), 'record');
    give.mockRejectedValueOnce(nativeError('cancelled'));
    await tap('Ver', 'Digitar Código', 'Digitar Código');
    expect(title()).toBe('O PC Já Pode Usar');
    const everything = JSON.stringify([
      written,
      setItem.mock.calls,
      record.mock.calls,
      { ...localStorage },
      { ...sessionStorage },
      root.innerHTML,
      location.href,
    ]);
    setItem.mockRestore();
    spies.forEach((spy) => spy.mockRestore());
    // What was read is the real thing.
    expect(everything).toContain(ENTRY);
    for (const secret of [OFFER.publicKey, OFFER.transferId, SEALED]) {
      expect(everything).not.toContain(secret);
    }
  });
});
