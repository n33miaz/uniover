import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { SessionState } from '../../../core/session/session-state';
import { HomeStatus, HomeStatusPort } from '../../../core/status/home-status.port';
import { TvApi } from '../data/tv-api';
import { TvStatus, TvStore, unsupportedKeyMessage } from '../data/tv-store';
import { TvPcOpen } from '../data/tv-pc-open';
import { TvSelection } from '../data/tv-selection';
import { TvLivreApi } from '../livre/data/livre-api';
import type { TvSummary } from '../data/tv-types';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { TvHomeCard } from './tv-home-card';

const CONTROL = ['module:tv', 'tv:control', 'tv:power'];

describe('TvHomeCard', () => {
  let store: FakeTvStore;
  const online = signal(true);
  const sleep = vi.fn<() => Promise<void>>();
  /** Every name of the API that somebody called: none while the card is not in front. */
  let asked: string[];
  const api = () =>
    new Proxy(
      {},
      {
        get: (_, name) =>
          typeof name !== 'string' || name === 'then' || name === 'ngOnDestroy'
            ? undefined
            : () => {
                asked.push(name);
                return Promise.resolve(null);
              },
      },
    );
  const slow = signal(false);
  const home = signal<HomeStatus>({} as HomeStatus);

  const signIn = (role: 'owner' | 'guest', permissions: string[]) =>
    TestBed.inject(SessionState).setUser({
      id: 'conta',
      email: 'pessoa@exemplo.com',
      displayName: 'Pessoa',
      role,
      permissions,
    });

  /** The list is in the store and, for the names, in the selection. */
  const list = (tvs: TvSummary[]) => {
    store.tvs.set(tvs);
    TestBed.inject(TvSelection).setTvs(tvs);
  };

  beforeEach(() => {
    localStorage.clear();
    online.set(true);
    slow.set(false);
    home.set({
      userName: null,
      agent: 'online',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: true,
    });
    store = createFakeTvStore();
    asked = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        { provide: TvApi, useFactory: api },
        { provide: TvLivreApi, useValue: { sleep } },
        { provide: HomeStatusPort, useValue: { status: home, loading: signal(false) } },
        { provide: ConnectivityService, useValue: { online, serverState: signal('ok') } },
        { provide: SlowCommandWatch, useValue: { isSlow: () => slow() } },
      ],
    });
    signIn('guest', CONTROL);
    list([makeTv('a', { name: 'Sala', standardName: 'Sala' })]);
  });
  afterEach(() => localStorage.clear());

  async function render(current = true) {
    const fixture = TestBed.createComponent(TvHomeCard);
    fixture.componentRef.setInput('current', current);
    const settled = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settled();
    const el = fixture.nativeElement as HTMLElement;
    const labelOf = (button: Element) =>
      button.getAttribute('aria-label') ??
      Array.from(button.querySelectorAll('.name, .title, .does'))
        .map((part) => part.textContent?.trim())
        .join('');
    return {
      el,
      fixture,
      settled,
      view: () => el.querySelector<HTMLElement>('.box')!.dataset['view'],
      buttons: () => Array.from(el.querySelectorAll('.box button')).map(labelOf),
      button: (label: string) =>
        Array.from(el.querySelectorAll<HTMLButtonElement>('.box button')).find(
          (item) => labelOf(item) === label,
        )!,
      line: () => el.querySelector('.line')?.textContent?.trim(),
      title: () => el.querySelector('.title')?.textContent?.trim(),
      calm: () => el.querySelector('.calm p')?.textContent?.trim(),
    };
  }

  const KEYS = ['Desligar a TV', 'Diminuir o volume', 'Aumentar o volume', 'Mudo', 'Início da TV'];

  it('names the TV and sends the keys of the remote', async () => {
    const card = await render();
    expect(card.title()).toBe('Sala');
    expect(card.line()).toBe('Conectada');
    expect(card.buttons()).toEqual(KEYS);
    expect(card.el.querySelector('.level')?.getAttribute('aria-label')).toBe('Volume 22');
    for (const label of KEYS.slice(1)) card.button(label).click();
    expect(store.sendKey.mock.calls.map(([key]) => key)).toEqual([
      'VOLUME_DOWN',
      'VOLUME_UP',
      'MUTE',
      'HOME',
    ]);
    await card.settled();
    expect(card.button('Mudo').getAttribute('aria-pressed')).toBe('true');
  });

  it('a volume key that is held repeats as in the remote', async () => {
    const card = await render();
    vi.useFakeTimers();
    try {
      const press = (type: string) =>
        card
          .button('Aumentar o volume')
          .dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'touch' }));
      press('pointerdown');
      await vi.advanceTimersByTimeAsync(1_000);
      press('pointerup');
      const sent = store.sendKey.mock.calls.length;
      expect(sent).toBeGreaterThan(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.sendKey.mock.calls.length).toBe(sent);
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows the TV only while its card is the one in front', async () => {
    const card = await render(false);
    expect(store.start).not.toHaveBeenCalled();
    card.fixture.componentRef.setInput('current', true);
    await card.settled();
    expect(store.start).toHaveBeenCalledTimes(1);
    card.fixture.componentRef.setInput('current', false);
    await card.settled();
    expect(store.release).toHaveBeenCalledTimes(1);
    card.fixture.destroy();
    expect(store.release).toHaveBeenCalledTimes(1);
  });

  it('keeps no key repeating, and sends none, once another card is in front', async () => {
    const card = await render();
    vi.useFakeTimers();
    try {
      const volume = card.button('Aumentar o volume');
      volume.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'touch' }));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.sendKey).toHaveBeenCalled();
      card.fixture.componentRef.setInput('current', false);
      card.fixture.detectChanges();
      const sent = store.sendKey.mock.calls.length;
      // The finger stays down: an inert card gets no `pointerup`.
      await vi.advanceTimersByTimeAsync(2_000);
      expect(store.sendKey.mock.calls.length).toBe(sent);
      volume.click();
      card.button('Mudo').click();
      expect(store.sendKey.mock.calls.length).toBe(sent);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each<'owner' | 'guest'>(['guest', 'owner'])(
    'asks the server for nothing until its card is in front (%s)',
    async (role) => {
      signIn(role, CONTROL);
      const card = await render(false);
      list([makeTv('a', { name: 'Sala', standardName: 'Sala' })]);
      await card.settled();
      expect(asked).toEqual([]);
      card.fixture.componentRef.setInput('current', true);
      await card.settled();
      expect(asked).toContain('layout');
      card.fixture.componentRef.setInput('current', false);
      await card.settled();
      asked.length = 0;
      list([makeTv('a', { name: 'Sala', standardName: 'Sala' })]);
      await card.settled();
      expect(asked).toEqual([]);
    },
  );

  it('lets the TV go when the home closes, in the way that lets the remote take it', async () => {
    (await render()).fixture.destroy();
    expect(store.release).toHaveBeenCalledTimes(1);
    expect(store.stop).not.toHaveBeenCalled();
  });

  it('the power opens the window of the remote', async () => {
    const card = await render();
    card.button('Desligar a TV').click();
    await card.settled();
    expect(card.el.querySelector('app-power-sheet')).not.toBeNull();
    card.fixture.componentRef.setInput('current', false);
    await card.settled();
    expect(card.el.querySelector('app-power-sheet')).toBeNull();
  });

  const openPower = async () => {
    const card = await render();
    card.button('Desligar a TV').click();
    await card.settled();
    expect(card.el.querySelector('app-power-sheet')).not.toBeNull();
    return card;
  };

  it('closes the power window when another TV takes the place of the one it opened for', async () => {
    const card = await openPower();
    list([makeTv('b', { name: 'Quarto', standardName: 'Quarto' })]);
    await card.settled();
    expect(card.el.querySelector('app-power-sheet')).toBeNull();
    expect(store.powerOff).not.toHaveBeenCalled();
  });

  it('closes the power window when the card has no power control any more', async () => {
    const card = await openPower();
    store.status.set('tv-off');
    await card.settled();
    expect(card.el.querySelector('app-power-sheet')).toBeNull();
  });

  const option = (card: { el: HTMLElement }, name: 'now' | 'sleep') =>
    card.el.querySelector<HTMLButtonElement>(`app-power-row[name="${name}"] button`)!;
  const failure = {
    kind: 'agent-offline' as const,
    message: 'O computador da TV está sem conexão.',
    retryAfterSeconds: null,
    help: 'pc-off' as const,
  };
  const alertIn = (card: { el: HTMLElement }) =>
    card.el.querySelector('app-power-sheet [role="alert"]')?.textContent?.trim();
  const escape = (card: { el: HTMLElement }) =>
    card.el
      .querySelector('app-power-sheet dialog')!
      .dispatchEvent(new Event('cancel', { cancelable: true }));

  it('keeps the power window and its message when turning off fails and the control is gone', async () => {
    let answer!: (value: typeof failure) => void;
    store.powerOff.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const card = await openPower();
    option(card, 'now').click();
    await card.settled();
    store.status.set('agent-off');
    await card.settled();
    expect(card.view()).toBe('silent');
    expect(card.el.querySelector('app-power-sheet')).not.toBeNull();
    answer(failure);
    await card.settled();
    expect(alertIn(card)).toBe(failure.message);
    escape(card);
    await vi.waitFor(async () => {
      await card.settled();
      expect(card.el.querySelector('app-power-sheet')).toBeNull();
    });
  });

  it('keeps the power window and its message when the sleep mode fails and the control is gone', async () => {
    let refuse!: (reason: unknown) => void;
    sleep.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    const card = await openPower();
    option(card, 'sleep').click();
    await card.settled();
    store.status.set('agent-off');
    await card.settled();
    refuse(new Error('offline'));
    await card.settled();
    expect(card.view()).toBe('silent');
    expect(alertIn(card)).toBeTruthy();
  });

  it('a turn off that works while the control is gone closes the window by itself', async () => {
    const errors = vi.spyOn(console, 'error');
    let answer!: (value: null) => void;
    store.powerOff.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const card = await openPower();
    option(card, 'now').click();
    await card.settled();
    store.status.set('tv-off');
    await card.settled();
    answer(null);
    await vi.waitFor(async () => {
      await card.settled();
      expect(card.el.querySelector('app-power-sheet')).toBeNull();
    });
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('losing the permission closes the power window even with a request on its way', async () => {
    store.powerOff.mockReturnValueOnce(new Promise(() => undefined));
    const card = await openPower();
    option(card, 'now').click();
    await card.settled();
    signIn('guest', ['module:tv']);
    await card.settled();
    expect(card.el.querySelector('app-power-sheet')).toBeNull();
  });

  it('with other TVs the name opens the list of the remote, without connecting a new one', async () => {
    expect((await render()).buttons()).not.toContain('Sala, trocar de TV');
    list([
      makeTv('a', { name: 'Sala', standardName: 'Sala' }),
      makeTv('b', { name: 'Quarto', standardName: 'Quarto' }),
    ]);
    const card = await render();
    const choose = vi.spyOn(TestBed.inject(TvPcOpen), 'choose');
    card.button('Sala, trocar de TV').click();
    await card.settled();
    const rows = Array.from(
      card.el.querySelectorAll<HTMLButtonElement>('app-tv-switcher button.ui-row'),
    );
    expect(card.el.querySelector('app-tv-switcher .add')).toBeNull();
    rows.find((row) => row.textContent?.includes('Quarto'))!.click();
    await card.settled();
    expect(choose).toHaveBeenCalledWith('b');
    expect(card.el.querySelector('app-tv-switcher')).toBeNull();
    expect(store.selectTv).toHaveBeenCalledWith('b');
  });

  describe('a TV that is off', () => {
    beforeEach(() => {
      store.status.set('tv-off');
      store.linkState.set('tv_off');
      store.disabledReason.set('A TV está desligada ou fora da rede.');
    });

    it('has only the way to turn it on', async () => {
      const card = await render();
      expect(card.line()).toBe('TV desligada');
      expect(card.buttons()).toEqual(['Ligar a TV']);
      card.button('Ligar a TV').click();
      await card.settled();
      expect(store.wake).toHaveBeenCalledTimes(1);
    });

    it('waits for the TV after the tap, and a second tap asks for nothing', async () => {
      store.expectedPower.set('on');
      const card = await render();
      expect(card.line()).toBe('Ligando a TV');
      expect(card.button('Ligar a TV').getAttribute('aria-disabled')).toBe('true');
      card.button('Ligar a TV').click();
      expect(store.wake).not.toHaveBeenCalled();
    });

    it('offers only a new try when nothing can turn it on', async () => {
      store.canTurnOn.set(false);
      expect((await render()).buttons()).toEqual(['Tentar de Novo']);
    });

    it('in standby says so, and can be turned on', async () => {
      store.status.set('hot');
      store.linkState.set('tv_standby');
      store.state.set({ ...store.state()!, power: 'off' });
      const card = await render();
      expect(card.line()).toBe('TV em standby');
      expect(card.buttons()).toEqual(['Ligar a TV']);
    });

    it('is not called off when nobody read it', async () => {
      store.status.set('unresponsive');
      store.disabledReason.set('O controle não recebeu resposta. Tente de novo.');
      const card = await render();
      expect(card.line()).toBe('Sem Resposta');
      expect(card.calm()).toBe('O controle não recebeu resposta. Tente de novo.');
      store.canTurnOn.set(false);
      await card.settled();
      expect(card.view()).toBe('silent');
      expect(card.buttons()).toEqual(['Tentar de Novo']);
    });

    it('is not blamed on the computer, also when the computer does not reach it', async () => {
      store.status.set('tv-unreachable');
      const card = await render();
      expect(card.view()).toBe('off');
      expect(card.el.textContent).not.toMatch(/computador|\bPC\b/);
    });
  });

  it('a TV that did not confirm that it is on keeps the keys, and the power turns it on', async () => {
    store.unconfirmed.set(true);
    const card = await render();
    expect(card.view()).toBe('keys');
    expect(card.line()).toBe('Sem Confirmação');
    expect(card.button('Ligar a TV')).toBeDefined();
  });

  it.each<[TvStatus, string, string[]]>([
    ['pc-off', 'silent', ['Tentar de Novo']],
    ['agent-off', 'silent', ['Tentar de Novo']],
    ['permission-needed', 'permission', ['Pedir']],
    ['not-paired', 'away', []],
    ['app-unpaired', 'away', []],
    ['app-only', 'away', []],
    ['unconfigured', 'no-tv', []],
  ])('%s: a calm form with what can be done', async (status, view, buttons) => {
    store.status.set(status);
    store.canSend.set(false);
    store.disabledReason.set('O motivo de agora.');
    const card = await render();
    expect(card.view()).toBe(view);
    expect(card.buttons()).toEqual(buttons);
    expect(card.calm()).toBeTruthy();
  });

  it('a TV that only an app reaches is not called one without pairing', async () => {
    list([makeTv('a', { name: 'Sala', standardName: 'Sala', appOnly: true })]);
    store.status.set('app-only');
    expect((await render()).line()).toBe('Só pelo app Android');
    list([makeTv('a', { name: 'Sala', standardName: 'Sala', appOnly: true, away: true })]);
    expect((await render()).line()).toBe('PC em outra TV');
  });

  it('asks for the permission as the remote does', async () => {
    store.status.set('permission-needed');
    (await render()).button('Pedir').click();
    expect(store.askPermission).toHaveBeenCalledTimes(1);
  });

  it('without any TV it says where to connect the first', async () => {
    store.tvs.set([]);
    store.status.set('agent-off');
    const card = await render();
    expect(card.calm()).toContain('Nenhuma TV conectada ainda.');
    expect(card.title()).toBeUndefined();
  });

  it('before the answer it only keeps the place', async () => {
    store.tvs.set(null);
    store.status.set('loading');
    const card = await render();
    expect(card.view()).toBe('waiting');
    expect(card.buttons()).toEqual([]);
    expect(card.el.querySelectorAll('.ui-skeleton').length).toBeGreaterThan(0);
  });

  it('leaves no waiting shape pulsing once another card is in front before the answer', async () => {
    store.tvs.set(null);
    store.status.set('loading');
    const card = await render();
    card.fixture.componentRef.setInput('current', false);
    await card.settled();
    expect(card.el.querySelectorAll('.ui-skeleton').length).toBe(0);
    card.fixture.componentRef.setInput('current', true);
    await card.settled();
    expect(card.el.querySelectorAll('.ui-skeleton').length).toBeGreaterThan(0);
  });

  it('without a network, or without the service, it does not go on saying what it knew', async () => {
    home.update((now) => ({ ...now, serviceDown: true }));
    const card = await render();
    expect(card.buttons()).toEqual([]);
    expect(card.calm()).toContain('Sem conexão com o servidor.');
    online.set(false);
    store.status.set('offline');
    await card.settled();
    expect(card.calm()).toContain('Este aparelho está sem internet.');
    expect(card.line()).toBe('Sem rede');
  });

  it('a TV this phone controls by itself works without the service and without the internet', async () => {
    store.byPhone.set(true);
    online.set(false);
    home.update((now) => ({ ...now, serviceDown: true }));
    expect((await render()).buttons()).toEqual(KEYS);
  });

  it('an account that only sees the TV gets no key, and one that turns it off gets the power', async () => {
    signIn('guest', ['module:tv']);
    const card = await render();
    expect(card.view()).toBe('watch');
    expect(card.buttons()).toEqual([]);
    signIn('guest', ['module:tv', 'tv:power']);
    await card.settled();
    expect(card.buttons()).toEqual(['Desligar a TV']);
    store.status.set('tv-off');
    await card.settled();
    expect(card.buttons()).toEqual([]);
  });

  it('tells a key that failed and a TV that does not answer, in the words of the remote', async () => {
    const card = await render();
    const spoken = () => card.el.querySelector('[role="status"]')?.textContent?.trim();
    store.notice.set({ kind: 'error', text: unsupportedKeyMessage('MUTE') });
    await card.settled();
    expect(card.line()).toBe('Use o Controle da TV');
    expect(spoken()).toBe(unsupportedKeyMessage('MUTE'));
    store.notice.set(null);
    slow.set(true);
    await card.settled();
    expect(card.line()).toBe('TV sem Resposta');
    expect(spoken()).toBe('A TV não está respondendo.');
  });
});
