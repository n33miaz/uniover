import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { type FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { type FakeTvPlugin, createFakeTvPlugin, nativeError } from './transport/fake-tv-plugin';
import { PhoneTvAccount } from './transport/phone-tv-account';
import { PhoneTvs } from './transport/phone-tvs';
import { TV_LINK_QUESTION } from './transport/tv-link-question';
import { PHONE_PC, TvAddApi } from './tv-add-api';
import { TvAddFlowState } from './tv-add-flow';
import { TvPrefs } from './tv-prefs';
import { TvStore } from './tv-store';

describe('TvAddFlowState in the app', () => {
  let plugin: FakeTvPlugin;
  let http: HttpTestingController;
  let store: FakeTvStore;
  let flow: TvAddFlowState;
  let phones: PhoneTvs;
  const question = vi.fn();
  const lease = vi.fn();
  const prefs = { set: vi.fn(), move: vi.fn() };

  const settle = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  };

  const mount = async (permissions = ['module:tv', 'tv:control'], install = true) => {
    localStorage.clear();
    plugin = createFakeTvPlugin();
    plugin.tellsAccount();
    if (install) plugin.install();
    question.mockReset().mockResolvedValue(null);
    lease.mockReset();
    prefs.set.mockReset();
    store = createFakeTvStore();
    store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('roku', { kind: 'roku' })]);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        TvAddFlowState,
        { provide: TvPrefs, useValue: prefs },
        { provide: TvStore, useValue: store },
        { provide: TvPromptLease, useValue: { hold: lease } },
        { provide: TV_LINK_QUESTION, useValue: question },
        { provide: WAIT_FOR_PAINT, useValue: () => Promise.resolve() },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'ana',
      email: 'ana@example.com',
      displayName: 'Ana',
      role: 'guest',
      permissions,
    });
    http = TestBed.inject(HttpTestingController);
    phones = TestBed.inject(PhoneTvs);
    flow = TestBed.inject(TvAddFlowState);
    const loading = flow.loadPcs();
    await settle();
    http.expectOne('/api/v1/tv/config/agent').flush({ agents: [] });
    await loading;
  };

  const toCode = async () => {
    await flow.scan();
    await flow.choose(flow.found()[0]);
  };

  afterEach(() => {
    http.verify();
    plugin.remove();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('offers this phone first, chosen, even without any PC', async () => {
    await mount();
    expect(flow.pcs()?.map((pc) => pc.slug)).toEqual([PHONE_PC]);
    expect(flow.pc()?.name).toBe('Este celular');
    expect(flow.pcChoosable(flow.pc()!)).toBe(true);
  });

  it('keeps this phone first with a PC that is on, and offers the PC as the other way', async () => {
    await mount();
    const pc = { slug: 'pc-ana', name: 'pc-da-ana', online: true, tvId: 'casa' };
    const loading = flow.loadPcs();
    await settle();
    http.expectOne('/api/v1/tv/config/agent').flush({ agents: [pc] });
    await loading;
    expect(flow.pc()?.slug).toBe(PHONE_PC);
    expect(flow.otherWay()).toEqual(pc);
  });

  it('offers only the PCs in a browser and in an app without the plugin', async () => {
    await mount(undefined, false);
    expect(flow.pcs()).toEqual([]);
  });

  it('searches and pairs from the phone, with no request to the server', async () => {
    await mount();
    await flow.scan();
    expect(flow.step()).toBe('found');
    expect(flow.found()).toEqual([{ id: 'f1', kind: 'android', name: 'Sala', controlled: false }]);
    await flow.choose(flow.found()[0]);
    expect(plugin.pairStart).toHaveBeenCalledWith({ id: 'f1' });
    expect(flow.phase()).toBe('code');
    flow.typeCode('a3f09c');
    await flow.pair(true);
    expect(plugin.pairFinish).toHaveBeenCalledWith({ id: 'f1', code: 'A3F09C', retry: true });
    expect(flow.step()).toBe('done');
    expect(flow.code()).toBe('');
    expect(phones.find('phone:n1')).not.toBeNull();
    expect(lease).not.toHaveBeenCalled();
  });

  describe('while the phone still searches', () => {
    const sala = { id: 'f1', family: 'android', name: 'Sala' };
    const quarto = { id: 'f2', family: 'samsung', name: 'Quarto' };
    const ids = () => flow.found().map((tv) => tv.id);
    /** The app tells a TV before it answers the search. */
    const tell = (tv: object) => {
      for (const [name, listener] of plugin.addListener.mock.calls) {
        if (name === 'tvFound') listener(tv as never);
      }
    };
    let answer!: (found: { tvs: object[] }) => void;
    let refuse!: (error: Error) => void;
    const searching = async () => {
      await mount();
      plugin.discover.mockReturnValue(
        new Promise((done, no) => {
          answer = done as typeof answer;
          refuse = no;
        }),
      );
      void flow.scan();
      await settle();
    };

    it('shows the first TV at once and the next ones after it', async () => {
      await searching();
      expect(flow.step()).toBe('scan');
      tell(sala);
      expect(flow.step()).toBe('found');
      expect(ids()).toEqual(['f1']);
      tell(quarto);
      expect(ids()).toEqual(['f1', 'f2']);
      answer({ tvs: [sala, quarto, { ...sala, id: 'f3' }] });
      await settle();
      expect(ids()).toEqual(['f1', 'f2', 'f3']);
      expect(flow.scanStatus()).toBe('ok');
    });

    it('gives a TV its name in its place when it comes later', async () => {
      await searching();
      tell({ ...sala, name: null });
      tell(quarto);
      tell(sala);
      expect(flow.found().map((tv) => tv.name)).toEqual(['Sala', 'Quarto']);
    });

    it('does not show a TV this phone already paired, nor a family it does not know', async () => {
      await searching();
      plugin.has('n1');
      await phones.keep({ ...sala, id: 'n1' }, null);
      tell({ ...sala, id: 'n1' });
      tell({ ...sala, family: 'other' });
      expect(flow.step()).toBe('scan');
      answer({ tvs: [{ ...sala, id: 'n1' }] });
      await settle();
      expect(flow.allConnected()).toBe(true);
    });

    it('says that there is none only at the end', async () => {
      await searching();
      expect(flow.step()).toBe('scan');
      answer({ tvs: [] });
      await settle();
      expect(flow.step()).toBe('found');
      expect(ids()).toEqual([]);
    });

    it('pairs with a TV chosen before the end, and the answer changes nothing', async () => {
      await searching();
      tell(sala);
      await flow.choose(flow.found()[0]);
      expect(plugin.pairStart).toHaveBeenCalledExactlyOnceWith({ id: 'f1' });
      expect(flow.phase()).toBe('code');
      tell(quarto);
      answer({ tvs: [sala, quarto] });
      await settle();
      expect(flow.phase()).toBe('code');
      expect(ids()).toEqual(['f1']);
      flow.typeCode('A3F09C');
      await flow.pair(true);
      expect(flow.step()).toBe('done');
    });

    it('keeps the TVs on the screen when the search fails after them', async () => {
      await searching();
      tell(sala);
      refuse(nativeError('cancelled'));
      await settle();
      expect(flow.step()).toBe('found');
      expect(ids()).toEqual(['f1']);
    });

    it('does not ask for another search while this one runs', async () => {
      await searching();
      tell(sala);
      await flow.use(flow.pc()!);
      expect(plugin.discover).toHaveBeenCalledTimes(1);
      expect(ids()).toEqual(['f1']);
    });

    it('shows nothing more after the page is left', async () => {
      await searching();
      flow.ngOnDestroy();
      tell(sala);
      expect(ids()).toEqual([]);
      expect(flow.step()).toBe('scan');
    });
  });

  describe('a TV this phone already paired', () => {
    const near = { id: 'f1', family: 'android', name: 'Sala' };
    const paired = async (tvId: string | null) => {
      await mount();
      plugin.has('n1');
      await phones.keep({ id: 'n1', family: 'android', name: 'Sala' }, tvId);
      plugin.discover.mockResolvedValue({ tvs: [{ ...near, id: 'n1' }, near] });
    };

    it.each([
      ['only of the phone', null],
      ['of the account', 'casa'],
    ])('leaves the list when the search tells it is that one: %s', async (_, tvId) => {
      await paired(tvId);
      await flow.scan();
      expect(flow.found().map((tv) => tv.id)).toEqual(['f1']);
    });

    it('stays when it forgot the phone', async () => {
      await paired(null);
      plugin.state('n1', { reachable: false, needsPairing: true });
      await flow.scan();
      expect(flow.found().map((tv) => tv.id)).toEqual(['n1', 'f1']);
    });

    it('stays when only the name is the same', async () => {
      await paired('casa');
      plugin.discover.mockResolvedValue({ tvs: [near] });
      await flow.scan();
      expect(flow.found().map((tv) => tv.id)).toEqual(['f1']);
      expect(flow.allConnected()).toBe(false);
    });
  });

  it('says that the TV is saved in the account, when the app can do it', async () => {
    await mount();
    expect(flow.savesInAccount()).toBe(true);
    flow.pc.set({ slug: 'pc-casa', name: 'PC', online: true });
    expect(flow.savesInAccount()).toBe(false);
  });

  it.each([
    ['wrong_code', 'code'],
    ['pair_closed', 'code'],
    ['unreachable', 'unreachable'],
    ['rate_limited', 'wait'],
  ])('says why the code did not pair: %s', async (code, failure) => {
    await mount();
    await toCode();
    plugin.pairFinish.mockRejectedValue(nativeError(code));
    flow.typeCode('A3F09C');
    await flow.pair(true);
    expect(flow.phase()).toBe('failed');
    expect(flow.failure()).toBe(failure);
    expect(phones.any()).toBe(false);
  });

  describe('a mistyped code', () => {
    const mistype = async () => {
      plugin.pairFinish.mockRejectedValueOnce(nativeError('code_mismatch'));
      flow.typeCode('000000');
      await flow.pair(true);
    };

    it('stays on the code, empty, and takes the right one without asking the TV for another', async () => {
      await mount();
      await toCode();
      expect(flow.mistyped()).toBe(false);
      await mistype();
      expect(flow.phase()).toBe('code');
      expect(flow.code()).toBe('');
      expect(flow.mistyped()).toBe(true);
      flow.typeCode('A3F09C');
      await flow.pair(true);
      expect(flow.step()).toBe('done');
      expect(plugin.pairStart).toHaveBeenCalledTimes(1);
      expect(plugin.pairFinish).toHaveBeenCalledTimes(2);
      expect(plugin.pairCancel).not.toHaveBeenCalled();
    });

    it('does not give the code more time', async () => {
      await mount();
      vi.useFakeTimers();
      await toCode();
      await vi.advanceTimersByTimeAsync(flow.codeMs - 1_000);
      await mistype();
      await vi.advanceTimersByTimeAsync(999);
      expect(flow.phase()).toBe('code');
      await vi.advanceTimersByTimeAsync(1);
      expect(flow.failure()).toBe('code');
      expect(flow.phase()).toBe('failed');
      expect(plugin.pairCancel).toHaveBeenCalledWith({ id: 'f1' });
    });

    it('is forgotten when the TV shows another code', async () => {
      await mount();
      await toCode();
      await mistype();
      plugin.pairFinish.mockRejectedValueOnce(nativeError('wrong_code'));
      flow.typeCode('000000');
      await flow.pair(true);
      expect(flow.failure()).toBe('code');
      await flow.accept();
      expect(flow.phase()).toBe('code');
      expect(flow.mistyped()).toBe(false);
    });

    it('takes the code off the TV when the person leaves before the phone answers', async () => {
      await mount();
      await toCode();
      plugin.pairFinish.mockReturnValue(new Promise(() => undefined));
      flow.typeCode('000000');
      void flow.pair(true);
      flow.back();
      expect(plugin.pairCancel).toHaveBeenCalledWith({ id: 'f1' });
    });

    it('takes the code off the TV when the person leaves', async () => {
      await mount();
      await toCode();
      await mistype();
      flow.ngOnDestroy();
      expect(plugin.pairCancel).toHaveBeenCalledWith({ id: 'f1' });
    });
  });

  it('gives up the pairing when the person goes back with the code on the TV', async () => {
    await mount();
    await toCode();
    flow.back();
    expect(plugin.pairCancel).toHaveBeenCalledWith({ id: 'f1' });
    expect(flow.step()).toBe('found');
  });

  it('gives up the pairing when the TV never answers the phone', async () => {
    await mount();
    await flow.scan();
    flow.waitMs = 10;
    plugin.pairStart.mockReturnValue(new Promise(() => undefined));
    await flow.choose(flow.found()[0]);
    expect(flow.failure()).toBe('timeout');
    expect(plugin.pairCancel).toHaveBeenCalledWith({ id: 'f1' });
  });

  it('does not keep a TV that accepts the code after the person went back', async () => {
    await mount();
    await toCode();
    let accept!: (answer: unknown) => void;
    plugin.pairFinish.mockReturnValue(new Promise((done) => (accept = done)));
    flow.typeCode('A3F09C');
    const pairing = flow.pair(true);
    flow.back();
    accept({ tv: { id: 'n1', family: 'android', name: 'Sala' } });
    await pairing;
    expect(flow.step()).toBe('found');
    expect(phones.any()).toBe(false);
  });

  it('waits for "Allow" on the TV', async () => {
    await mount();
    plugin.discover.mockResolvedValue({ tvs: [{ id: 'f1', family: 'samsung', name: 'Quarto' }] });
    plugin.pairStart.mockResolvedValue({ method: 'allow' });
    await flow.scan();
    void flow.choose(flow.found()[0]);
    await settle();
    expect(flow.phase()).toBe('waiting');
    expect(flow.canConfirm()).toBe(false);
    plugin.pairing({
      id: 'f1',
      phase: 'done',
      tv: { id: 'n1', family: 'android', name: 'Quarto' },
    });
    await settle();
    expect(flow.step()).toBe('done');
    flow.ngOnDestroy();
  });

  it('says the question on the TV expired', async () => {
    await mount();
    plugin.discover.mockResolvedValue({ tvs: [{ id: 'f1', family: 'samsung', name: 'Quarto' }] });
    plugin.pairStart.mockResolvedValue({ method: 'allow' });
    await flow.scan();
    void flow.choose(flow.found()[0]);
    await settle();
    plugin.pairing({ id: 'f1', phase: 'failed', error: 'pair_closed' });
    await settle();
    expect(flow.phase()).toBe('expired');
  });

  it('does not let who cannot control the TV pair a phone with it', async () => {
    await mount(['module:tv', 'tv:launch']);
    await flow.scan();
    await flow.choose(flow.found()[0]);
    expect(flow.failure()).toBe('permission');
    expect(plugin.pairStart).not.toHaveBeenCalled();
  });

  it('waits its turn when the last search was just now', async () => {
    await mount();
    vi.useFakeTimers();
    plugin.discover.mockRejectedValueOnce(nativeError('rate_limited'));
    const scanning = flow.scan();
    await vi.advanceTimersByTimeAsync(2_000);
    await scanning;
    expect(plugin.discover).toHaveBeenCalledTimes(2);
    expect(flow.step()).toBe('found');
  });

  describe('at the end', () => {
    const paired = async () => {
      await mount();
      await toCode();
      flow.typeCode('A3F09C');
      await flow.pair(true);
      store.refreshTvs.mockImplementation(async () => {
        store.tvs.update((list) => [...(list ?? []), ...phones.deviceTvs()]);
      });
    };

    it('asks which TV of the account it is, and only offers those it can be', async () => {
      await paired();
      question.mockResolvedValue('casa');
      flow.nickname.set('Sala nova');
      expect(await flow.finish()).toBe(true);
      expect(question.mock.calls[0][0].map((tv: { id: string }) => tv.id)).toEqual(['casa']);
      expect(phones.find('casa')?.nativeId).toBe('n1');
      expect(phones.deviceTvs()).toEqual([]);
      expect(store.selectTv).toHaveBeenCalledWith('casa');
      expect(prefs.set).toHaveBeenCalledWith({ name: 'Sala nova' });
    });

    it('does not ask again about a TV paired again, which stays the one it was', async () => {
      await paired();
      question.mockResolvedValue('casa');
      await flow.finish();
      store.selectTv.mockClear();
      store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('quarto')]);
      await toCode();
      flow.typeCode('A3F09C');
      await flow.pair(true);
      expect(await flow.finish()).toBe(true);
      expect(question).toHaveBeenCalledTimes(1);
      expect(store.selectTv).toHaveBeenCalledWith('casa');
    });

    it('keeps it as a TV of this phone when it is none of them', async () => {
      await paired();
      expect(await flow.finish()).toBe(true);
      expect(store.selectTv).toHaveBeenCalledWith('phone:n1');
      expect(phones.deviceTvs()).toHaveLength(1);
    });

    it('does not ask about a TV the server tells by its hash', async () => {
      await paired();
      const own = { appOnly: true, agentSlug: null, isOwner: true };
      store.tvs.set([makeTv('sala', own)]);
      await flow.finish();
      expect(question).not.toHaveBeenCalled();
      expect(store.selectTv).toHaveBeenCalledWith('phone:n1');
    });

    it('asks about a TV shared with the account, which its hash does not tell', async () => {
      await paired();
      const shared = { appOnly: true, agentSlug: null, isOwner: false };
      store.tvs.set([makeTv('sala', shared)]);
      question.mockResolvedValue('sala');
      await flow.finish();
      expect(question).toHaveBeenCalledTimes(1);
      expect(phones.linkedTo('n1')).toBe('sala');
    });

    it('enters the account only after the person says which TV it is', async () => {
      await paired();
      const account = TestBed.inject(PhoneTvAccount);
      const register = vi.spyOn(TestBed.inject(TvAddApi), 'register');
      await account.register();
      expect(register).not.toHaveBeenCalled();
      register.mockResolvedValue({
        outcome: 'added',
        tv: makeTv('sala', { appOnly: true, agentSlug: null }),
      });
      store.refreshTvs.mockImplementation(async () => {
        await account.register();
        store.tvs.set([makeTv('sala', { appOnly: true, agentSlug: null })]);
      });
      flow.nickname.set('Sala nova');
      expect(await flow.finish()).toBe(true);
      expect(register).toHaveBeenCalledTimes(1);
      expect(store.selectTv).toHaveBeenLastCalledWith('sala');
      expect(prefs.set).toHaveBeenCalledWith({ name: 'Sala nova' });
    });

    it('leaving before the end lets it enter the account later', async () => {
      await paired();
      const register = vi
        .spyOn(TestBed.inject(TvAddApi), 'register')
        .mockResolvedValue({ outcome: 'later' });
      flow.ngOnDestroy();
      await TestBed.inject(PhoneTvAccount).register();
      expect(register).toHaveBeenCalledTimes(1);
    });

    it('leaving before the end reads the list again, which puts it in the account', async () => {
      await paired();
      store.refreshTvs.mockClear();
      flow.ngOnDestroy();
      expect(store.refreshTvs).toHaveBeenCalledTimes(1);
    });

    it('asks nothing when the account has no TV it could be', async () => {
      await paired();
      store.tvs.set([makeTv('roku', { kind: 'roku' })]);
      await flow.finish();
      expect(question).not.toHaveBeenCalled();
    });
  });

  describe('a TV that accepts too late', () => {
    const tv = { id: 'n1', family: 'android', name: 'Sala' };
    const done = () => plugin.pairing({ id: 'f1', phase: 'done', tv });
    let answer!: (value: unknown) => void;
    const pending = (method: 'pairStart' | 'pairFinish') =>
      plugin[method].mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const leave = (how: string) => (how === 'leaving' ? flow.ngOnDestroy() : flow.back());
    /** A TV that only asks on its screen, waiting for the person. */
    const toAllow = async () => {
      plugin.pairStart.mockResolvedValue({ method: 'allow' });
      await flow.scan();
      void flow.choose(flow.found()[0]);
      await settle();
    };
    const sendCode = async () => {
      await toCode();
      pending('pairFinish');
      flow.typeCode('a3f09c');
      return { sent: flow.pair(true) };
    };
    const forgotten = async () => {
      await settle();
      expect(plugin.forget).toHaveBeenCalledWith({ id: 'n1' });
      expect(phones.linked()).toEqual({});
    };

    beforeEach(() => vi.useFakeTimers());

    it.each(['leaving', 'going back'])('is forgotten when it allows after %s', async (how) => {
      await mount();
      await toAllow();
      expect(flow.phase()).toBe('waiting');
      leave(how);
      done();
      await forgotten();
    });

    it.each(['leaving', 'going back'])(
      'is forgotten when it was asked and %s came before the answer',
      async (how) => {
        await mount();
        pending('pairStart');
        await flow.scan();
        void flow.choose(flow.found()[0]);
        await settle();
        leave(how);
        answer({ method: 'allow' });
        done();
        await forgotten();
      },
    );

    it('is forgotten when it allows after the question timed out', async () => {
      await mount();
      pending('pairStart');
      await flow.scan();
      void flow.choose(flow.found()[0]);
      await vi.advanceTimersByTimeAsync(flow.waitMs);
      expect(flow.failure()).toBe('timeout');
      done();
      await forgotten();
    });

    it('is forgotten when it allows after the countdown and the person left', async () => {
      await mount();
      await toAllow();
      await vi.advanceTimersByTimeAsync(flow.allowSeconds * 1000);
      expect(flow.phase()).toBe('expired');
      flow.ngOnDestroy();
      done();
      await forgotten();
    });

    it.each(['leaving', 'going back'])(
      'is forgotten when the code is answered after %s',
      async (how) => {
        await mount();
        const { sent } = await sendCode();
        leave(how);
        answer({ tv });
        await sent;
        await forgotten();
      },
    );

    it('is forgotten when the code is answered after the step gave up', async () => {
      await mount();
      const { sent } = await sendCode();
      await vi.advanceTimersByTimeAsync(flow.waitMs);
      await sent;
      expect(flow.failure()).toBe('timeout');
      answer({ tv });
      await forgotten();
    });

    it.each(['code', 'allow'])('keeps the TV saved before (%s)', async (method) => {
      await mount();
      plugin.has('n1');
      await phones.keep(tv, 'casa');
      if (method === 'code') {
        const { sent } = await sendCode();
        flow.ngOnDestroy();
        answer({ tv });
        await sent;
      } else {
        await toAllow();
        flow.ngOnDestroy();
        done();
      }
      await settle();
      expect(plugin.forget).not.toHaveBeenCalled();
      expect(phones.linked()).toEqual({ n1: 'casa' });
    });

    it.each(['refused', 'refused_at_once', 'no_answer', 'unreachable', 'failed'])(
      'keeps the TV saved before when a new acceptance ends with %s',
      async (error) => {
        await mount();
        plugin.has('n1');
        await phones.keep(tv, 'casa');
        await toAllow();
        plugin.pairing({ id: 'f1', phase: 'failed', error });
        await settle();
        flow.ngOnDestroy();
        await settle();
        expect(plugin.forget).not.toHaveBeenCalled();
        expect(phones.linked()).toEqual({ n1: 'casa' });
      },
    );
  });
});
