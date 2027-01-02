import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { SessionState } from '../../../core/session/session-state';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { makeTv } from '../tv-test-kit';
import {
  type FakeTvPlugin,
  SEALED,
  createFakeTvPlugin,
  nativeError,
} from './transport/fake-tv-plugin';
import { PhoneTvs } from './transport/phone-tvs';
import { type AddFoundTv, type AddPc, TvAddApi } from './tv-add-api';
import { DELIVERY_MS, TvPhoneAccess } from './tv-phone-access';
import { TvPhoneAccessApi } from './tv-phone-access-api';
import { accessViews } from './tv-phone-access-texts';
import { TvStore } from './tv-store';

const PC: AddPc = { slug: 'pc-sala', name: 'Notebook', online: true };
const SALA = makeTv('sala', { kind: 'samsung', appOnly: true, agentSlug: null, isOwner: true });
const QUARTO = makeTv('quarto', { name: 'Quarto', kind: 'samsung', agentSlug: PC.slug });
const OFFER = {
  agentId: 'pc-sala',
  tvId: 'nearby-sala',
  transferId: '00000000-0000-4000-8000-000000000001',
  publicKey: 'chave-publica-inventada',
};
const seen = (id: string, controlled = false, name: string | null = null): AddFoundTv => ({
  id,
  kind: 'samsung',
  name,
  controlled,
});

describe('TvPhoneAccess', () => {
  const routes = { begin: vi.fn(), put: vi.fn() };
  const pcs = { scan: vi.fn(), select: vi.fn() };
  const store = {
    tvs: signal([SALA, QUARTO]),
    refreshTvs: vi.fn().mockResolvedValue(undefined),
    tell: vi.fn(),
  };
  const telemetry = { record: vi.fn() };
  let plugin: FakeTvPlugin;
  let give: ReturnType<FakeTvPlugin['givesPermission']>;
  let access: TvPhoneAccess;
  /** The TV the PC drives now, as a search shows it. */
  let driven: string;

  const settle = () => vi.advanceTimersByTimeAsync(0);
  const signIn = (id: string) =>
    TestBed.inject(SessionState).setUser({
      id,
      email: `${id}@example.com`,
      displayName: id,
      role: 'owner',
    });
  const start = async () => {
    access.open(SALA, [PC]);
    await settle();
  };
  const tap = async (...args: Parameters<TvPhoneAccess['answer']>) => {
    access.answer(...args);
    await settle();
  };
  /** The PC drives `quarto`, and this TV is in its network. */
  const onAnotherTv = () => {
    driven = 'nearby-quarto';
    pcs.scan.mockImplementation(async () => ({
      status: 'ok',
      items: [
        seen('nearby-quarto', driven === 'nearby-quarto', 'Samsung do quarto'),
        seen('nearby-sala', driven === 'nearby-sala', 'Samsung da sala'),
      ],
    }));
    pcs.select.mockImplementation(async (_slug: string, id: string) => {
      driven = id;
      return 'ok';
    });
    routes.begin.mockImplementation(async () =>
      driven === 'nearby-sala' ? OFFER : 'tv_not_selected',
    );
  };

  beforeEach(async () => {
    localStorage.clear();
    vi.resetAllMocks();
    vi.useFakeTimers();
    store.refreshTvs.mockResolvedValue(undefined);
    routes.begin.mockResolvedValue(OFFER);
    routes.put.mockResolvedValue('ok');
    plugin = createFakeTvPlugin();
    give = plugin.givesPermission();
    plugin.has('n1', 'Sala', 'samsung');
    plugin.install();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvPhoneAccessApi, useValue: routes },
        { provide: TvAddApi, useValue: pcs },
        { provide: TvStore, useValue: store },
        { provide: ClientTelemetry, useValue: telemetry },
      ],
    });
    signIn('1');
    const phones = TestBed.inject(PhoneTvs);
    await phones.start();
    phones.move('n1', 'sala');
    access = TestBed.inject(TvPhoneAccess);
  });
  afterEach(() => {
    plugin.remove();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('begins, gives the values as they came and sends once; then the list is read again', async () => {
    await start();
    expect(access.phase()).toBe('code');
    expect(routes.begin.mock.calls).toEqual([['sala', 'pc-sala']]);
    expect(give).not.toHaveBeenCalled();
    await tap(true);
    expect(give.mock.calls).toEqual([[{ id: 'n1', ...OFFER }]]);
    expect(routes.put.mock.calls).toEqual([['sala', OFFER.transferId, SEALED]]);
    expect(access.phase()).toBe('put:ok');
    expect(store.refreshTvs).toHaveBeenCalledTimes(1);
  });

  it('leaves the code of the cause when it fails, and nothing when it works or the person gives up', async () => {
    await start();
    access.leave();
    await settle();
    await start();
    await tap(true);
    expect(telemetry.record).not.toHaveBeenCalled();
    routes.begin.mockResolvedValue('no_screen');
    access.retry();
    await settle();
    expect(telemetry.record.mock.calls).toEqual([
      [{ kind: 'command-failure', module: 'tv', code: 'tv_access:begin:no_screen' }],
    ]);
  });

  describe('a delivery that starts by itself', () => {
    it('goes up to the code with nothing on the sheet, and the sheet of its TV goes on with it', async () => {
      const ended = access.startAlone(SALA, PC);
      await settle();
      expect(access.asksCode()).toEqual({ tv: SALA, pc: PC });
      expect(access.phase()).toBe('choose');
      access.open(SALA, [PC]);
      expect(access.phase()).toBe('code');
      await tap(true);
      expect(await ended).toBe('put:ok');
      expect(routes.begin).toHaveBeenCalledTimes(1);
      expect(access.asksCode()).toBeNull();
    });

    it('never takes the PC from another TV', async () => {
      onAnotherTv();
      expect(await access.startAlone(SALA, PC)).toBe('begin:tv_not_selected');
      expect(pcs.scan).not.toHaveBeenCalled();
      expect(pcs.select).not.toHaveBeenCalled();
    });

    it('gives its turn to the sheet of another TV', async () => {
      const ended = access.startAlone(QUARTO, PC);
      await settle();
      await start();
      expect(await ended).toBeNull();
      expect(routes.begin.mock.calls).toEqual([
        ['quarto', PC.slug],
        ['sala', PC.slug],
      ]);
      expect(access.phase()).toBe('code');
    });

    it('does not start beside another one', async () => {
      await start();
      expect(await access.startAlone(QUARTO, PC)).toBeUndefined();
      expect(routes.begin).toHaveBeenCalledTimes(1);
    });

    it('shows no code to another account', async () => {
      void access.startAlone(SALA, PC);
      await settle();
      signIn('2');
      expect(access.asksCode()).toBeNull();
    });
  });

  it('asks which PC only when there is more than one', async () => {
    access.open(SALA, [PC, { ...PC, slug: 'pc-quarto', name: 'Outro' }]);
    await settle();
    expect(access.phase()).toBe('choose');
    expect(routes.begin).not.toHaveBeenCalled();
    access.give({ ...PC, slug: 'pc-quarto', name: 'Outro' });
    await settle();
    expect(routes.begin.mock.calls).toEqual([['sala', 'pc-quarto']]);
    expect(access.names().pc).toBe('Outro');
  });

  it('takes a permission the PC already has as done', async () => {
    routes.begin.mockResolvedValue('already_allowed');
    await start();
    expect(access.phase()).toBe('begin:already_allowed');
    expect(access.done()).toBe(true);
    expect(give).not.toHaveBeenCalled();
    expect(store.refreshTvs).toHaveBeenCalledTimes(1);
  });

  it('asks for an update, and for no code, when the PC does not declare that it can take it', async () => {
    routes.begin.mockResolvedValue('unsupported');
    await start();
    expect(access.phase()).toBe('begin:unsupported');
    const shown = accessViews(access.names())['begin:unsupported'];
    expect([shown.title, shown.main]).toEqual(['Atualize o PC', 'close']);
    await tap(true);
    expect(give).not.toHaveBeenCalled();
    expect(routes.put).not.toHaveBeenCalled();
    expect(pcs.scan).not.toHaveBeenCalled();
    expect(access.done()).toBe(false);
  });

  it('keeps the same delivery when the window of the app closed before the end', async () => {
    give
      .mockRejectedValueOnce(nativeError('cancelled'))
      .mockRejectedValueOnce(nativeError('hidden'));
    await start();
    await tap(true);
    expect(access.phase()).toBe('app:cancelled');
    await tap(true);
    expect(access.phase()).toBe('app:hidden');
    await tap(true);
    expect(access.phase()).toBe('put:ok');
    expect(routes.begin).toHaveBeenCalledTimes(1);
    expect(routes.put).toHaveBeenCalledTimes(1);
  });

  it.each([
    'invalid',
    'unknown_tv',
    'unsupported',
    'not_paired',
    'no_identity',
    'code_refused',
    'origin',
    'failed',
  ])('sends nothing when the app says %s', async (code) => {
    give.mockRejectedValue(nativeError(code));
    await start();
    await tap(true);
    expect(access.phase()).toBe(`app:${code}`);
    expect(routes.put).not.toHaveBeenCalled();
    expect(store.refreshTvs).not.toHaveBeenCalled();
  });

  it('takes a code it does not know, and an answer with nothing sealed, as a failure of the phone', async () => {
    give.mockRejectedValueOnce(nativeError('novo'));
    await start();
    await tap(true);
    expect(access.phase()).toBe('app:failed');
    give.mockResolvedValueOnce({} as never);
    access.retry();
    await settle();
    await tap(true);
    expect(access.phase()).toBe('app:failed');
    expect(routes.put).not.toHaveBeenCalled();
  });

  it('ends the wait for the code when the delivery of the PC is over', async () => {
    await start();
    await vi.advanceTimersByTimeAsync(DELIVERY_MS);
    expect(access.phase()).toBe('put:expired');
    await tap(true);
    expect(give).not.toHaveBeenCalled();
  });

  it('never repeats a lost send: only a tap begins again, once', async () => {
    routes.put.mockResolvedValue('unknown');
    await start();
    await tap(true);
    expect(access.phase()).toBe('put:unknown');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(routes.begin).toHaveBeenCalledTimes(1);
    routes.begin.mockResolvedValue('already_allowed');
    access.retry();
    access.retry();
    await settle();
    expect(routes.begin).toHaveBeenCalledTimes(2);
    expect(routes.put).toHaveBeenCalledTimes(1);
    expect(access.done()).toBe(true);
  });

  it('never runs two: a second tap and a second opening follow the first', async () => {
    let answer: (value: unknown) => void = () => undefined;
    routes.put.mockReturnValue(new Promise((done) => (answer = done)));
    await start();
    access.answer(true);
    access.answer(true);
    await settle();
    expect(give).toHaveBeenCalledTimes(1);
    access.leave();
    access.open(SALA, [PC]);
    access.give(PC);
    await settle();
    expect(access.phase()).toBe('sending');
    answer('ok');
    await settle();
    expect(access.phase()).toBe('put:ok');
    expect([routes.begin, give, routes.put].map((call) => call.mock.calls.length)).toEqual([
      1, 1, 1,
    ]);
    expect(store.tell).not.toHaveBeenCalled();
  });

  it('goes no further after the person left before the code', async () => {
    let answer: (value: unknown) => void = () => undefined;
    routes.begin.mockReturnValue(new Promise((done) => (answer = done)));
    await start();
    access.leave();
    answer(OFFER);
    await settle();
    expect(give).not.toHaveBeenCalled();
    expect(routes.put).not.toHaveBeenCalled();
    expect(store.tell).not.toHaveBeenCalled();
  });

  it('sends nothing for another account, nor after the page was left with the window open', async () => {
    let sealed: (value: { sealed: string }) => void = () => undefined;
    give.mockReturnValue(new Promise((done) => (sealed = done)));
    await start();
    await tap(true);
    signIn('2');
    sealed({ sealed: SEALED });
    await settle();
    expect(routes.put).not.toHaveBeenCalled();
  });

  it('tells on the remote how a send ended after the sheet closed', async () => {
    let answer: (value: unknown) => void = () => undefined;
    routes.put.mockReturnValue(new Promise((done) => (answer = done)));
    await start();
    await tap(true);
    access.leave();
    answer('phone_permission_refused');
    await settle();
    expect(store.tell).toHaveBeenCalledTimes(1);
    expect(store.tell.mock.calls[0][0]).toBe('error');
  });

  describe('what is shown belongs to one account and one TV', () => {
    const COZINHA = makeTv('cozinha', { kind: 'samsung', appOnly: true, agentSlug: null });
    const PCS = [
      { ...PC, slug: 'pc-a', name: 'Escritório' },
      { ...PC, slug: 'pc-b', name: 'Outro' },
    ];
    const shown = () => [
      access.phase(),
      access.names(),
      access.found(),
      access.stuck(),
      access.codeUntil(),
    ];
    const NOTHING = ['choose', { pc: '', tv: '' }, [], false, null];
    let answer: (value: unknown) => void;
    /** Another person on the same phone, where this TV is linked too. */
    const changeAccount = () => {
      signIn('2');
      TestBed.inject(PhoneTvs).move('n1', 'sala');
    };
    /** A delivery of the first account whose answer is still to come. */
    const sending = async () => {
      routes.put.mockReturnValueOnce(new Promise((done) => (answer = done)));
      await start();
      await tap(true);
      expect(access.phase()).toBe('sending');
    };

    it('clears everything when the person leaves the account', async () => {
      await start();
      expect(access.phase()).toBe('code');
      TestBed.inject(SessionState).clear();
      expect(shown()).toEqual(NOTHING);
    });

    it('shows nothing of the former account during its delivery, nor at its end', async () => {
      await sending();
      changeAccount();
      expect(shown()).toEqual(NOTHING);
      access.open(SALA, PCS);
      const own = ['choose', { pc: 'Escritório', tv: '' }, [], false, null];
      expect(shown()).toEqual(own);
      answer('phone_permission_refused');
      await settle();
      expect(shown()).toEqual(own);
      expect(store.tell).not.toHaveBeenCalled();
      expect(store.refreshTvs).not.toHaveBeenCalled();
    });

    it('starts the delivery of the new account after the former one ended', async () => {
      await sending();
      changeAccount();
      access.open(SALA, [PC]);
      await settle();
      expect(access.phase()).toBe('finding');
      expect(routes.begin).toHaveBeenCalledTimes(1);
      answer('ok');
      await settle();
      expect(access.phase()).toBe('code');
      expect(routes.begin).toHaveBeenCalledTimes(2);
      await tap(true);
      expect(access.phase()).toBe('put:ok');
      expect(store.refreshTvs).toHaveBeenCalledTimes(1);
    });

    it('a question of the former account does not hold the new one', async () => {
      await start();
      changeAccount();
      access.open(SALA, [PC]);
      await settle();
      expect(access.phase()).toBe('code');
      expect(routes.begin).toHaveBeenCalledTimes(2);
      await tap(true);
      expect(routes.put).toHaveBeenCalledTimes(1);
      expect(access.phase()).toBe('put:ok');
    });

    it('the same account that closes and opens the sheet again still sees its delivery', async () => {
      await sending();
      const before = shown();
      access.leave();
      access.open(SALA, [PC]);
      expect(shown()).toEqual(before);
      answer('tv_standby');
      await settle();
      expect(access.phase()).toBe('put:tv_standby');
      expect(store.tell).not.toHaveBeenCalled();
    });

    it('another TV of the same account starts clean, and the first one is told on the remote', async () => {
      await sending();
      access.leave();
      access.open(COZINHA, PCS);
      const own = ['choose', { pc: 'Escritório', tv: '' }, [], false, null];
      expect(shown()).toEqual(own);
      answer('tv_standby');
      await settle();
      expect(shown()).toEqual(own);
      expect(store.tell).toHaveBeenCalledTimes(1);
      expect(store.tell.mock.calls[0][0]).toBe('error');
    });

    it('goes back to the delivery of the first TV when its sheet opens again', async () => {
      await sending();
      access.leave();
      access.open(COZINHA, [PC]);
      access.leave();
      access.open(SALA, [PC]);
      expect(access.phase()).toBe('sending');
      answer('ok');
      await settle();
      expect(access.phase()).toBe('put:ok');
      // The one of the other TV was given up while it waited.
      expect(routes.begin.mock.calls).toEqual([['sala', 'pc-sala']]);
    });

    it('puts the PC back on its TV out of the sight of another TV', async () => {
      onAnotherTv();
      await start();
      await tap(true);
      routes.put.mockReturnValueOnce(new Promise((done) => (answer = done)));
      await tap(true);
      access.leave();
      access.open(COZINHA, PCS);
      answer('tv_standby');
      await settle();
      expect(driven).toBe('nearby-quarto');
      expect(access.phase()).toBe('choose');
      expect(access.names()).toEqual({ pc: 'Escritório', tv: '' });
    });
  });

  describe('with the PC on another TV', () => {
    beforeEach(onAnotherTv);

    it('asks before the PC leaves the TV it has, then begins again once', async () => {
      await start();
      expect(access.phase()).toBe('move');
      expect(access.names()).toEqual({ pc: 'Notebook', tv: 'Quarto' });
      expect(pcs.select).not.toHaveBeenCalled();
      await tap(true);
      expect(access.phase()).toBe('code');
      await tap(true);
      expect(access.phase()).toBe('put:ok');
      expect(pcs.select.mock.calls).toEqual([['pc-sala', 'nearby-sala']]);
      expect(routes.begin).toHaveBeenCalledTimes(2);
    });

    it('does the same when only the PC could tell that it drives another Samsung', async () => {
      routes.begin.mockResolvedValue({ ...OFFER });
      routes.put.mockResolvedValueOnce('tv_not_selected');
      await start();
      await tap(true);
      expect(access.phase()).toBe('move');
      await tap(true);
      await tap(true);
      expect(access.phase()).toBe('put:ok');
      expect(new Set(pcs.select.mock.calls.map((call) => call[1]))).toEqual(
        new Set(['nearby-sala']),
      );
    });

    it('lets the person say which TV it is when more than one can be it', async () => {
      const cozinha = seen('nearby-cozinha', false, 'Samsung da cozinha');
      const scan = pcs.scan.getMockImplementation()!;
      pcs.scan.mockImplementation(async () => {
        const all = await scan();
        return { ...all, items: [...all.items, cozinha, { ...cozinha, id: 'x', kind: 'roku' }] };
      });
      await start();
      expect(access.phase()).toBe('which');
      expect(access.found().map((tv) => tv.id)).toEqual(['nearby-sala', 'nearby-cozinha']);
      await tap(access.found()[0]);
      expect(access.phase()).toBe('move');
      expect(pcs.select).not.toHaveBeenCalled();
      await tap(true);
      expect(pcs.select.mock.calls).toEqual([['pc-sala', 'nearby-sala']]);
    });

    it('puts the PC back on its TV when the delivery does not work', async () => {
      routes.put.mockResolvedValue('phone_permission_refused');
      await start();
      await tap(true);
      await tap(true);
      expect(access.phase()).toBe('put:phone_permission_refused');
      expect(pcs.select.mock.calls.map((call) => call[1])).toEqual([
        'nearby-sala',
        'nearby-quarto',
      ]);
      expect(driven).toBe('nearby-quarto');
      expect(access.stuck()).toBe(false);
    });

    it('says so when the PC does not go back', async () => {
      routes.put.mockResolvedValue('tv_standby');
      await start();
      await tap(true);
      pcs.select.mockResolvedValue('failed');
      await tap(true);
      expect(access.phase()).toBe('put:tv_standby');
      expect(access.stuck()).toBe(true);
    });

    it('waits for the tap after a lost send, and puts the PC back when the person leaves', async () => {
      routes.put.mockResolvedValue('unknown');
      await start();
      await tap(true);
      await tap(true);
      expect(access.phase()).toBe('put:unknown');
      expect(driven).toBe('nearby-sala');
      access.leave();
      await settle();
      expect(driven).toBe('nearby-quarto');
    });

    it('keeps the PC on the new TV when the next begin says that the permission is there', async () => {
      routes.put.mockResolvedValue('unknown');
      await start();
      await tap(true);
      await tap(true);
      routes.begin.mockResolvedValue('already_allowed');
      access.retry();
      await settle();
      access.leave();
      await settle();
      expect(access.done()).toBe(true);
      expect(driven).toBe('nearby-sala');
    });

    it('puts the PC back when the person leaves with the code still to type', async () => {
      await start();
      await tap(true);
      expect(access.phase()).toBe('code');
      access.leave();
      await settle();
      expect(driven).toBe('nearby-quarto');
      expect(give).not.toHaveBeenCalled();
    });

    it('touches nothing when the person does not want the PC to leave its TV', async () => {
      await start();
      access.leave();
      await settle();
      expect(pcs.select).not.toHaveBeenCalled();
      expect(routes.begin).toHaveBeenCalledTimes(1);
    });

    it('does not take the PC from a TV it could not go back to', async () => {
      pcs.scan.mockResolvedValue({ status: 'ok', items: [seen('nearby-sala')] });
      await start();
      expect(access.phase()).toBe('move:held');
      expect(access.names().tv).toBe('Quarto');
      expect(pcs.select).not.toHaveBeenCalled();
    });

    it('asks without naming a TV when the PC has none', async () => {
      store.tvs.set([SALA]);
      pcs.scan.mockResolvedValue({ status: 'ok', items: [seen('nearby-sala')] });
      await start();
      expect([access.phase(), access.names().tv]).toEqual(['move', '']);
      store.tvs.set([SALA, QUARTO]);
    });

    it.each<[string, () => unknown, string]>([
      ['no TV can be it', async () => ({ status: 'ok', items: [seen('q', true)] }), 'move:absent'],
      ['the PC went off', async () => ({ status: 'offline', items: [] }), 'begin:offline'],
      [
        'a shared PC is in use',
        () => Promise.reject(new HttpErrorResponse({ status: 409 })),
        'move:in_use',
      ],
      [
        'the PC left the account',
        () => Promise.reject(new HttpErrorResponse({ status: 404 })),
        'begin:gone',
      ],
      ['nobody answers', () => Promise.reject(new Error('x')), 'begin:no_answer'],
    ])('ends the search when %s', async (_name, scan, phase) => {
      pcs.scan.mockImplementation(scan as never);
      await start();
      expect(access.phase()).toBe(phase);
      expect(pcs.select).not.toHaveBeenCalled();
    });

    it.each([
      ['not_found', 1],
      ['failed', 2],
    ])('a switch refused with %s ends there, back on its TV', async (status, selects) => {
      pcs.select.mockResolvedValueOnce(status);
      await start();
      await tap(true);
      expect(access.phase()).toBe('move:not_moved');
      expect(pcs.select).toHaveBeenCalledTimes(selects);
      expect(routes.begin).toHaveBeenCalledTimes(1);
    });

    it('does not switch twice when the PC still says it is on another TV', async () => {
      routes.begin.mockResolvedValue('tv_not_selected');
      await start();
      await tap(true);
      expect(access.phase()).toBe('begin:tv_not_selected');
      expect(routes.begin).toHaveBeenCalledTimes(2);
      expect(driven).toBe('nearby-quarto');
    });
  });

  it('leaves the offer, the sealed text and the code out of everything it shows', async () => {
    await start();
    const shown = () =>
      JSON.stringify([access.phase(), access.names(), access.found(), { ...localStorage }]);
    const secrets = [OFFER.publicKey, OFFER.transferId, SEALED];
    expect(secrets.some((secret) => shown().includes(secret))).toBe(false);
    await tap(true);
    expect(secrets.some((secret) => shown().includes(secret))).toBe(false);
  });
});
