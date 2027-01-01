import { HttpErrorResponse } from '@angular/common/http';
import { makeTv } from '../tv-test-kit';
import { AddFoundTv } from './tv-add-api';
import {
  AddFlowHarness,
  ANDROID,
  OTHER,
  SAMSUNG,
  mountAddFlow,
  settle,
} from './tv-add-flow-test-kit';

describe('TvAddFlowState with requests still on their way', () => {
  let api: AddFlowHarness['api'];
  let permission: AddFlowHarness['permission'];
  let store: AddFlowHarness['store'];
  let flow: AddFlowHarness['flow'];
  let pollTimes: AddFlowHarness['pollTimes'];
  let pick: AddFlowHarness['pick'];
  let acceptAll: AddFlowHarness['acceptAll'];
  let toAccept: AddFlowHarness['toAccept'];

  const mount = async (found?: AddFoundTv[]) => {
    ({ api, permission, store, flow, pollTimes, pick, acceptAll, toAccept } =
      await mountAddFlow(found));
  };

  it('sends one create for a double tap and keeps the TV on screen', async () => {
    await mount();
    await flow.scan();
    let resolve!: (value: unknown) => void;
    api.create.mockReturnValue(new Promise((done) => (resolve = done)));
    void flow.choose(SAMSUNG);
    void flow.choose(SAMSUNG);
    expect(api.create).toHaveBeenCalledTimes(1);
    resolve({ id: 'nova' });
    await settle();
    expect(flow.phase()).not.toBe('failed');
  });

  it('ignores a create that answers after the person went back and chose another PC', async () => {
    await mount();
    await flow.scan();
    let resolve!: (value: unknown) => void;
    api.create.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    void flow.choose(SAMSUNG);
    flow.back();
    await flow.use({ slug: 'pc-quarto', name: 'pc-do-quarto', online: true });
    api.create.mockResolvedValue({ id: 'outra' });
    void flow.choose(SAMSUNG);
    await settle();
    resolve({ id: 'antiga' });
    await settle();
    store.refreshTvs.mockImplementation(async () => {
      store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('outra')]);
    });
    await flow.finish();
    expect(store.selectTv).toHaveBeenCalledWith('outra');
  });

  it('searches by another PC on the way back from a refused one, never by it', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    api.scan.mockClear();
    flow.back();
    expect(flow.step()).toBe('scan');
    await settle();
    expect(flow.step()).toBe('found');
    expect(api.scan).toHaveBeenCalledExactlyOnceWith('agente-casa');
    await flow.use({ slug: 'pc-casa', name: 'pc-de-casa-2', online: true });
    expect(api.scan).toHaveBeenCalledTimes(1);
    expect(flow.pc()?.slug).toBe('agente-casa');
  });

  /** Accepts on `pc-casa`, leaves before the create answers and returns the late refusal. */
  const leaveBeforeRefusal = async () => {
    await mount();
    await flow.scan();
    let reject!: (error: unknown) => void;
    api.create.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
    void flow.choose(SAMSUNG);
    flow.back();
    return async () => {
      reject(new HttpErrorResponse({ status: 409 }));
      await settle();
    };
  };

  it.each(['found', 'scan', 'swap'] as const)(
    'searches by another PC when this one is refused after the person went back to the %s step',
    async (at) => {
      const refuse = await leaveBeforeRefusal();
      if (at === 'swap') await flow.choose(OTHER);
      if (at === 'scan') {
        api.scan.mockReturnValueOnce(new Promise(() => undefined));
        void flow.scan();
      }
      expect(flow.step()).toBe(at);
      api.scan.mockClear();
      await refuse();
      expect(flow.step()).toBe('found');
      expect(flow.pc()?.slug).toBe('agente-casa');
      expect(api.scan).toHaveBeenCalledExactlyOnceWith('agente-casa');
      await flow.use({ slug: 'pc-casa', name: 'pc-de-casa-2', online: true });
      expect(api.scan).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the other PC chosen when an abandoned creation is refused', async () => {
    const refuse = await leaveBeforeRefusal();
    await flow.use({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    await refuse();
    expect(flow.step()).toBe('found');
    expect(flow.pc()?.slug).toBe('agente-casa');
    expect(flow.pcChoosable({ slug: 'pc-casa', name: 'pc-de-casa-2', online: true })).toBe(false);
  });

  it('reconnects the TV the list shows by the time the creation is refused', async () => {
    const refuse = await leaveBeforeRefusal();
    store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('sua', { agentSlug: 'pc-casa' })]);
    await refuse();
    permission.ask.mockClear();
    api.permissionNeeded.mockResolvedValue(false);
    await pick();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(permission.ask).not.toHaveBeenCalled();
    expect(flow.step()).toBe('done');
  });

  it.each(['before', 'after'] as const)(
    'reuses the TV still being created when accepting again %s it answers',
    async (when) => {
      await mount();
      await flow.scan();
      let resolve!: (value: unknown) => void;
      api.create.mockReturnValueOnce(new Promise((done) => (resolve = done)));
      void pick();
      flow.back();
      if (when === 'after') {
        resolve({ id: 'nova' });
        await settle();
      }
      void pick();
      resolve({ id: 'nova' });
      await settle();
      expect(api.create).toHaveBeenCalledTimes(1);
      expect(permission.ask).toHaveBeenCalledExactlyOnceWith('nova');
      expect(flow.step()).toBe('done');
    },
  );

  it('still asks for the code when the list already shows the TV created before going back', async () => {
    await mount([ANDROID]);
    await flow.scan();
    let resolve!: (value: unknown) => void;
    api.create.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    void pick();
    flow.back();
    resolve({ id: 'nova' });
    await settle();
    store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('nova', { agentSlug: 'pc-casa' })]);
    await pick();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(flow.phase()).toBe('code');
    expect(api.pair).toHaveBeenCalledWith('nova', undefined);
  });

  it('creates again after an abandoned creation fails', async () => {
    await mount();
    await flow.scan();
    let reject!: (error: unknown) => void;
    api.create.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
    void pick();
    flow.back();
    reject(new HttpErrorResponse({ status: 500 }));
    await settle();
    await pick();
    expect(api.create).toHaveBeenCalledTimes(2);
    expect(flow.step()).toBe('done');
  });

  it('shows the failure of a creation still on its way to the attempt that waits for it', async () => {
    await mount();
    await flow.scan();
    let reject!: (error: unknown) => void;
    api.create.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
    void pick();
    flow.back();
    void pick();
    reject(new HttpErrorResponse({ status: 500 }));
    await settle();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(flow.failure()).toBe('failed');
    await pick();
    expect(api.create).toHaveBeenCalledTimes(2);
  });

  it('cancels an Android code request that is still on its way when the person goes back', async () => {
    await mount([ANDROID]);
    api.pair.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    expect(flow.phase()).toBe('asking');
    flow.back();
    expect(api.cancelPair).toHaveBeenCalledWith('nova');
  });

  it('clears the typed code when the person goes back or leaves', async () => {
    await mount([ANDROID]);
    await toAccept();
    flow.typeCode('A3F09C');
    flow.back();
    expect(flow.code()).toBe('');
  });

  it('keeps the typed code when an abandoned code request answers late', async () => {
    await mount([ANDROID]);
    let resolve!: (value: unknown) => void;
    api.pair.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    await toAccept(); // o pedido já saiu (depois do texto e do aval) quando a pessoa volta
    flow.back();
    await pick();
    flow.typeCode('A3F09C');
    resolve(undefined);
    await settle();
    expect(flow.code()).toBe('A3F09C');
    expect(flow.phase()).toBe('code');
  });

  it('sends one code request for a double tap', async () => {
    await mount([ANDROID]);
    let resolve!: (value: unknown) => void;
    api.pair.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    api.pair.mockRejectedValue(new HttpErrorResponse({ status: 429 }));
    await flow.scan();
    void flow.choose(ANDROID);
    void flow.choose(ANDROID);
    await settle();
    resolve(undefined);
    await settle();
    expect(api.pair).toHaveBeenCalledTimes(1);
    expect(flow.phase()).toBe('code');
  });

  it('sends one scan for a double tap', async () => {
    await mount();
    let resolve!: (value: unknown) => void;
    api.scan.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    api.scan.mockResolvedValue({ status: 'busy', items: [] });
    void flow.scan();
    void flow.scan();
    resolve({ status: 'ok', items: [SAMSUNG] });
    await settle();
    expect(api.scan).toHaveBeenCalledTimes(1);
    expect(flow.step()).toBe('found');
  });

  it('sends one prompt request for a double tap on try again', async () => {
    await mount();
    pollTimes(3);
    await acceptAll();
    expect(flow.phase()).toBe('expired');
    permission.ask.mockClear();
    permission.ask.mockReturnValue(new Promise(() => undefined));
    void flow.askAllow();
    void flow.askAllow();
    await settle();
    expect(permission.ask).toHaveBeenCalledTimes(1);
    flow.ngOnDestroy();
  });

  it('scans again by the same way when the scan never answered', async () => {
    await mount();
    api.scan.mockReturnValueOnce(new Promise(() => undefined));
    void flow.scan();
    await flow.use(flow.pc()!);
    expect(api.scan).toHaveBeenCalledTimes(2);
    expect(flow.step()).toBe('found');
  });
});
