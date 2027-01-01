import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import {
  APP_HANDOVER_ENV,
  APP_HANDOVER_NAVIGATE,
} from '../../../core/native/app-handover/app-handover.service';
import { INSTALL_ENV } from '../../../core/pwa/install-hint.service';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { type PhoneTv, PhoneTvs } from '../data/transport/phone-tvs';
import { AddFoundTv, PHONE_PC, TvAddApi } from '../data/tv-add-api';
import { TvPrefs } from '../data/tv-prefs';
import { TvShareApi } from '../data/tv-share-api';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { TvAddFlowState } from '../data/tv-add-flow';
import { TvAddFlow } from './tv-add-flow';

describe('TvAddFlow', () => {
  const SAMSUNG: AddFoundTv = { id: 'n1', kind: 'samsung', name: 'Samsung UN50', controlled: true };
  const OTHER: AddFoundTv = { id: 'n2', kind: 'android', name: 'TCL S65', controlled: false };
  const ANDROID: AddFoundTv = { id: 'n3', kind: 'android', name: 'TCL C7', controlled: true };
  const CONFIRM = 'Já aceitei';

  let api: {
    pcs: ReturnType<typeof vi.fn>;
    scan: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    pair: ReturnType<typeof vi.fn>;
    cancelPair: ReturnType<typeof vi.fn>;
    permissionNeeded: ReturnType<typeof vi.fn>;
    notPaired: ReturnType<typeof vi.fn>;
    select: ReturnType<typeof vi.fn>;
  };
  let permission: {
    ask: ReturnType<typeof vi.fn>;
    stillPending: ReturnType<typeof vi.fn>;
    waitForGrant: ReturnType<typeof vi.fn>;
  };
  let prefs: { set: ReturnType<typeof vi.fn> };
  let share: Record<'hasPeople' | 'people' | 'changeMembers', ReturnType<typeof vi.fn>>;
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvAddFlow>>;
  let root: HTMLElement;
  let finished: number;

  const settle = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
    fixture.detectChanges();
  };
  const text = () => root.textContent?.replace(/\s+/g, ' ') ?? '';
  const button = (label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent?.trim() === label,
    );
  const title = () => root.querySelector('.step-title')?.textContent?.trim();
  const screen = () => text().match(/Passo (\d) de 3/)?.[1];
  const cards = () => [...root.querySelectorAll<HTMLButtonElement>('.card')];
  const names = () => cards().map((card) => card.textContent?.trim());
  /** How much of the line around the TV is left, from 1 to 0. */
  const timeLeft = () =>
    Number(root.querySelector<SVGElement>('.time')?.style.getPropertyValue('--left'));
  const who = () => root.querySelector<HTMLButtonElement>('button.who');
  const ways = () => [...root.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  const way = (name: string) => ways().find((item) => item.textContent?.includes(name))!;
  const openWays = async () => {
    who()!.click();
    await settle();
    await fixture.whenStable();
  };

  beforeEach(() => {
    api = {
      pcs: vi.fn().mockResolvedValue([
        { slug: 'pc-off', name: 'pc-do-escritorio', online: false },
        { slug: 'pc-casa', name: 'pc-de-casa-2', online: true },
        { slug: 'agente-casa', name: 'pc-da-sala', online: true },
      ]),
      scan: vi.fn().mockResolvedValue({ status: 'ok', items: [SAMSUNG, OTHER] }),
      create: vi.fn().mockResolvedValue({ id: 'nova' }),
      pair: vi.fn().mockResolvedValue(undefined),
      cancelPair: vi.fn().mockResolvedValue(undefined),
      permissionNeeded: vi.fn().mockResolvedValue(true),
      notPaired: vi.fn().mockResolvedValue(false),
      select: vi.fn().mockResolvedValue('ok'),
    };
    permission = {
      ask: vi.fn().mockResolvedValue('asked'),
      stillPending: vi.fn().mockResolvedValue(true),
      waitForGrant: vi.fn().mockReturnValue(new Promise(() => undefined)),
    };
    prefs = { set: vi.fn() };
    share = {
      hasPeople: vi.fn().mockResolvedValue(false),
      people: vi
        .fn()
        .mockResolvedValue([{ id: 'b', name: 'Bruno', uses: false, paused: false, opensTv: true }]),
      changeMembers: vi.fn().mockResolvedValue(['b']),
    };
    store = createFakeTvStore();
    store.tvs.set([makeTv('casa', { isDefault: true })]);
  });

  const mount = async (found?: AddFoundTv[], allowSeconds?: number, forTv?: string) => {
    if (found) api.scan.mockResolvedValue({ status: 'ok', items: found });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvAddApi, useValue: api },
        { provide: TvPermissionService, useValue: permission },
        { provide: TvPrefs, useValue: prefs },
        { provide: TvStore, useValue: store },
        { provide: TvShareApi, useValue: share },
        {
          provide: TvPromptLease,
          useValue: {
            hold: async () => ({ lost: signal(false).asReadonly(), release: () => undefined }),
          },
        },
        { provide: WAIT_FOR_PAINT, useValue: async () => fixture.detectChanges() },
      ],
    });
    fixture = TestBed.createComponent(TvAddFlow);
    if (allowSeconds !== undefined) fixture.componentRef.setInput('allowSeconds', allowSeconds);
    if (forTv !== undefined) fixture.componentRef.setInput('forTv', forTv);
    finished = 0;
    fixture.componentInstance.finished.subscribe(() => finished++);
    fixture.detectChanges();
    root = fixture.nativeElement;
    await settle();
  };

  /** Toca na TV achada (a primeira) e, se o PC precisa deixar outra, diz que sim. */
  const toAccept = async (at = 0) => {
    cards()[at].click();
    await settle();
    button('Trocar')?.click();
    await settle();
  };

  /** A espera como a do serviço, em poucas leituras: aceita quando a TV deixa de pedir o "Permitir". */
  const pollTimes = (times: number) =>
    permission.waitForGrant.mockImplementation(async (stillNeeded: () => Promise<boolean>) => {
      for (let i = 0; i < times; i++) if (!(await stillNeeded())) return true;
      return false;
    });

  /** A releitura da lista traz a TV nova. */
  const listNewTv = () =>
    store.refreshTvs.mockImplementation(async () => {
      store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('nova')]);
    });

  const toDone = async () => {
    await toAccept();
    button(CONFIRM)?.click();
    await settle();
  };

  it('opens already searching, with nothing to tap first, and lists the TVs', async () => {
    let answer!: (value: unknown) => void;
    api.scan.mockReturnValue(new Promise((done) => (answer = done)));
    await mount();
    expect(title()).toBe('Procurando TVs');
    expect(screen()).toBe('1');
    expect(api.scan).toHaveBeenCalledExactlyOnceWith('pc-casa');
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'pc-de-casa-2 está procurando',
    );
    expect(root.querySelector('button.back')).toBeNull();
    expect(cards()).toHaveLength(0);

    answer({ status: 'ok', items: [SAMSUNG, OTHER] });
    await settle();
    expect(title()).toBe('Toque na sua TV');
    expect(screen()).toBe('1');
    expect(names()).toEqual(['Samsung UN50', 'TCL S65']);
    expect(cards().map((card) => card.disabled)).toEqual([false, false]);
  });

  it('keeps the drawing out of the screen reader', async () => {
    await mount();
    expect(root.querySelector('app-tv-add-scene')?.getAttribute('aria-hidden')).toBe('true');
  });

  describe('the way in use', () => {
    it('shows who searches and opens the others, each with why it cannot be used', async () => {
      await mount();
      expect(who()?.textContent).toContain('pc-de-casa-2');
      expect(who()?.getAttribute('aria-expanded')).toBe('false');
      expect(ways()).toHaveLength(0);
      await openWays();
      expect(who()?.getAttribute('aria-expanded')).toBe('true');
      expect(ways().map((item) => item.getAttribute('aria-checked'))).toEqual([
        'false',
        'true',
        'false',
      ]);
      expect(ways().map((item) => item.getAttribute('aria-disabled'))).toEqual([
        'true',
        'false',
        'false',
      ]);
      expect(way('pc-do-escritorio').textContent).toContain('desligado');
      expect(root.querySelector('[role="menu"] a')?.getAttribute('href')).toBe('/conectar');
    });

    it('searches with the PC the person picks, and not with one that is off', async () => {
      await mount();
      await openWays();
      way('pc-do-escritorio').click();
      await settle();
      expect(api.scan).toHaveBeenCalledTimes(1);
      way('pc-da-sala').click();
      await settle();
      expect(api.scan).toHaveBeenLastCalledWith('agente-casa');
      expect(ways()).toHaveLength(0);
      expect(who()?.textContent).toContain('pc-da-sala');
    });

    it('searches again by the same one', async () => {
      await mount();
      await openWays();
      root.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();
      await settle();
      expect(api.scan.mock.calls).toEqual([['pc-casa'], ['pc-casa']]);
    });

    describe('by the keyboard', () => {
      const focused = () => document.activeElement?.textContent?.replace(/\s+/g, ' ').trim();
      const press = (key: string) => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        document.activeElement!.dispatchEvent(event);
        fixture.detectChanges();
        return event;
      };
      afterEach(() => root.remove());

      it('moves through the ways without searching, and closes back to the control', async () => {
        await mount();
        document.body.appendChild(root);
        await openWays();
        expect(focused()).toBe('pc-de-casa-2');
        press('ArrowDown');
        expect(focused()).toBe('pc-da-sala');
        press('End');
        expect(focused()).toBe('Usar um PC novo');
        press('ArrowDown');
        expect(focused()).toContain('pc-do-escritorio');
        press('ArrowUp');
        expect(focused()).toBe('Usar um PC novo');
        press('Home');
        expect(focused()).toContain('pc-do-escritorio');
        expect(press('Tab').defaultPrevented).toBe(false);
        // The sheet around it does not get the Escape.
        expect(press('Escape').defaultPrevented).toBe(true);
        expect(ways()).toHaveLength(0);
        expect(document.activeElement).toBe(who());
        expect(api.scan).toHaveBeenCalledTimes(1);
      });

      it('keeps the menu and its focus when the search ends behind it', async () => {
        let answer!: (value: unknown) => void;
        api.scan.mockReturnValue(new Promise((done) => (answer = done)));
        await mount();
        document.body.appendChild(root);
        await openWays();
        answer({ status: 'ok', items: [OTHER] });
        await settle();
        await fixture.whenStable();
        expect(title()).toBe('Toque na sua TV');
        expect(focused()).toBe('pc-de-casa-2');
      });
    });

    it('closes with a tap outside', async () => {
      await mount();
      document.body.appendChild(root);
      try {
        await openWays();
        root.querySelector<HTMLElement>('.step-title')!.click();
        fixture.detectChanges();
        expect(ways()).toHaveLength(0);
      } finally {
        root.remove();
      }
    });
  });

  describe('for an account that is not the administrator', () => {
    const OWN = { slug: 'pc-ana', name: 'pc-da-ana', online: true, tvId: 'tv-ana' };
    const EMPTY = { slug: 'pc-novo', name: 'pc-novo', online: true, tvId: null };
    const FREE = { ...EMPTY, slug: 'pc-bia', name: 'pc-da-bia', shared: true, inUse: false };
    const USED = { ...FREE, slug: 'pc-caio', name: 'pc-do-caio', inUse: true };
    const NO_TV = 'Este PC não tem uma TV no UniOver.';
    const TAKEN = 'Este PC já controla uma TV.';
    const SHARED = 'Compartilhado com você';

    const signIn = (permissions: string[]) =>
      TestBed.inject(SessionState).setUser({
        id: 'ana',
        email: 'ana@example.com',
        displayName: 'Ana',
        role: 'guest',
        permissions,
      });
    const mountOwn = async (
      pcs: unknown[],
      found: AddFoundTv[],
      permissions = ['module:tv', 'tv:control'],
    ) => {
      api.pcs.mockResolvedValue(pcs);
      const opening = mount(found);
      signIn(permissions);
      await opening;
    };

    it('says in the row that an own PC has no TV, and keeps it out of the choice', async () => {
      await mountOwn([EMPTY, OWN], [SAMSUNG]);
      expect(api.scan).toHaveBeenCalledExactlyOnceWith('pc-ana');
      await openWays();
      expect(way('pc-novo').getAttribute('aria-disabled')).toBe('true');
      expect(way('pc-novo').textContent).toContain(NO_TV);
      expect(way('pc-da-ana').getAttribute('aria-disabled')).toBe('false');
      expect(way('pc-da-ana').textContent).not.toContain(NO_TV);
    });

    it('offers no search when no own PC has a TV', async () => {
      await mountOwn([EMPTY], [SAMSUNG]);
      expect(api.scan).not.toHaveBeenCalled();
      expect(title()).toBe('Ligue um PC da casa');
      await openWays();
      expect(way('pc-novo').textContent).toContain(NO_TV);
    });

    it('explains the missing permission before the TV changes, with a way out', async () => {
      await mountOwn([OWN], [{ ...SAMSUNG, controlled: false }], ['module:tv', 'tv:launch']);
      let dismissed = 0;
      fixture.componentInstance.dismissed.subscribe(() => dismissed++);
      cards()[0].click();
      await settle();
      expect(title()).toBe('Sua conta não conecta TVs');
      expect(button('Trocar')).toBeUndefined();
      expect(api.select).not.toHaveBeenCalled();
      button('Entendi')!.click();
      expect(dismissed).toBe(1);
      expect(finished).toBe(0);
    });

    it('says the nickname is only for the account', async () => {
      const roku: AddFoundTv = { ...SAMSUNG, kind: 'roku' };
      await mountOwn([OWN], [{ ...roku, controlled: false }]);
      api.scan.mockResolvedValue({ status: 'ok', items: [roku] });
      await toAccept();
      const field = root.querySelector('#tv-add-nick')!;
      const hint = root.querySelector(`#${field.getAttribute('aria-describedby')}`);
      expect(hint?.textContent?.trim()).toBe('Só você vê.');
    });

    it('shows the PCs shared with it, and does not use one that controls a TV', async () => {
      await mountOwn([USED, FREE], [OTHER]);
      expect(api.scan).toHaveBeenCalledExactlyOnceWith('pc-bia');
      await openWays();
      expect(way('pc-da-bia').textContent).toContain(SHARED);
      expect(way('pc-da-bia').textContent).not.toContain(TAKEN);
      expect(way('pc-do-caio').textContent).toContain(SHARED);
      expect(way('pc-do-caio').textContent).toContain(TAKEN);
      expect(way('pc-do-caio').getAttribute('aria-disabled')).toBe('true');
      way('pc-do-caio').click();
      await settle();
      expect(api.scan).toHaveBeenCalledTimes(1);
    });

    it('never asks to change the TV of a shared PC', async () => {
      await mountOwn([FREE], [SAMSUNG, OTHER]);
      fixture.componentRef.injector.get(TvAddFlowState).switchMs = 0;
      cards()[1].click();
      await settle();
      expect(button('Trocar')).toBeUndefined();
      expect(api.select).toHaveBeenCalledWith('pc-bia', 'n2');
    });

    it('says the same sentence when the API refuses a shared PC, and offers the other way', async () => {
      await mountOwn([FREE, OWN], [SAMSUNG]);
      await openWays();
      way('pc-da-bia').click();
      await settle();
      api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
      await toAccept();
      expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toBe(TAKEN);
      button('Usar pc-da-ana')!.click();
      await settle();
      expect(api.scan).toHaveBeenLastCalledWith('pc-ana');
    });

    it('names the shared PC when it is the only one and controls a TV', async () => {
      await mountOwn([USED], []);
      expect(text()).toContain('pc-do-caio já controla uma TV.');
    });
  });

  describe('without a way to connect', () => {
    const ANDROID_UA =
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) Chrome/126.0.0.0 Mobile Safari/537.36';
    const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1';
    const COMPUTER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0';
    const navigate = vi.fn();
    const on = async (userAgent: string, pcs: unknown[] = [], automated = true) => {
      navigate.mockReset();
      TestBed.configureTestingModule({
        providers: [
          { provide: INSTALL_ENV, useValue: { userAgent } },
          { provide: APP_HANDOVER_ENV, useValue: { userAgent, topLevel: true, automated } },
          { provide: APP_HANDOVER_NAVIGATE, useValue: navigate },
        ],
      });
      api.pcs.mockResolvedValue(pcs);
      await mount();
    };
    const primary = () =>
      [...root.querySelectorAll('.ui-btn.primary')].map((item) => item.textContent?.trim());
    const computer = () => root.querySelector('.foot a[href="/conectar"]');

    it('leads an Android browser to the app, and says why', async () => {
      await on(ANDROID_UA);
      expect(title()).toBe('Conecte pelo app');
      expect(text()).toContain('o celular acha a TV sem computador');
      expect(primary()).toEqual(['Baixar o app']);
      expect(root.querySelector('.ui-btn.primary')?.getAttribute('href')).toBe('/instalar');
      expect(computer()?.textContent?.trim()).toBe('Usar um PC novo');
      expect(computer()?.classList.contains('primary')).toBe(false);
      expect(api.scan).not.toHaveBeenCalled();
    });

    it('opens the app where the browser can, with the install page for who does not have it', async () => {
      await on(ANDROID_UA, [], false);
      expect(primary()).toEqual(['Abrir ou baixar o app']);
      button('Abrir ou baixar o app')!.click();
      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/^intent:\/\/[^/]+\/tv#Intent;.*%2Finstalar%3F/),
      );
    });

    it('asks for the new version inside an app that does not connect TVs', async () => {
      await on(`${ANDROID_UA} UniOverApp/0.1.0`);
      expect(title()).toBe('Atualize o app');
      expect(primary()).toEqual(['Baixar o app']);
    });

    it.each([
      ['iPhone', IPHONE_UA],
      ['computer', COMPUTER_UA],
    ])('says on an %s what connects a TV, and never sends the person away', async (_, agent) => {
      await on(agent);
      expect(title()).toBe('Ligue um PC da casa');
      expect(text()).toContain('peça a quem já tem a TV para compartilhar');
      expect(primary()).toEqual(['Procurar de novo']);
      expect(computer()?.textContent?.trim()).toBe('Usar um PC novo');
    });

    it('offers the same with the PCs of the account off, without hiding them', async () => {
      await on(ANDROID_UA, [{ slug: 'pc-casa', name: 'pc-de-casa', online: false }]);
      expect(primary()).toEqual(['Baixar o app']);
      await openWays();
      expect(way('pc-de-casa').textContent).toContain('desligado');
    });

    it('shows no control with nothing in it when there is no PC', async () => {
      await on(IPHONE_UA);
      expect(who()).toBeNull();
    });
  });

  describe('in the app, by this phone', () => {
    const mountPhone = (found: AddFoundTv[]) => {
      api.pcs.mockResolvedValue([
        { slug: PHONE_PC, name: 'Este celular', online: true },
        { slug: 'pc-casa', name: 'pc-de-casa-2', online: true },
      ]);
      return mount(found);
    };
    const tips = () =>
      [...root.querySelectorAll('.tips li')].map((item) => item.textContent?.trim());

    it('searches from the phone, before any PC', async () => {
      await mountPhone([OTHER]);
      expect(api.scan).toHaveBeenCalledExactlyOnceWith(PHONE_PC);
      expect(who()?.textContent).toContain('Este celular');
    });

    it('helps when no TV answers, with one button that searches again', async () => {
      await mountPhone([]);
      expect(title()).toBe('Nenhuma TV encontrada');
      expect(tips()).toEqual(['Ligue a TV', 'Mesmo Wi-Fi']);
      expect(root.querySelectorAll('.view button')).toHaveLength(1);
      button('Procurar de novo')?.click();
      await settle();
      expect(api.scan).toHaveBeenCalledTimes(2);
    });

    it('blames no PC when the search fails, and offers one', async () => {
      api.scan.mockRejectedValue(new Error('no_network'));
      await mountPhone([]);
      api.scan.mockRejectedValue(new Error('no_network'));
      button('Procurar de novo')?.click();
      await settle();
      expect(title()).toBe('A procura falhou');
      expect(root.querySelector('[role="alert"]')?.textContent).not.toContain('PC');
      button('Usar pc-de-casa-2')!.click();
      await settle();
      expect(api.scan).toHaveBeenLastCalledWith('pc-casa');
    });
  });

  it('offers to read the PCs again when the list fails', async () => {
    api.pcs.mockRejectedValueOnce(new Error('offline'));
    await mount();
    expect(title()).toBe('Não deu para procurar');
    expect(api.scan).not.toHaveBeenCalled();
    button('Tentar de novo')?.click();
    await settle();
    expect(api.pcs).toHaveBeenCalledTimes(2);
    expect(title()).toBe('Toque na sua TV');
  });

  it('keeps the focus in the step when the PC list is read again', async () => {
    api.pcs.mockRejectedValueOnce(new Error('offline'));
    await mount();
    document.body.appendChild(root);
    api.pcs.mockReturnValueOnce(new Promise(() => undefined));
    const retry = button('Tentar de novo')!;
    retry.focus();
    retry.click();
    await settle();
    await new Promise((done) => setTimeout(done, 0));
    expect(root.contains(document.activeElement)).toBe(true);
    root.remove();
  });

  it.each([
    ['a PC', 'agente-casa'],
    ['this phone', PHONE_PC],
  ])('says in one sentence that every TV is connected, searching by %s', async (_, slug) => {
    api.pcs.mockResolvedValue([{ slug, name: 'aparelho', online: true }]);
    const paired = { status: { needsPairing: false } } as PhoneTv;
    const opening = mount([{ ...SAMSUNG, kind: 'roku' }]);
    if (slug === PHONE_PC) vi.spyOn(TestBed.inject(PhoneTvs), 'find').mockReturnValue(paired);
    await opening;
    const view = root.querySelector('.view')!;
    expect(title()).toBe('Tudo conectado');
    expect(view.querySelector('p')?.textContent?.trim()).toBe(
      'As TVs desta rede já estão no UniOver.',
    );
    expect([...view.querySelectorAll('button')].map((item) => item.textContent?.trim())).toEqual([
      'Procurar de novo',
      'Fechar',
    ]);
    button('Procurar de novo')?.click();
    await settle();
    expect(api.scan).toHaveBeenCalledTimes(2);
    let dismissed = 0;
    fixture.componentInstance.dismissed.subscribe(() => dismissed++);
    button('Fechar')?.click();
    expect(dismissed).toBe(1);
  });

  it('tells apart two found TVs with the same name', async () => {
    const plain = (id: string): AddFoundTv => ({
      id,
      kind: 'android',
      name: null,
      controlled: false,
    });
    await mount([plain('b'), plain('a')]);
    expect(names()).toEqual(['Android TV 2', 'Android TV 1']);
  });

  describe('with many TVs', () => {
    const many = (count: number): AddFoundTv[] =>
      Array.from({ length: count }, (_, at) => ({
        id: `m${at + 1}`,
        kind: 'roku',
        name: `Aparelho ${at + 1}`,
        controlled: false,
      }));
    const list = () => root.querySelector<HTMLElement>('ul[aria-label="TVs encontradas"]');
    const rows = () => [...root.querySelectorAll<HTMLButtonElement>('app-tv-found-list li button')];
    const lines = () =>
      rows().map((row) =>
        [...row.querySelectorAll('.ui-row-text > *')].map((line) => line.textContent?.trim()),
      );
    const firstLines = () => lines().map(([name]) => name);
    const field = () => root.querySelector<HTMLInputElement>('input[type="search"]');
    const type = async (value: string) => {
      field()!.value = value;
      field()!.dispatchEvent(new Event('input'));
      await settle();
    };
    /** The search is still open and shows one more TV. */
    const arrive = async (change: (list: AddFoundTv[]) => AddFoundTv[]) => {
      fixture.componentRef.injector.get(TvAddFlowState).found.update(change);
      await settle();
      await fixture.whenStable();
    };
    const attach = () => {
      document.body.appendChild(root);
      onTestFinished(() => root.remove());
    };

    it.each([1, 2])('keeps the cards with %i', async (count) => {
      await mount(many(count));
      expect(cards()).toHaveLength(count);
      expect(rows()).toHaveLength(0);
      expect(field()).toBeNull();
    });

    it.each([
      [3, false],
      [8, false],
      [9, true],
      [20, true],
    ])('shows %i in a named list, with a field to filter: %s', async (count, filters) => {
      await mount(many(count));
      expect(title()).toBe('Toque na sua TV');
      expect(cards()).toHaveLength(0);
      expect(list()).not.toBeNull();
      expect(firstLines()).toEqual(many(count).map((tv) => tv.name));
      expect(field() !== null).toBe(filters);
    });

    it('says the kind of a TV below a name that does not say it', async () => {
      await mount([SAMSUNG, OTHER, { ...OTHER, id: 'n9', kind: 'roku', name: 'Roku do quarto' }]);
      expect(lines()).toEqual([['Samsung UN50'], ['TCL S65', 'Android TV'], ['Roku do quarto']]);
    });

    it('tells apart two TVs with the same name', async () => {
      await mount([
        { ...OTHER, id: 'b', name: 'Sala' },
        { ...OTHER, id: 'a', name: 'Sala', kind: 'samsung' },
        OTHER,
      ]);
      expect(lines().slice(0, 2)).toEqual([
        ['Sala 2', 'Android TV'],
        ['Sala 1', 'Samsung'],
      ]);
    });

    it('chooses the TV of the row, which grows from its drawing', async () => {
      await mount([SAMSUNG, OTHER, ANDROID]);
      rows()[1].click();
      await settle();
      expect(title()).toBe('Trocar de TV?');
      expect(rows()).toHaveLength(0);
      button('Trocar')!.click();
      await settle();
      expect(api.select).toHaveBeenCalledWith('pc-casa', 'n2');
      const big = root.querySelector<HTMLElement>('.tv.big');
      expect(big?.style.getPropertyValue('--from')).toMatch(/^translate\(.*\) scale\(/);
    });

    it('puts a late TV at the end, whatever its place in the answer', async () => {
      await mount(many(3));
      const [first] = rows();
      const late = { ...many(1)[0], id: 'late', name: 'Atrasada' };
      await arrive((found) => [late, ...[...found].reverse()]);
      expect(firstLines()).toEqual(['Aparelho 1', 'Aparelho 2', 'Aparelho 3', 'Atrasada']);
      expect(rows()[0]).toBe(first);
    });

    it('goes from the cards to the list with the focus on the same TV', async () => {
      await mount(many(2));
      attach();
      cards()[1].focus();
      const [, , third] = many(3);
      await arrive((found) => [third, ...found]);
      expect(firstLines()).toEqual(['Aparelho 1', 'Aparelho 2', 'Aparelho 3']);
      expect(document.activeElement).toBe(rows()[1]);
    });

    it('starts a new search in the order of its answer', async () => {
      await mount(many(3));
      let answer!: (value: unknown) => void;
      api.scan.mockReturnValue(new Promise((done) => (answer = done)));
      await openWays();
      root.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();
      await settle();
      expect(title()).toBe('Procurando TVs');
      answer({ status: 'ok', items: many(4).reverse() });
      await settle();
      expect(firstLines()[0]).toBe('Aparelho 4');
    });

    it('filters by name with no request, whatever the accents and capitals', async () => {
      await mount([...many(9), { ...OTHER, name: 'Televisão do Sótão' }]);
      await type('SOTAO');
      expect(firstLines()).toEqual(['Televisão do Sótão']);
      await type('televisão');
      expect(firstLines()).toEqual(['Televisão do Sótão']);
      expect(api.scan).toHaveBeenCalledTimes(1);
    });

    it('says when no name matches, and clears the field with one button', async () => {
      await mount(many(9));
      attach();
      await type('varanda');
      expect(rows()).toHaveLength(0);
      expect(root.querySelector('app-tv-found-list [aria-live]')?.textContent?.trim()).toBe(
        'Nenhuma TV com esse nome.',
      );
      button('Limpar')!.click();
      await settle();
      expect(field()!.value).toBe('');
      expect(rows()).toHaveLength(9);
      expect(document.activeElement).toBe(field());
    });
  });

  it('explains a scan that did not work and offers to scan again', async () => {
    api.scan.mockResolvedValue({ status: 'offline', items: [] });
    await mount();
    expect(title()).toBe('O PC não respondeu');
    api.scan.mockResolvedValue({ status: 'ok', items: [SAMSUNG] });
    button('Procurar de novo')?.click();
    await settle();
    expect(title()).toBe('Toque na sua TV');
  });

  it('lets the person connect a TV the PC does not drive yet, with no question when it drives none', async () => {
    await mount([OTHER]);
    let switched!: (value: unknown) => void;
    api.select.mockReturnValue(new Promise((done) => (switched = done)));
    cards()[0].click();
    await settle();
    expect(api.select).toHaveBeenCalledWith('pc-casa', 'n2');
    expect(title()).toBe('Conectando');
    expect(text()).toContain('O PC está passando para esta TV');
    switched('not_found');
    await settle();
  });

  it('searches by the PC of the TV it was opened for, not by the best way', async () => {
    store.tvs.set([makeTv('casa', { isDefault: true, agentSlug: 'agente-casa' })]);
    await mount([OTHER], undefined, 'casa');
    expect(api.scan).toHaveBeenCalledExactlyOnceWith('agente-casa');
  });

  it('reads the TVs first when they are not known yet, to find the PC of that TV', async () => {
    store.tvs.set(null);
    store.refreshTvs.mockImplementation(async () => {
      store.tvs.set([makeTv('casa', { agentSlug: 'agente-casa' })]);
    });
    await mount([OTHER], undefined, 'casa');
    expect(api.scan).toHaveBeenCalledExactlyOnceWith('agente-casa');
  });

  it('asks before the PC leaves the TV it controls, then switches and asks the new one', async () => {
    await mount([SAMSUNG, OTHER]);
    cards()[1].click();
    await settle();
    expect(title()).toBe('Trocar de TV?');
    expect(screen()).toBe('2');
    expect(text()).toContain('pc-de-casa-2 controla uma por vez.');
    expect(api.select).not.toHaveBeenCalled();
    button('Voltar')?.click();
    await settle();
    expect(title()).toBe('Toque na sua TV');

    cards()[1].click();
    await settle();
    let switched!: (value: unknown) => void;
    api.select.mockReturnValue(new Promise((done) => (switched = done)));
    api.scan.mockResolvedValue({
      status: 'ok',
      items: [
        { ...SAMSUNG, controlled: false },
        { ...OTHER, controlled: true },
      ],
    });
    button('Trocar')?.click();
    await settle();
    // Nothing is asked on the TV while the PC switches: the heading must not tell the person to accept there yet.
    expect(title()).toBe('Conectando');
    switched('ok');
    await settle();
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'TCL S65');
    expect(title()).toBe('Digite o código da TV');
  });

  it('asks the new TV to accept when the PC already had a TV in the app', async () => {
    store.tvs.set([makeTv('casa', { isDefault: true, agentSlug: 'pc-casa' })]);
    api.pcs.mockResolvedValue([{ slug: 'pc-casa', name: 'pc-de-casa-2', online: true }]);
    await mount([OTHER]);
    api.scan.mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
    await toAccept();
    expect(api.create).not.toHaveBeenCalled();
    expect(title()).toBe('Digite o código da TV');
    expect(api.pair).toHaveBeenCalledWith('casa', undefined);
  });

  it('says the chosen TV left the network and offers to search again', async () => {
    await mount([OTHER]);
    api.select.mockResolvedValue('not_found');
    await toAccept();
    expect(title()).toBe('A TV sumiu da rede');
    button('Procurar de novo')?.click();
    await settle();
    expect(api.scan).toHaveBeenCalledTimes(2);
    expect(title()).toBe('Toque na sua TV');
  });

  it('says what to do when the PC cannot switch TVs', async () => {
    await mount([OTHER]);
    api.select.mockResolvedValue('unsupported');
    await toAccept();
    expect(title()).toBe('O PC precisa de atualização');
    api.select.mockResolvedValue('offline');
    button('Tentar de novo')?.click();
    await settle();
    expect(title()).toBe('O PC não respondeu');
  });

  it('says so when the PC never shows the chosen TV as its own after switching', async () => {
    await mount([OTHER]);
    fixture.componentRef.injector.get(TvAddFlowState).switchMs = 0;
    await toAccept();
    expect(title()).toBe('O PC não trocou de TV');
    expect(api.create).not.toHaveBeenCalled();
  });

  it('drops a confirmation search the PC holds while it restarts and searches again', async () => {
    await mount([OTHER]);
    const state = fixture.componentRef.injector.get(TvAddFlowState);
    state.switchScanMs = 10;
    state.switchPollMs = 0;
    // The first confirmation search reaches the closing connector and never answers; the next one sees the switch.
    api.scan
      .mockReturnValueOnce(new Promise(() => undefined))
      .mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
    await toAccept();
    // Well under the 40 s a step waits: only the short deadline of each confirmation search lets this pass.
    await vi.waitFor(() => expect(api.create).toHaveBeenCalledWith('pc-casa', 'TCL S65'), {
      timeout: 2_000,
    });
    expect(api.scan).toHaveBeenNthCalledWith(2, 'pc-casa', 10);
    expect(title()).not.toBe('O PC não respondeu');
  });

  it('reads the PCs again when none is on, without leaving the flow', async () => {
    api.pcs.mockResolvedValueOnce([{ slug: 'pc-casa', name: 'pc-de-casa-2', online: false }]);
    await mount();
    expect(title()).toBe('Ligue um PC da casa');
    expect(api.scan).not.toHaveBeenCalled();
    button('Procurar de novo')?.click();
    await settle();
    expect(api.pcs).toHaveBeenCalledTimes(2);
    expect(title()).toBe('Toque na sua TV');
  });

  it('says the PC did not answer the scan in time and offers to scan again', async () => {
    await mount();
    fixture.componentRef.setInput('stepWaitMs', 10);
    fixture.detectChanges();
    api.scan.mockReturnValueOnce(new Promise(() => undefined));
    await openWays();
    way('pc-de-casa-2').click();
    await vi.waitFor(async () => {
      await settle();
      expect(title()).toBe('O PC não respondeu');
    });
    button('Procurar de novo')?.click();
    await settle();
    expect(title()).toBe('Toque na sua TV');
  });

  it('moves the focus to the title of each new step, not on the first one', async () => {
    let answer!: (value: unknown) => void;
    api.scan.mockReturnValue(new Promise((done) => (answer = done)));
    await mount();
    document.body.appendChild(root);
    try {
      await fixture.whenStable();
      expect(document.activeElement?.classList.contains('step-title')).toBe(false);
      answer({ status: 'ok', items: [SAMSUNG] });
      await settle();
      await fixture.whenStable();
      expect(document.activeElement?.textContent?.trim()).toBe('Toque na sua TV');
    } finally {
      root.remove();
    }
  });

  it('creates the TV and waits for "Allow" on a Samsung with a 60 s countdown', async () => {
    await mount();
    await toAccept();
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'Samsung UN50');
    expect(permission.ask).toHaveBeenCalledWith('nova');
    expect(permission.waitForGrant).toHaveBeenCalledWith(expect.any(Function), {
      timeoutMs: 60_000,
      stop: expect.any(Function),
    });
    expect(title()).toBe('Aceite na TV');
    expect(timeLeft()).toBe(1);
  });

  it('waits as long as the allowSeconds input says', async () => {
    await mount([SAMSUNG], 5);
    await toAccept();
    expect(permission.waitForGrant).toHaveBeenCalledWith(expect.any(Function), {
      timeoutMs: 5000,
      stop: expect.any(Function),
    });
    expect(timeLeft()).toBe(1);
  });

  it('counts the seconds down while it waits', async () => {
    vi.useFakeTimers();
    try {
      await mount();
      await toAccept();
      vi.advanceTimersByTime(3000);
      fixture.detectChanges();
      expect(timeLeft()).toBeCloseTo(57 / 60);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets the person confirm "Allow" during the countdown and stops waiting', async () => {
    await mount();
    await toAccept();
    const confirm = button(CONFIRM);
    expect(confirm).toBeDefined();
    confirm?.click();
    await settle();
    expect(text()).toContain('TV conectada');
    expect(screen()).toBe('3');
    expect(root.querySelector('.time')).toBeNull();
  });

  it('hides the confirmation once the API shows the prompt as pending', async () => {
    await mount();
    permission.waitForGrant.mockImplementation(async (stillNeeded: () => Promise<boolean>) => {
      await stillNeeded();
      return new Promise(() => undefined);
    });
    await toAccept();
    expect(api.permissionNeeded).toHaveBeenCalledWith('nova');
    expect(root.querySelector('.time')).not.toBeNull();
    expect(button(CONFIRM)).toBeUndefined();
  });

  it('asks the person to confirm when the prompt ended and the API never showed it', async () => {
    await mount();
    api.permissionNeeded.mockResolvedValue(false);
    pollTimes(2);
    await toAccept();
    expect(text()).toContain('O aviso sumiu da TV');
    button('Mostrar de novo')?.click();
    await settle();
    expect(permission.ask).toHaveBeenCalledTimes(2);
    expect(api.create).toHaveBeenCalledTimes(1);
    button(CONFIRM)?.click();
    await settle();
    expect(text()).toContain('TV conectada');
  });

  it('finishes on its own when the API shows the prompt and then no longer does', async () => {
    await mount();
    api.permissionNeeded.mockResolvedValueOnce(true).mockResolvedValue(false);
    pollTimes(3);
    await toAccept();
    expect(text()).toContain('TV conectada');
  });

  it('says the prompt expired while the API still shows it and asks again on retry', async () => {
    await mount();
    pollTimes(2);
    await toAccept();
    expect(title()).toBe('O aviso sumiu da TV');
    expect(button(CONFIRM)).toBeUndefined();
    api.permissionNeeded.mockResolvedValueOnce(true).mockResolvedValue(false);
    pollTimes(3);
    button('Mostrar de novo')?.click();
    await settle();
    expect(permission.ask).toHaveBeenCalledTimes(2);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(text()).toContain('TV conectada');
  });

  it('pairs an Android TV with the code shown on it', async () => {
    await mount([ANDROID]);
    await toAccept();
    expect(text()).toContain('Digite o código da TV');
    expect(permission.ask).not.toHaveBeenCalled();
    expect(api.pair).toHaveBeenCalledWith('nova', undefined);
    const field = root.querySelector<HTMLInputElement>('#tv-add-code')!;
    field.value = 'a3-f0';
    field.dispatchEvent(new Event('input'));
    await settle();
    expect(field.value).toBe('A3F0');
    expect([...root.querySelectorAll('.boxes b')].map((box) => box.textContent)).toEqual([
      ...'A3F0',
      '',
      '',
    ]);
    expect(api.pair).toHaveBeenCalledTimes(1);
    field.value = 'a3-f0 9c';
    field.dispatchEvent(new Event('input'));
    expect(field.value).toBe('A3F09C');
    await settle();
    expect(api.pair).toHaveBeenLastCalledWith('nova', 'A3F09C');
    expect(text()).toContain('TV conectada');
  });

  it('drops the pending pairing when the person goes back from the code', async () => {
    await mount([ANDROID]);
    await toAccept();
    root.querySelector<HTMLButtonElement>('button.back')?.click();
    await settle();
    expect(api.cancelPair).toHaveBeenCalledWith('nova');
    expect(title()).toBe('Toque na sua TV');
  });

  it('says when the PC already has a TV', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    expect(text()).toContain('Este PC já controla uma TV.');
  });

  it('says when the TV does not answer the PC and asks again on retry', async () => {
    await mount();
    permission.ask.mockResolvedValueOnce('unreachable');
    await toAccept();
    expect(title()).toBe('A TV não respondeu');
    button('Tentar de novo')?.click();
    await settle();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(permission.ask).toHaveBeenCalledTimes(2);
    expect(root.querySelector('.time')).not.toBeNull();
  });

  it('switches the remote to the new TV and keeps the nickname on finish', async () => {
    await mount();
    listNewTv();
    await toDone();
    const nick = root.querySelector<HTMLInputElement>('#tv-add-nick')!;
    expect(nick.maxLength).toBe(20);
    nick.value = ' Sala ';
    nick.dispatchEvent(new Event('input'));
    button('Abrir o controle')?.click();
    await settle();
    expect(store.refreshTvs).toHaveBeenCalled();
    expect(store.selectTv).toHaveBeenCalledWith('nova');
    expect(prefs.set).toHaveBeenCalledWith({ name: 'Sala' });
    expect(finished).toBe(1);
  });

  it('keeps the brand name when no nickname is typed', async () => {
    await mount();
    listNewTv();
    await toDone();
    button('Abrir o controle')?.click();
    await settle();
    expect(prefs.set).not.toHaveBeenCalled();
    expect(finished).toBe(1);
  });

  it('fills the name with a suggestion', async () => {
    await mount();
    listNewTv();
    await toDone();
    button('Quarto')?.click();
    await settle();
    expect(root.querySelector<HTMLInputElement>('#tv-add-nick')!.value).toBe('Quarto');
    button('Abrir o controle')?.click();
    await settle();
    expect(prefs.set).toHaveBeenCalledWith({ name: 'Quarto' });
  });

  it('finishes once for a double tap on "Abrir o controle"', async () => {
    await mount();
    let release!: () => void;
    store.refreshTvs.mockReturnValue(new Promise<void>((done) => (release = done)));
    await toDone();
    button('Abrir o controle')?.click();
    button('Abrir o controle')?.click();
    release();
    await settle();
    expect(store.refreshTvs).toHaveBeenCalledTimes(1);
    expect(finished).toBe(1);
  });

  it('still closes when the list cannot be read on finish', async () => {
    await mount();
    store.refreshTvs.mockRejectedValue(new Error('offline'));
    await toDone();
    button('Abrir o controle')?.click();
    await settle();
    expect(finished).toBe(1);
  });

  describe('when the typed nickname cannot be saved', () => {
    const NOT_SAVED = 'Não deu para salvar o nome agora. Tente de novo.';
    const nick = () => root.querySelector<HTMLInputElement>('#tv-add-nick')!;
    const type = (value: string) => {
      nick().value = value;
      nick().dispatchEvent(new Event('input'));
    };

    it('keeps the typed nickname and says so when the new TV is not in the list', async () => {
      await mount();
      await toDone();
      type('Quarto');
      button('Abrir o controle')?.click();
      await settle();
      expect(finished).toBe(0);
      expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toBe(NOT_SAVED);
      expect(nick().value).toBe('Quarto');
      expect(prefs.set).not.toHaveBeenCalled();

      listNewTv();
      expect(button('Abrir o controle')?.disabled).toBe(false);
      button('Abrir o controle')?.click();
      await settle();
      expect(prefs.set).toHaveBeenCalledWith({ name: 'Quarto' });
      expect(finished).toBe(1);
      expect(text()).not.toContain(NOT_SAVED);
    });

    it('keeps the step open when the list read fails, and closes once the nickname is erased', async () => {
      await mount();
      store.refreshTvs.mockRejectedValue(new Error('offline'));
      await toDone();
      type('Quarto');
      button('Abrir o controle')?.click();
      await settle();
      expect(finished).toBe(0);
      expect(text()).toContain(NOT_SAVED);

      type('');
      button('Abrir o controle')?.click();
      await settle();
      expect(prefs.set).not.toHaveBeenCalled();
      expect(finished).toBe(1);
    });
  });

  it('does not finish again when "Abrir o controle" is tapped while the panel leaves', async () => {
    await mount();
    listNewTv();
    await toDone();
    button('Abrir o controle')?.click();
    await settle();
    expect(finished).toBe(1);
    expect(button('Abrir o controle')?.disabled).toBe(true);
    button('Abrir o controle')?.click();
    await settle();
    expect(store.refreshTvs).toHaveBeenCalledTimes(1);
    expect(store.selectTv).toHaveBeenCalledTimes(1);
    expect(finished).toBe(1);
  });

  describe('focus inside a step', () => {
    const focused = () => document.activeElement as HTMLElement | null;
    const flush = async () => {
      await settle();
      await fixture.whenStable();
    };

    afterEach(() => root?.remove());

    it('moves the focus to the question when the Samsung prompt ends without an answer', async () => {
      api.permissionNeeded.mockResolvedValue(false);
      let expire!: (granted: boolean) => void;
      permission.waitForGrant.mockReturnValue(new Promise((done) => (expire = done)));
      await mount();
      document.body.appendChild(root);
      await toAccept();
      button(CONFIRM)?.focus();
      expect(focused()?.textContent?.trim()).toBe(CONFIRM);
      expire(false);
      await flush();
      expect(focused()?.textContent?.trim()).toBe('O aviso sumiu da TV');
    });

    it('keeps the focus in the step when the confirm button goes away while the prompt is tracked', async () => {
      api.permissionNeeded.mockResolvedValue(false);
      let poll!: () => Promise<boolean>;
      permission.waitForGrant.mockImplementation((check: () => Promise<boolean>) => {
        poll = check;
        return new Promise(() => undefined);
      });
      await mount();
      document.body.appendChild(root);
      await toAccept();
      button(CONFIRM)?.focus();
      expect(focused()?.textContent?.trim()).toBe(CONFIRM);
      api.permissionNeeded.mockResolvedValue(true);
      await poll();
      await flush();
      expect(button(CONFIRM)).toBeUndefined();
      expect(root.contains(focused())).toBe(true);
    });

    it('moves the focus to the code field once the Android TV shows the code', async () => {
      await mount([ANDROID]);
      document.body.appendChild(root);
      await toAccept();
      await flush();
      expect(focused()?.id).toBe('tv-add-code');
    });

    it('keeps the focus in the step when a scan is retried and fails again', async () => {
      api.scan.mockResolvedValue({ status: 'offline', items: [] });
      await mount();
      document.body.appendChild(root);
      button('Procurar de novo')?.focus();
      let answer!: (value: unknown) => void;
      api.scan.mockReturnValue(new Promise((done) => (answer = done)));
      button('Procurar de novo')?.click();
      await flush();
      // O botão tocado sumiu com a procura: o foco fica no passo, não cai no fundo da página.
      expect(focused()?.classList.contains('step-title')).toBe(true);
      answer({ status: 'busy', items: [] });
      await flush();
      expect(focused()?.textContent?.trim()).toBe('O PC já está procurando');
    });
  });

  it('connects the TV the person picks', async () => {
    await mount([SAMSUNG, ANDROID]);
    await toAccept(1);
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'TCL C7');
    expect(title()).toBe('Digite o código da TV');
  });

  it('drops the pending pairing when the screen closes during the code', async () => {
    await mount([ANDROID]);
    await toAccept();
    expect(root.querySelector('#tv-add-code')).not.toBeNull();
    fixture.destroy();
    expect(api.cancelPair).toHaveBeenCalledWith('nova');
  });

  it('says when no compatible TV answered, and searches by another PC', async () => {
    await mount([]);
    expect(title()).toBe('Nenhuma TV encontrada');
    expect(cards()).toHaveLength(0);
    expect(button('Procurar de novo')).toBeDefined();
    await openWays();
    way('pc-da-sala').click();
    await settle();
    expect(api.scan).toHaveBeenLastCalledWith('agente-casa');
  });

  it.each([
    ['unsupported', 'O PC precisa de atualização'],
    ['busy', 'O PC já está procurando'],
    ['failed', 'A procura falhou'],
  ])('explains a %s scan in the title, with what to do', async (status, message) => {
    api.scan.mockResolvedValue({ status, items: [] });
    await mount();
    expect(title()).toBe(message);
    expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toMatch(/^.+\.$/);
  });

  it('keeps the countdown out of the live region', async () => {
    await mount();
    await toAccept();
    expect(root.querySelector('.time')?.closest('[role="status"]')).toBeNull();
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Aguardando você aceitar na TV',
    );
  });

  it('shows the search while the PCs are read', async () => {
    api.pcs.mockReturnValue(new Promise(() => undefined));
    await mount();
    expect(title()).toBe('Procurando TVs');
    expect(root.querySelector('.view')?.getAttribute('aria-busy')).toBe('true');
    expect(who()).toBeNull();
  });

  it('searches by the other PC when this one already has a TV, and not by it again', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    expect(button('Tentar de novo')).toBeUndefined();
    button('Usar pc-da-sala')?.click();
    await settle();
    expect(screen()).toBe('1');
    expect(api.scan).toHaveBeenLastCalledWith('agente-casa');
    expect(api.create).toHaveBeenCalledTimes(1);
    await openWays();
    expect(way('pc-de-casa-2').getAttribute('aria-disabled')).toBe('true');
    expect(way('pc-de-casa-2').textContent).toContain('Este PC já controla uma TV.');
  });

  it('goes back from a PC that turned out to have a TV to what still works', async () => {
    api.pcs.mockResolvedValue([{ slug: 'pc-casa', name: 'pc-de-casa-2', online: true }]);
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    button('Entendi')?.click();
    await settle();
    expect(title()).toBe('Ligue um PC da casa');
    expect(api.scan).toHaveBeenCalledTimes(1);
  });

  it('lists a Roku the PC found under its brand and connects it without a prompt on the TV', async () => {
    await mount([{ id: 'r1', kind: 'roku', name: null, controlled: true }]);
    expect(names()).toEqual(['Roku']);
    await toAccept();
    expect(permission.ask).not.toHaveBeenCalled();
    expect(text()).toContain('TV conectada');
  });

  describe('who else uses the new TV', () => {
    const asAccount = (role: 'owner' | 'guest') =>
      TestBed.inject(SessionState).setUser({
        id: 'me',
        email: 'me@example.com',
        displayName: 'Alice',
        role,
        permissions: ['module:tv', 'tv:control'],
      });
    const toPeople = async (role: 'owner' | 'guest' = 'owner') => {
      store.refreshTvs.mockImplementation(async () => {
        store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('nova', { isOwner: true })]);
      });
      await mount();
      asAccount(role);
      await toDone();
      button('Abrir o controle')!.click();
      await settle();
    };

    afterEach(() => localStorage.clear());

    it('asks as the last step, with the TV already in use, and one touch skips it', async () => {
      share.hasPeople.mockResolvedValue(true);
      await toPeople();
      expect(title()).toBe('Quem Mais Usa Esta TV?');
      expect(store.selectTv).toHaveBeenCalledWith('nova');
      expect(share.people).toHaveBeenCalledWith('nova');
      expect(finished).toBe(0);

      button('Agora Não')!.click();
      await settle();
      expect(finished).toBe(1);
      expect(share.changeMembers).not.toHaveBeenCalled();
    });

    it('opens the control once the people are saved', async () => {
      share.hasPeople.mockResolvedValue(true);
      await toPeople();
      await settle();
      root.querySelector<HTMLInputElement>('app-tv-people-list [role="switch"]')!.click();
      await settle();
      button('Salvar')!.click();
      await settle();
      expect(share.changeMembers).toHaveBeenCalledExactlyOnceWith('nova', new Map([['b', true]]));
      expect(finished).toBe(1);
    });

    it.each([
      ['nobody else has an account', () => share.hasPeople.mockResolvedValue(false)],
      [
        'the answer has not come',
        () => share.hasPeople.mockReturnValue(new Promise(() => undefined)),
      ],
      ['the reading failed', () => share.hasPeople.mockRejectedValue(new Error('x'))],
    ])('goes straight to the control when %s', async (_, prepare) => {
      prepare();
      await toPeople();
      expect(finished).toBe(1);
      expect(share.people).not.toHaveBeenCalled();
    });

    it('never asks about another TV when the new one did not come in the list', async () => {
      share.hasPeople.mockResolvedValue(true);
      store.tvs.set([makeTv('casa', { isDefault: true, isOwner: true })]);
      await mount();
      asAccount('owner');
      await toDone();
      store.refreshTvs.mockRejectedValue(new Error('x'));
      button('Abrir o controle')!.click();
      await settle();
      expect(share.people).not.toHaveBeenCalled();
      expect(finished).toBe(1);
    });

    it('never asks who is not the administrator', async () => {
      share.hasPeople.mockResolvedValue(true);
      await toPeople('guest');
      expect(share.hasPeople).not.toHaveBeenCalled();
      expect(finished).toBe(1);
    });
  });
});
