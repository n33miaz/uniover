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
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { TvAddFlowState } from '../data/tv-add-flow';
import { TvAddFlow } from './tv-add-flow';

describe('TvAddFlow', () => {
  const SAMSUNG: AddFoundTv = { id: 'n1', kind: 'samsung', name: 'Samsung UN50', controlled: true };
  const OTHER: AddFoundTv = { id: 'n2', kind: 'android', name: 'TCL S65', controlled: false };
  const ANDROID: AddFoundTv = { id: 'n3', kind: 'android', name: 'TCL C7', controlled: true };
  const CONFIRM = 'Já apertei Permitir';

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
    store = createFakeTvStore();
    store.tvs.set([makeTv('casa', { isDefault: true })]);
  });

  const mount = async (found?: AddFoundTv[], allowSeconds?: number, stayOnIntro = false) => {
    if (found) api.scan.mockResolvedValue({ status: 'ok', items: found });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvAddApi, useValue: api },
        { provide: TvPermissionService, useValue: permission },
        { provide: TvPrefs, useValue: prefs },
        { provide: TvStore, useValue: store },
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
    finished = 0;
    fixture.componentInstance.finished.subscribe(() => finished++);
    fixture.detectChanges();
    root = fixture.nativeElement;
    await settle();
    if (!stayOnIntro) {
      button('Começar')?.click();
      await settle();
    }
  };

  const toAccept = async () => {
    button('Procurar TVs')?.click();
    await settle();
    button('Conectar esta TV')?.click();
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

  it('opens on how it works, with the phone, PC and TV drawing, and "Começar" goes to the PCs', async () => {
    await mount(undefined, undefined, true);
    expect(text()).toContain('Passo 1 de 6');
    expect(text()).toContain('A TV é conectada pelo PC da sua casa');
    expect(root.querySelector('svg.scene')?.getAttribute('role')).toBe('img');
    expect(root.querySelector('button.back')).toBeNull();
    expect(root.querySelector('[role="radio"]')).toBeNull();
    button('Começar')?.click();
    await settle();
    expect(text()).toContain('Passo 2 de 6');
    expect(text()).toContain('Por onde conectar a TV?');
  });

  describe('for an account that is not the administrator', () => {
    const OWN = { slug: 'pc-ana', name: 'pc-da-ana', online: true, tvId: 'tv-ana' };
    const EMPTY = { slug: 'pc-novo', name: 'pc-novo', online: true, tvId: null };
    const NO_TV = 'Este PC não tem uma TV no UniOver.';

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
      await mount(found, undefined, true);
      signIn(permissions);
      button('Começar')?.click();
      await settle();
    };
    const radio = (name: string) =>
      [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((item) =>
        item.textContent?.includes(name),
      )!;

    it('says in the row that an own PC has no TV, and keeps it out of the choice', async () => {
      await mountOwn([EMPTY, OWN], [SAMSUNG]);
      expect(radio('pc-novo').disabled).toBe(true);
      expect(radio('pc-novo').textContent).toContain(NO_TV);
      expect(radio('pc-da-ana').disabled).toBe(false);
      expect(radio('pc-da-ana').getAttribute('aria-checked')).toBe('true');
      expect(radio('pc-da-ana').textContent).not.toContain(NO_TV);
      expect(root.querySelector('a[href="/conectar"]')).not.toBeNull();
    });

    it('offers no search and does not ask to turn a PC on when none has a TV', async () => {
      await mountOwn([EMPTY], [SAMSUNG]);
      expect(text()).toContain(NO_TV);
      expect(text()).not.toContain('Nenhum PC está ligado agora');
      expect(button('Procurar TVs')?.disabled ?? true).toBe(true);
    });

    it('explains the missing permission in place of the button, before the TV changes', async () => {
      await mountOwn([OWN], [{ ...SAMSUNG, controlled: false }], ['module:tv', 'tv:launch']);
      button('Procurar TVs')?.click();
      await settle();
      expect(root.querySelector('.bad[role="status"]')?.textContent).toContain(
        'Sua conta não pode controlar a TV',
      );
      expect(button('Conectar esta TV')).toBeUndefined();
      expect(api.select).not.toHaveBeenCalled();
    });

    it('says the nickname is only for the account', async () => {
      const roku: AddFoundTv = { ...SAMSUNG, kind: 'roku' };
      await mountOwn([OWN], [roku]);
      api.scan.mockResolvedValueOnce({ status: 'ok', items: [{ ...roku, controlled: false }] });
      await toAccept();
      expect(text()).toContain('Só você vê.');
      expect(text()).not.toContain('Todos que usam esta TV veem');
    });
  });

  describe('without a PC that can be chosen', () => {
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
      await mount(undefined, undefined, true);
    };
    const title = () => root.querySelector('.step-title')?.textContent?.trim();
    const start = async () => {
      button('Começar')?.click();
      await settle();
    };
    const primary = () =>
      [...root.querySelectorAll('.ui-btn.primary')].map((item) => item.textContent?.trim());
    const computer = () => root.querySelector('a[href="/conectar"]');

    it('leads an Android browser to the app, and says why', async () => {
      await on(ANDROID_UA);
      expect(title()).toBe('O celular conecta a TV direto');
      expect(root.querySelector('svg.scene')?.textContent).not.toContain('PC');
      await start();
      expect(text()).toContain('O celular conecta a TV direto pelo app Android');
      expect(primary()).toEqual(['Baixar o app']);
      expect(root.querySelector('.ui-btn.primary')?.getAttribute('href')).toBe('/instalar');
      expect(computer()?.textContent?.trim()).toBe('Usar um computador da casa');
      expect(computer()?.classList.contains('primary')).toBe(false);
    });

    it('opens the app where the browser can, with the install page for who does not have it', async () => {
      await on(ANDROID_UA, [], false);
      await start();
      expect(primary()).toEqual(['Abrir ou baixar o app']);
      button('Abrir ou baixar o app')!.click();
      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/^intent:\/\/[^/]+\/tv#Intent;.*%2Finstalar%3F/),
      );
    });

    it('asks for the new version inside an app that does not connect TVs', async () => {
      await on(`${ANDROID_UA} UniOverApp/0.1.0`);
      await start();
      expect(text()).toContain('Baixe a versão nova');
      expect(primary()).toEqual(['Baixar o app']);
    });

    it.each([
      ['iPhone', IPHONE_UA],
      ['computer', COMPUTER_UA],
    ])('says on an %s what connects a TV, and never sends the person away', async (_, agent) => {
      await on(agent);
      expect(title()).toBe('Um aparelho conecta a TV');
      await start();
      expect(text()).toContain('pelo app Android ou por um computador que fica em casa');
      expect(primary()).toEqual([]);
      expect(computer()?.textContent?.trim()).toBe('Usar um computador da casa');
    });

    it('offers the same with the PCs of the account off, without hiding them', async () => {
      await on(ANDROID_UA, [{ slug: 'pc-casa', name: 'pc-de-casa', online: false }]);
      expect(title()).toBe('A TV é conectada pelo PC da sua casa');
      await start();
      expect(text()).toContain('Nenhum PC está ligado agora');
      expect(root.querySelectorAll('[role="radio"]')).toHaveLength(1);
      expect(primary()).toEqual(['Baixar o app']);
    });
  });

  describe('in the app, by this phone', () => {
    const mountPhone = (found: AddFoundTv[], stayOnIntro = false) => {
      api.pcs.mockResolvedValue([{ slug: PHONE_PC, name: 'Este celular', online: true }]);
      return mount(found, undefined, stayOnIntro);
    };
    const help = () =>
      [...root.querySelectorAll('.help li')].map((item) => item.textContent?.trim());

    it('says the phone connects the TV alone, and searches from it', async () => {
      await mountPhone([OTHER], true);
      expect(text()).toContain('O celular conecta a TV direto');
      expect(root.querySelector('svg.scene')?.getAttribute('aria-label')).toBe(
        'Celular e TV na mesma rede Wi-Fi',
      );
      button('Começar')?.click();
      await settle();
      const radio = root.querySelector('[role="radio"][aria-checked="true"]');
      expect(radio?.textContent).toContain('Este celular');
      button('Procurar TVs')?.click();
      await settle();
      expect(api.scan).toHaveBeenCalledWith(PHONE_PC);
    });

    it('helps when no TV answers, with one button that searches again', async () => {
      await mountPhone([]);
      button('Procurar TVs')?.click();
      await settle();
      expect(root.querySelector('.step-title')?.textContent?.trim()).toBe('Nenhuma TV encontrada');
      expect(help()).toHaveLength(3);
      expect(help().join(' ')).toMatch(/TV ligada.*visitantes.*dados móveis.*2,4 GHz e 5 GHz/);
      expect(root.querySelectorAll('.step button')).toHaveLength(1);
      button('Procurar de novo')?.click();
      await settle();
      expect(api.scan).toHaveBeenCalledTimes(2);
    });

    it('gives the same help when the search fails, and blames no PC', async () => {
      await mountPhone([]);
      api.scan.mockRejectedValue(new Error('no_network'));
      button('Procurar TVs')?.click();
      await settle();
      expect(help()).toHaveLength(3);
      expect(root.querySelector('.step')?.textContent).not.toContain('PC');
      expect(root.querySelectorAll('.step button')).toHaveLength(1);
    });
  });

  it('goes back from the PCs to how it works', async () => {
    await mount();
    root.querySelector<HTMLButtonElement>('button.back')?.click();
    await settle();
    expect(text()).toContain('A TV é conectada pelo PC da sua casa');
  });

  it('starts on the PC step: any PC that is on can be chosen, one with a TV reconnects it', async () => {
    await mount();
    expect(text()).toContain('Passo 2 de 6');
    const radios = [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(
      radios.map((item) => [
        item.querySelector('.ui-row-title')?.textContent?.trim(),
        item.querySelector('.ui-chip')?.textContent?.trim(),
      ]),
    ).toEqual([
      ['pc-do-escritorio', undefined],
      ['pc-de-casa-2', undefined],
      ['pc-da-sala', undefined],
    ]);
    expect(radios.map((item) => item.disabled)).toEqual([true, false, false]);
    expect(radios[1].getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('a')?.getAttribute('href')).toBe('/conectar');
  });

  it('offers to read the PCs again when the list fails', async () => {
    api.pcs.mockRejectedValueOnce(new Error('offline'));
    await mount();
    expect(text()).toContain('Não deu para ler os PCs agora.');
    expect(button('Procurar TVs')?.disabled).toBe(true);
    button('Tentar de Novo')?.click();
    await settle();
    expect(api.pcs).toHaveBeenCalledTimes(2);
    expect(root.querySelectorAll('[role="radio"]')).toHaveLength(3);
  });

  it('keeps the focus in the step when the PC list is read again', async () => {
    api.pcs.mockRejectedValueOnce(new Error('offline'));
    await mount();
    document.body.appendChild(root);
    api.pcs.mockReturnValueOnce(new Promise(() => undefined));
    const retry = button('Tentar de Novo')!;
    retry.focus();
    retry.click();
    await settle();
    await new Promise((done) => setTimeout(done, 0));
    expect(root.contains(document.activeElement)).toBe(true);
    root.remove();
  });

  it('scans with the chosen PC and offers every TV it found, none of them grey', async () => {
    await mount();
    let resolve!: (value: unknown) => void;
    api.scan.mockReturnValue(new Promise((done) => (resolve = done)));
    button('Procurar TVs')?.click();
    await settle();
    expect(api.scan).toHaveBeenCalledWith('pc-casa');
    expect(root.querySelector('.radar')).not.toBeNull();
    expect(text()).toContain('pc-de-casa-2 está procurando');

    resolve({ status: 'ok', items: [SAMSUNG, OTHER] });
    await settle();
    expect(text()).toContain('Passo 4 de 6');
    const radios = [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.map((item) => item.disabled)).toEqual([false, false]);
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    expect(button('Conectar esta TV')?.disabled).toBe(false);
  });

  it.each([
    ['a PC', 'agente-casa'],
    ['this phone', PHONE_PC],
  ])('says in one sentence that every TV is connected, searching by %s', async (_, slug) => {
    api.pcs.mockResolvedValue([{ slug, name: 'aparelho', online: true }]);
    await mount([{ ...SAMSUNG, kind: 'roku' }]);
    if (slug === PHONE_PC) {
      vi.spyOn(TestBed.inject(PhoneTvs), 'find').mockReturnValue({
        status: { needsPairing: false },
      } as PhoneTv);
    }
    button('Procurar TVs')?.click();
    await settle();
    const step = root.querySelector('.step')!;
    expect(step.querySelector('.step-title')?.textContent?.trim()).toBe(
      'Todas as TVs desta rede já estão conectadas.',
    );
    expect(step.querySelectorAll('p, li')).toHaveLength(0);
    expect([...step.querySelectorAll('button')].map((item) => item.textContent?.trim())).toEqual([
      'Procurar de novo',
    ]);
    button('Procurar de novo')?.click();
    await settle();
    expect(api.scan).toHaveBeenCalledTimes(2);
  });

  it('tells apart two found TVs with the same name', async () => {
    const plain = (id: string): AddFoundTv => ({
      id,
      kind: 'android',
      name: null,
      controlled: false,
    });
    await mount([plain('b'), plain('a'), OTHER]);
    button('Procurar TVs')?.click();
    await settle();
    const titles = [...root.querySelectorAll('[role="radio"] .ui-row-title')];
    expect(titles.map((item) => item.textContent?.trim())).toEqual([
      'Android TV 2',
      'Android TV 1',
      'TCL S65',
    ]);
  });

  it('explains a scan that did not work and offers to scan again', async () => {
    await mount();
    api.scan.mockResolvedValue({ status: 'offline', items: [] });
    button('Procurar TVs')?.click();
    await settle();
    expect(text()).toContain('O PC ficou sem conexão');
    api.scan.mockResolvedValue({ status: 'ok', items: [SAMSUNG] });
    button('Procurar de novo')?.click();
    await settle();
    expect(text()).toContain('TVs encontradas');
  });

  it('shows no badge on the TVs found, not even on one the connector does not control', async () => {
    await mount();
    button('Procurar TVs')?.click();
    await settle();
    expect(root.querySelectorAll('[role="radio"]')).toHaveLength(2);
    expect(root.querySelector('[role="radio"] .ui-chip')).toBeNull();
    expect(text()).not.toContain('Outra TV');
  });

  it('picks the only TV found even when the PC does not drive it yet, with no installer step', async () => {
    await mount([OTHER]);
    button('Procurar TVs')?.click();
    await settle();
    const radio = root.querySelector<HTMLButtonElement>('[role="radio"]')!;
    expect(radio.disabled).toBe(false);
    expect(radio.getAttribute('aria-checked')).toBe('true');
    expect(button('Conectar esta TV')?.disabled).toBe(false);
    expect(text()).toContain('pc-de-casa-2 vai passar a controlar esta TV');
    expect(text()).not.toContain('instalador');
  });

  it('switches the PC to a TV it does not drive yet, then asks that TV to accept', async () => {
    await mount([SAMSUNG, OTHER]);
    button('Procurar TVs')?.click();
    await settle();
    root.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1].click();
    fixture.detectChanges();
    let switched!: (value: unknown) => void;
    api.select.mockReturnValue(new Promise((done) => (switched = done)));
    api.scan.mockResolvedValue({
      status: 'ok',
      items: [
        { ...SAMSUNG, controlled: false },
        { ...OTHER, controlled: true },
      ],
    });
    button('Conectar esta TV')?.click();
    await settle();
    expect(api.select).toHaveBeenCalledWith('pc-casa', 'n2');
    expect(text()).toContain('pc-de-casa-2 está passando a controlar esta TV');
    // Nothing is asked on the TV while the PC switches: the heading must not tell the person to accept there yet.
    expect(root.querySelector('.step-title')?.textContent?.trim()).toBe('Trocando a TV do PC');
    switched('ok');
    await settle();
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'TCL S65');
    expect(text()).toContain('Mostrar o código na TV');
  });

  it('asks the new TV to accept when the PC already had a TV in the app', async () => {
    store.tvs.set([makeTv('casa', { isDefault: true, agentSlug: 'pc-casa' })]);
    await mount([SAMSUNG, OTHER]);
    root.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1].click();
    fixture.detectChanges();
    button('Procurar TVs')?.click();
    await settle();
    root.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1].click();
    fixture.detectChanges();
    api.scan.mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
    button('Conectar esta TV')?.click();
    await settle();
    expect(api.create).not.toHaveBeenCalled();
    expect(text()).toContain('Mostrar o código na TV');
    button('Mostrar o código na TV')?.click();
    await settle();
    expect(api.pair).toHaveBeenCalledWith('casa', undefined);
  });

  it('says the chosen TV left the network and offers to search again', async () => {
    await mount([OTHER]);
    api.select.mockResolvedValue('not_found');
    await toAccept();
    expect(text()).toContain('A TV não apareceu mais na rede do PC');
    button('Procurar de novo')?.click();
    await settle();
    expect(text()).toContain('TVs encontradas');
  });

  it('says what to do when the PC cannot switch TVs', async () => {
    await mount([OTHER]);
    api.select.mockResolvedValue('unsupported');
    await toAccept();
    expect(text()).toContain('O conector deste PC é antigo');
    api.select.mockResolvedValue('offline');
    button('Tentar de Novo')?.click();
    await settle();
    expect(text()).toContain('O PC ficou sem conexão');
  });

  it('says so when the PC never shows the chosen TV as its own after switching', async () => {
    await mount([OTHER]);
    fixture.componentRef.injector.get(TvAddFlowState).switchMs = 0;
    await toAccept();
    expect(text()).toContain('O PC não confirmou a troca de TV');
    expect(api.create).not.toHaveBeenCalled();
  });

  it('drops a confirmation search the PC holds while it restarts and searches again', async () => {
    await mount([OTHER]);
    const state = fixture.componentRef.injector.get(TvAddFlowState);
    state.switchScanMs = 10;
    state.switchPollMs = 0;
    button('Procurar TVs')?.click();
    await settle();
    // The first confirmation search reaches the closing connector and never answers; the next one sees the switch.
    api.scan
      .mockReturnValueOnce(new Promise(() => undefined))
      .mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
    button('Conectar esta TV')?.click();
    await settle();
    // Well under the 40 s a step waits: only the short deadline of each confirmation search lets this pass.
    await vi.waitFor(() => expect(api.create).toHaveBeenCalledWith('pc-casa', 'TCL S65'), {
      timeout: 2_000,
    });
    expect(api.scan).toHaveBeenNthCalledWith(2, 'pc-casa', 10);
    expect(text()).not.toContain('O PC não respondeu a tempo');
  });

  it('reads the PCs again when none is on, without leaving the flow', async () => {
    api.pcs.mockResolvedValueOnce([{ slug: 'pc-casa', name: 'pc-de-casa-2', online: false }]);
    await mount();
    expect(text()).toContain('Nenhum PC está ligado agora');
    expect(button('Procurar TVs')).toBeUndefined();
    button('Atualizar a lista')?.click();
    await settle();
    expect(api.pcs).toHaveBeenCalledTimes(2);
    expect(button('Procurar TVs')?.disabled).toBe(false);
  });

  it('says the PC did not answer the scan in time and offers to scan again', async () => {
    await mount();
    fixture.componentRef.setInput('stepWaitMs', 10);
    fixture.detectChanges();
    api.scan.mockReturnValueOnce(new Promise(() => undefined));
    button('Procurar TVs')?.click();
    await new Promise((done) => setTimeout(done, 30));
    await settle();
    expect(text()).toContain('O PC não respondeu a tempo');
    button('Procurar de novo')?.click();
    await settle();
    expect(text()).toContain('TVs encontradas');
  });

  it('moves the focus to the title of each new step, not on the first one', async () => {
    await mount();
    document.body.appendChild(root);
    try {
      expect(document.activeElement?.classList.contains('step-title')).toBe(false);
      button('Procurar TVs')?.click();
      await settle();
      await fixture.whenStable();
      expect(document.activeElement?.textContent?.trim()).toBe('TVs encontradas');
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
    expect(text()).toContain('Aceite o aviso na TV');
    expect(root.querySelector('.ring')?.textContent?.trim()).toBe('60');
  });

  it('waits as long as the allowSeconds input says', async () => {
    await mount([SAMSUNG], 5);
    await toAccept();
    expect(permission.waitForGrant).toHaveBeenCalledWith(expect.any(Function), {
      timeoutMs: 5000,
      stop: expect.any(Function),
    });
    expect(root.querySelector('.ring')?.textContent?.trim()).toBe('5');
  });

  it('counts the seconds down while it waits', async () => {
    vi.useFakeTimers();
    try {
      await mount();
      await toAccept();
      vi.advanceTimersByTime(3000);
      fixture.detectChanges();
      expect(root.querySelector('.ring')?.textContent?.trim()).toBe('57');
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
    expect(text()).toContain('Passo 6 de 6');
    expect(root.querySelector('.ring')).toBeNull();
  });

  it('hides the confirmation once the API shows the prompt as pending', async () => {
    await mount();
    permission.waitForGrant.mockImplementation(async (stillNeeded: () => Promise<boolean>) => {
      await stillNeeded();
      return new Promise(() => undefined);
    });
    await toAccept();
    expect(api.permissionNeeded).toHaveBeenCalledWith('nova');
    expect(root.querySelector('.ring')).not.toBeNull();
    expect(button(CONFIRM)).toBeUndefined();
  });

  it('asks the person to confirm when the prompt ended and the API never showed it', async () => {
    await mount();
    api.permissionNeeded.mockResolvedValue(false);
    pollTimes(2);
    await toAccept();
    expect(text()).toContain('O aviso sumiu da TV');
    expect(text()).not.toContain('O aviso expirou');
    button('Mostrar o aviso de novo')?.click();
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
    expect(text()).toContain('O aviso expirou');
    expect(button(CONFIRM)).toBeUndefined();
    api.permissionNeeded.mockResolvedValueOnce(true).mockResolvedValue(false);
    pollTimes(3);
    button('Tentar de Novo')?.click();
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
    button('Mostrar o código na TV')?.click();
    await settle();
    expect(api.pair).toHaveBeenCalledWith('nova', undefined);
    const field = root.querySelector<HTMLInputElement>('#tv-add-code')!;
    expect(button('Conectar')?.disabled).toBe(true);
    field.value = 'a3-f0 9c';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(field.value).toBe('A3F09C');
    button('Conectar')?.click();
    await settle();
    expect(api.pair).toHaveBeenLastCalledWith('nova', 'A3F09C');
    expect(text()).toContain('TV conectada');
  });

  it('drops the pending pairing when the person goes back from the code', async () => {
    await mount([ANDROID]);
    await toAccept();
    button('Mostrar o código na TV')?.click();
    await settle();
    root.querySelector<HTMLButtonElement>('button.back')?.click();
    await settle();
    expect(api.cancelPair).toHaveBeenCalledWith('nova');
    expect(text()).toContain('TVs encontradas');
  });

  it('says when the PC already has a TV', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    expect(text()).toContain('Este PC já tem uma TV');
  });

  it('says when the TV does not answer the PC and asks again on retry', async () => {
    await mount();
    permission.ask.mockResolvedValueOnce('unreachable');
    await toAccept();
    expect(text()).toContain('A TV não respondeu ao PC');
    button('Tentar de Novo')?.click();
    await settle();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(permission.ask).toHaveBeenCalledTimes(2);
    expect(root.querySelector('.ring')).not.toBeNull();
  });

  it('switches the remote to the new TV and keeps the nickname on finish', async () => {
    await mount();
    listNewTv();
    await toDone();
    const nick = root.querySelector<HTMLInputElement>('#tv-add-nick')!;
    expect(nick.maxLength).toBe(20);
    nick.value = ' Sala ';
    nick.dispatchEvent(new Event('input'));
    button('Concluir')?.click();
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
    expect(text()).toContain('Samsung UN50');
    button('Concluir')?.click();
    await settle();
    expect(prefs.set).not.toHaveBeenCalled();
    expect(finished).toBe(1);
  });

  it('finishes once for a double tap on "Concluir"', async () => {
    await mount();
    let release!: () => void;
    store.refreshTvs.mockReturnValue(new Promise<void>((done) => (release = done)));
    await toDone();
    button('Concluir')?.click();
    button('Concluir')?.click();
    release();
    await settle();
    expect(store.refreshTvs).toHaveBeenCalledTimes(1);
    expect(finished).toBe(1);
  });

  it('still closes when the list cannot be read on finish', async () => {
    await mount();
    store.refreshTvs.mockRejectedValue(new Error('offline'));
    await toDone();
    button('Concluir')?.click();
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
      button('Concluir')?.click();
      await settle();
      expect(finished).toBe(0);
      expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toBe(NOT_SAVED);
      expect(nick().value).toBe('Quarto');
      expect(prefs.set).not.toHaveBeenCalled();

      listNewTv();
      expect(button('Concluir')?.disabled).toBe(false);
      button('Concluir')?.click();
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
      button('Concluir')?.click();
      await settle();
      expect(finished).toBe(0);
      expect(text()).toContain(NOT_SAVED);

      type('');
      button('Concluir')?.click();
      await settle();
      expect(prefs.set).not.toHaveBeenCalled();
      expect(finished).toBe(1);
    });
  });

  it('does not finish again when "Concluir" is tapped while the panel leaves', async () => {
    await mount();
    listNewTv();
    await toDone();
    button('Concluir')?.click();
    await settle();
    expect(finished).toBe(1);
    expect(button('Concluir')?.disabled).toBe(true);
    button('Concluir')?.click();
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
      expect(text()).toContain('O aviso sumiu da TV');
      expect(focused()?.tagName).toBe('P');
      expect(focused()?.textContent).toContain('O aviso sumiu da TV');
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
      button('Mostrar o código na TV')?.focus();
      button('Mostrar o código na TV')?.click();
      await flush();
      expect(focused()?.id).toBe('tv-add-code');
    });

    it('keeps the focus in the step when a scan is retried and fails again', async () => {
      api.scan.mockResolvedValue({ status: 'offline', items: [] });
      await mount();
      document.body.appendChild(root);
      button('Procurar TVs')?.click();
      await flush();
      button('Procurar de novo')?.focus();
      let answer!: (value: unknown) => void;
      api.scan.mockReturnValue(new Promise((done) => (answer = done)));
      button('Procurar de novo')?.click();
      await flush();
      // O botão tocado sumiu com a procura: o foco fica no passo, não cai no fundo da página.
      expect(focused()?.classList.contains('step-title')).toBe(true);
      answer({ status: 'busy', items: [] });
      await flush();
      expect(focused()?.getAttribute('role')).toBe('alert');
      expect(focused()?.textContent).toContain('O PC já está procurando');
    });
  });

  it('scans with the PC the person picks', async () => {
    api.pcs.mockResolvedValue([
      { slug: 'pc-casa', name: 'pc-de-casa-2', online: true },
      { slug: 'pc-quarto', name: 'pc-do-quarto', online: true },
    ]);
    await mount();
    const radios = [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    radios[1].click();
    fixture.detectChanges();
    expect(radios.map((item) => item.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    button('Procurar TVs')?.click();
    await settle();
    expect(api.scan).toHaveBeenCalledWith('pc-quarto');
  });

  it('connects the TV the person picks', async () => {
    await mount([SAMSUNG, ANDROID]);
    button('Procurar TVs')?.click();
    await settle();
    root.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1].click();
    fixture.detectChanges();
    button('Conectar esta TV')?.click();
    await settle();
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'TCL C7');
    expect(text()).toContain('Digite o código da TV');
  });

  it('moves the choice with the arrow keys and keeps one radio in the tab order', async () => {
    await mount([SAMSUNG, OTHER, ANDROID]);
    button('Procurar TVs')?.click();
    await settle();
    document.body.appendChild(root);
    try {
      const radios = () => [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      expect(radios().map((item) => item.tabIndex)).toEqual([0, -1, -1]);
      radios()[0].focus();
      radios()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      fixture.detectChanges();
      // Toda TV achada pode ser escolhida: a seta passa por todas.
      expect(radios()[1].getAttribute('aria-checked')).toBe('true');
      expect(document.activeElement).toBe(radios()[1]);
      expect(radios().map((item) => item.tabIndex)).toEqual([-1, 0, -1]);
      radios()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      fixture.detectChanges();
      radios()[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      fixture.detectChanges();
      expect(radios()[0].getAttribute('aria-checked')).toBe('true');
      radios()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      fixture.detectChanges();
      expect(radios()[2].getAttribute('aria-checked')).toBe('true');
    } finally {
      root.remove();
    }
  });

  it('wraps ArrowUp to the last radio when the focus is on the group itself', async () => {
    await mount([SAMSUNG, OTHER, ANDROID]);
    button('Procurar TVs')?.click();
    await settle();
    document.body.appendChild(root);
    try {
      const radios = [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      const group = root.querySelector<HTMLElement>('[role="radiogroup"]')!;
      group.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      fixture.detectChanges();
      expect(radios[2].getAttribute('aria-checked')).toBe('true');
      group.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      fixture.detectChanges();
      expect(radios[0].getAttribute('aria-checked')).toBe('true');
    } finally {
      root.remove();
    }
  });

  it('drops the pending pairing when the screen closes during the code', async () => {
    await mount([ANDROID]);
    await toAccept();
    button('Mostrar o código na TV')?.click();
    await settle();
    expect(root.querySelector('#tv-add-code')).not.toBeNull();
    fixture.destroy();
    expect(api.cancelPair).toHaveBeenCalledWith('nova');
  });

  it('sends the code with Enter in the field', async () => {
    await mount([ANDROID]);
    await toAccept();
    button('Mostrar o código na TV')?.click();
    await settle();
    const field = root.querySelector<HTMLInputElement>('#tv-add-code')!;
    field.value = 'A3F09C';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle();
    expect(api.pair).toHaveBeenLastCalledWith('nova', 'A3F09C');
    expect(text()).toContain('TV conectada');
  });

  it('says when no compatible TV answered', async () => {
    await mount([]);
    button('Procurar TVs')?.click();
    await settle();
    expect(text()).toContain('Nenhuma TV compatível respondeu');
    expect(root.querySelector('[role="radiogroup"]')).toBeNull();
    expect(button('Conectar esta TV')).toBeUndefined();
    expect(button('Procurar de novo')).toBeDefined();
    button('Escolher outro PC')?.click();
    await settle();
    expect(text()).toContain('Por onde conectar a TV?');
  });

  it.each([
    ['unsupported', 'O conector deste PC é antigo e não procura TVs'],
    ['busy', 'O PC já está procurando'],
    ['failed', 'A procura falhou'],
  ])('explains a %s scan and titles the step as not finished', async (status, message) => {
    api.scan.mockResolvedValue({ status, items: [] });
    await mount();
    button('Procurar TVs')?.click();
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(root.querySelector('.step-title')?.textContent?.trim()).toBe('A procura não terminou');
  });

  it('keeps the countdown out of the live region', async () => {
    await mount();
    await toAccept();
    expect(root.querySelector('.ring')?.closest('[role="status"]')).toBeNull();
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Aguardando você aceitar na TV',
    );
  });

  it('shows no empty list when the account has no PC, and reads the PCs as a status', async () => {
    let answer!: (list: unknown[]) => void;
    api.pcs.mockReturnValue(new Promise((done) => (answer = done)));
    await mount();
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Lendo os PCs');
    expect(root.querySelectorAll('app-loading-frame .ui-skeleton').length).toBeGreaterThan(0);
    answer([]);
    await settle();
    expect(root.querySelector('[role="radiogroup"]')).toBeNull();
    expect(root.querySelector('a[href="/conectar"]')).not.toBeNull();
  });

  it('sends the person back to the PC step when the PC already has a TV', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    expect(button('Tentar de Novo')).toBeUndefined();
    button('Escolher outro PC')?.click();
    await settle();
    expect(text()).toContain('Passo 2 de 6');
    expect(api.create).toHaveBeenCalledTimes(1);
    // The rejected PC is no longer selected, so "Procurar TVs" cannot repeat the same failure.
    expect(button('Procurar TVs')?.disabled).toBe(true);
  });

  it('keeps the scan off after going back from a PC that turned out to have a TV', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    root.querySelector<HTMLButtonElement>('button.back')?.click();
    await settle();
    expect(text()).toContain('Por onde conectar a TV?');
    expect(button('Procurar TVs')?.disabled).toBe(true);
  });

  it('keeps the other PC reachable by keyboard after the chosen one turns out to have a TV', async () => {
    api.pcs.mockResolvedValue([
      { slug: 'pc-casa', name: 'pc-de-casa-2', online: true },
      { slug: 'pc-quarto', name: 'pc-do-quarto', online: true },
    ]);
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    button('Escolher outro PC')?.click();
    await settle();
    const radios = [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const named = (name: string) => radios.find((radio) => radio.textContent?.includes(name))!;
    expect(named('pc-de-casa-2').disabled).toBe(true);
    expect(radios.filter((radio) => radio.getAttribute('tabindex') === '0')).toEqual([
      named('pc-do-quarto'),
    ]);
    named('pc-do-quarto').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    await settle();
    expect(named('pc-do-quarto').getAttribute('aria-checked')).toBe('true');
    expect(button('Procurar TVs')?.disabled).toBe(false);
  });

  it('lists a Roku the PC found under its brand and connects it without a prompt on the TV', async () => {
    await mount([{ id: 'r1', kind: 'roku', name: null, controlled: true }]);
    button('Procurar TVs')?.click();
    await settle();
    const radio = root.querySelector<HTMLButtonElement>('[role="radio"]')!;
    expect(radio.textContent).toContain('Roku');
    expect(radio.getAttribute('aria-checked')).toBe('true');
    button('Conectar esta TV')?.click();
    await settle();
    expect(permission.ask).not.toHaveBeenCalled();
    expect(text()).toContain('TV conectada');
  });
});
