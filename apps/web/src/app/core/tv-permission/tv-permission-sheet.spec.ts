import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { SessionState } from '../session/session-state';
import { TvPermissionSheet } from './tv-permission-sheet';
import { TV_CHOICE_RIGHT } from './tv-choice';
import { GRANT_TIMEOUT_MS, PermissionAsk, TvPermissionService } from './tv-permission.service';
import { TvPromptLease } from './tv-prompt-lease';
import { TvWaitingRequests, WAITING_REQUEST_MS } from './tv-waiting-requests';

describe('TvPermissionSheet', () => {
  const service = {
    ask: vi.fn(),
    waitForGrant: vi.fn(),
    acceptReader: vi.fn(),
    follow: <T>(work: () => Promise<T>) => work(),
    accepted: signal<string | null>(null),
  };
  const leases = { hold: vi.fn() };
  /** Ordem do que aconteceu: o texto na tela, o aval, o pedido. */
  let order: string[];
  let lost: ReturnType<typeof signal<boolean>>;
  let onLost: (() => void) | undefined;
  let release: ReturnType<typeof vi.fn>;
  const WAITING = 'Quando o pedido aparecer, aperte OK no controle dela.';

  const providers = () => [
    { provide: TvPermissionService, useValue: service },
    { provide: TvPromptLease, useValue: leases },
  ];

  beforeEach(() => {
    order = [];
    lost = signal(false);
    release = vi.fn(() => order.push('release'));
    onLost = undefined;
    leases.hold.mockReset().mockImplementation(async (_tv: string, cb?: () => void) => {
      order.push(`lease:${document.querySelector('#tv-permission-text')?.textContent?.trim()}`);
      onLost = cb;
      return { lost: lost.asReadonly(), release };
    });
    service.ask.mockReset().mockImplementation(async () => {
      order.push('request');
      return 'asked' satisfies PermissionAsk;
    });
    service.waitForGrant.mockReset().mockResolvedValue(true);
    service.acceptReader.mockReset().mockReturnValue(() => Promise.resolve(true));
    service.accepted.set(null);
    TestBed.configureTestingModule({
      providers: [
        ...providers(),
        {
          provide: SessionState,
          useValue: { accountId: () => 'ana' },
        },
      ],
    });
  });
  afterEach(() => localStorage.removeItem('uniover.tv.waiting.ana'));

  async function render(options: { askNow?: boolean; closeAfterMs?: number } = {}) {
    const fixture = TestBed.createComponent(TvPermissionSheet);
    fixture.componentRef.setInput('tvId', 'tv-2');
    fixture.componentRef.setInput('tvName', 'Raphael');
    for (const [name, value] of Object.entries(options)) fixture.componentRef.setInput(name, value);
    const asking: number[] = [];
    fixture.componentInstance.asking.subscribe(() => asking.push(1));
    const later: number[] = [];
    const closed: boolean[] = [];
    fixture.componentInstance.later.subscribe(() => later.push(1));
    fixture.componentInstance.closed.subscribe((granted) => closed.push(granted));
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    fixture.detectChanges();
    await settle();
    const el = fixture.nativeElement as HTMLElement;
    const button = (text: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === text,
      )!;
    return { fixture, el, button, settle, asking, later, closed };
  }

  it('opens as a modal sheet with one short sentence and two buttons', async () => {
    const { el, button } = await render();
    const dialog = el.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Permissão da TV');
    expect(el.querySelector('#tv-permission-text')?.textContent?.trim()).toBe(
      'A TV vai mostrar um pedido para você aceitar com OK no controle dela.',
    );
    expect(button('Pedir Agora')).toBeDefined();
    expect(button('Depois')).toBeDefined();
    expect(dialog.getAttribute('aria-labelledby')).toBe('tv-permission-title');
    expect(service.ask).not.toHaveBeenCalled();
  });

  it('always says which TV it is about', async () => {
    const { el, button, settle } = await render();
    expect(el.querySelector('.tv-name')?.textContent?.trim()).toBe('Raphael');
    service.ask.mockResolvedValue('unreachable');
    button('Pedir Agora').click();
    await settle();
    expect(el.querySelector('.tv-name')?.textContent?.trim()).toBe('Raphael');
  });

  describe('opened by the tap that was the request', () => {
    it('sends exactly one request by itself, after the text is on screen', async () => {
      const { el, settle, asking } = await render({ askNow: true });
      await settle();
      expect(order.slice(0, 2)).toEqual([`lease:${WAITING}`, 'request']);
      expect(leases.hold).toHaveBeenCalledOnce();
      expect(service.ask).toHaveBeenCalledOnce();
      expect(asking).toEqual([1]);
      expect(el.querySelector('h2')?.textContent?.trim()).toBe('Pronto');
    });

    it('is born waiting, with no first screen in between', () => {
      const fixture = TestBed.createComponent(TvPermissionSheet);
      fixture.componentRef.setInput('tvId', 'tv-2');
      fixture.componentRef.setInput('tvName', 'Raphael');
      fixture.componentRef.setInput('askNow', true);
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('h2')?.textContent?.trim()).toBe('Aceite na TV');
      expect(el.querySelector('app-tv-scene')?.getAttribute('data-scene')).toBe('allow');
    });

    it('closing during the request releases the lease and follows nothing', async () => {
      let answer!: (outcome: PermissionAsk) => void;
      service.ask.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const { button, settle, closed } = await render({ askNow: true });
      await settle();
      expect(service.ask).toHaveBeenCalledOnce();
      button('Depois').click();
      await settle();
      expect(release).toHaveBeenCalled();
      expect(closed).toEqual([false]);
      answer('asked');
      await settle();
      expect(service.waitForGrant).not.toHaveBeenCalled();
    });
  });

  it('closes by itself a short moment after the accept', async () => {
    const { settle, closed, later } = await render({ askNow: true, closeAfterMs: 30 });
    await settle();
    expect(closed).toEqual([]);
    await vi.waitFor(() => expect(closed).toEqual([true]));
    expect(later).toEqual([]);
  });

  it('keeps one TV from the first screen to the end, and draws each phase', async () => {
    service.waitForGrant.mockResolvedValueOnce(false);
    const { el, button, settle } = await render();
    const drawing = el.querySelector('app-tv-scene')!;
    const tv = el.querySelector('app-tv-scene .big')!;
    const seen = [drawing.getAttribute('data-scene')];
    button('Pedir Agora').click();
    await settle();
    seen.push(drawing.getAttribute('data-scene'));
    button('Tentar de Novo').click();
    await settle();
    seen.push(drawing.getAttribute('data-scene'));
    expect(seen).toEqual(['preview', 'expired', 'done']);
    expect(el.querySelector('app-tv-scene .big')).toBe(tv);
  });

  it('draws the time left from the deadline of the accept', async () => {
    const view = await render();
    pendingWaits();
    vi.useFakeTimers();
    try {
      view.button('Pedir Agora').click();
      await vi.advanceTimersByTimeAsync(300);
      view.fixture.detectChanges();
      expect(view.el.querySelectorAll('.piece.gone')).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(GRANT_TIMEOUT_MS / 2);
      view.fixture.detectChanges();
      expect(view.el.querySelectorAll('.piece.gone')).toHaveLength(18);
      expect(service.waitForGrant.mock.calls[0][1]).toMatchObject({ timeoutMs: GRANT_TIMEOUT_MS });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the focus inside when the button that had it leaves', async () => {
    pendingWaits();
    const { button, settle } = await render();
    button('Pedir Agora').focus();
    button('Pedir Agora').click();
    await settle();
    expect(document.activeElement).toBe(button('Depois'));
  });

  it('Pedir Agora asks once, waits for the accept and ends with Pronto', async () => {
    const { el, button, settle, closed } = await render();
    button('Pedir Agora').click();
    await settle();
    expect(service.ask).toHaveBeenCalledOnce();
    expect(service.ask).toHaveBeenCalledWith('tv-2');
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Pronto');
    button('Fechar').click();
    await settle();
    expect(closed).toEqual([true]);
  });

  it('shows Aceite na TV while the accept is pending and cannot ask twice', async () => {
    let finish!: (granted: boolean) => void;
    service.waitForGrant.mockReturnValue(new Promise<boolean>((resolve) => (finish = resolve)));
    const { el, button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Aceite na TV');
    expect(button('Pedir Agora')).toBeUndefined();
    expect(button('Tentar de Novo')).toBeUndefined();
    expect(service.ask).toHaveBeenCalledOnce();
    finish(true);
    await settle();
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Pronto');
  });

  describe('when the PC still holds the previous request', () => {
    async function askBusy(answers: PermissionAsk[]) {
      vi.useRealTimers();
      const view = await render();
      for (const answer of answers) service.ask.mockResolvedValueOnce(answer);
      vi.useFakeTimers();
      view.button('Pedir Agora').click();
      await vi.advanceTimersByTimeAsync(300);
      return view;
    }
    const title = (view: { fixture: { detectChanges(): void }; el: HTMLElement }) => {
      view.fixture.detectChanges();
      return view.el.querySelector('h2')?.textContent?.trim();
    };

    afterEach(() => vi.useRealTimers());

    it('asks again until the PC takes the new request, under the same lease', async () => {
      const view = await askBusy(['busy', 'busy', 'asked']);
      expect(service.waitForGrant).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3000);
      expect(service.ask).toHaveBeenCalledTimes(3);
      expect(leases.hold).toHaveBeenCalledOnce();
      expect(title(view)).toBe('Pronto');
    });

    it('asks again while the lease is on its way to the PC, and ends when it never gets there', async () => {
      const view = await askBusy(['noscreen', 'asked']);
      await vi.advanceTimersByTimeAsync(1500);
      expect(service.ask).toHaveBeenCalledTimes(2);
      expect(title(view)).toBe('Pronto');
      view.fixture.destroy();

      service.ask.mockReset().mockResolvedValue('noscreen');
      service.waitForGrant.mockClear();
      const other = await askBusy([]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(service.waitForGrant).not.toHaveBeenCalled();
      expect(title(other)).toBe('Pedido sem Resposta');
    });

    it('keeps waiting when the notice stays on the TV screen: its accept counts', async () => {
      service.ask.mockResolvedValue('busy');
      const view = await askBusy([]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(service.ask.mock.calls.length).toBeLessThan(8);
      expect(service.waitForGrant).toHaveBeenCalledOnce();
      expect(title(view)).toBe('Pronto');
    });

    it('asks no more once the person left', async () => {
      service.ask.mockResolvedValue('busy');
      const view = await askBusy([]);
      view.fixture.destroy();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(service.ask).toHaveBeenCalledOnce();
    });
  });

  it('uses the reader it was given to follow the accept', async () => {
    const reader = vi.fn().mockResolvedValue(false);
    const { fixture, button, settle } = await render();
    fixture.componentRef.setInput('stillNeeded', reader);
    fixture.detectChanges();
    button('Pedir Agora').click();
    await settle();
    const given = service.waitForGrant.mock.calls[0][0] as () => Promise<boolean>;
    await given();
    expect(reader).toHaveBeenCalledOnce();
    expect(service.acceptReader).not.toHaveBeenCalled();
  });

  it.each([
    [
      'unreachable',
      'A TV Não Respondeu',
      'O pedido vai aparecer quando a TV ligar. Deixe o UniOver aberto.',
      'Cancelar Pedido',
    ],
    [
      'standby',
      'A TV Está Desligada',
      'O pedido vai aparecer quando a TV ligar. Deixe o UniOver aberto.',
      'Cancelar Pedido',
    ],
    ['offline', 'Pedido sem Resposta', 'Espere um instante e tente de novo.', 'Tentar de Novo'],
    ['noanswer', 'Pedido sem Resposta', 'Espere um instante e tente de novo.', 'Tentar de Novo'],
    [
      'unsupported',
      'Pedido Indisponível',
      'Atualize o UniOver no computador da TV e peça de novo.',
      null,
    ],
    ['failed', 'Não Deu Certo', 'Espere um instante e tente de novo.', 'Tentar de Novo'],
  ] satisfies [PermissionAsk, string, string, string | null][])(
    'explains %s and does not wait for an accept',
    async (outcome, title, text, retry) => {
      service.ask.mockResolvedValue(outcome);
      const { el, button, settle } = await render();
      button('Pedir Agora').click();
      await settle();
      expect(el.querySelector('h2')?.textContent?.trim()).toBe(title);
      expect(el.querySelector('#tv-permission-text')?.textContent?.trim()).toBe(text);
      expect(service.waitForGrant).not.toHaveBeenCalled();
      if (retry) expect(button(retry)).toBeDefined();
    },
  );

  it('offers another try when nobody accepts in time, and the second ask reaches the API', async () => {
    service.waitForGrant.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { el, button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Ninguém Aceitou na TV');
    button('Tentar de Novo').click();
    await settle();
    expect(service.ask).toHaveBeenCalledTimes(2);
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Pronto');
  });

  it('Depois tells the host to hide the TV for this visit', async () => {
    const { button, settle, later, closed } = await render();
    button('Depois').click();
    await settle();
    expect(later).toEqual([1]);
    expect(closed).toEqual([false]);
  });

  it('Esc counts as Depois', async () => {
    const { el, settle, later, closed } = await render();
    el.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    await settle();
    expect(later).toEqual([1]);
    expect(closed).toEqual([false]);
  });

  it('puts the waiting text on screen first, then opens the lease, then asks the TV', async () => {
    const { button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    expect(order.slice(0, 2)).toEqual([`lease:${WAITING}`, 'request']);
    expect(leases.hold).toHaveBeenCalledWith('tv-2', expect.any(Function));
  });

  it('holds the lease while waiting and releases it on grant', async () => {
    let finish!: (granted: boolean) => void;
    service.waitForGrant.mockReturnValue(new Promise<boolean>((resolve) => (finish = resolve)));
    const { button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    expect(release).not.toHaveBeenCalled();
    finish(true);
    await settle();
    expect(release).toHaveBeenCalledOnce();
  });

  it('releases the lease when the request fails, and when nobody accepts', async () => {
    service.ask.mockResolvedValueOnce('failed');
    const { el, button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    expect(release).toHaveBeenCalledOnce();
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Não Deu Certo');
    service.waitForGrant.mockResolvedValueOnce(false);
    button('Tentar de Novo').click();
    await settle();
    expect(release).toHaveBeenCalledTimes(2);
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Ninguém Aceitou na TV');
  });

  it('releases the lease when the person leaves while waiting', async () => {
    service.waitForGrant.mockReturnValue(new Promise<boolean>(() => undefined));
    const { button, settle, later } = await render();
    button('Pedir Agora').click();
    await settle();
    button('Depois').click();
    await settle();
    expect(release).toHaveBeenCalled();
    expect(later).toEqual([1]);
  });

  /** Cada espera aberta deixa aqui a sua condição de parada. */
  function pendingWaits(): (() => boolean)[] {
    const stops: (() => boolean)[] = [];
    service.waitForGrant.mockImplementation((_check: unknown, options: { stop: () => boolean }) => {
      stops.push(options.stop);
      return new Promise<boolean>(() => undefined);
    });
    return stops;
  }

  it('leaving while waiting stops the check of the accept', async () => {
    const stops = pendingWaits();
    const { button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    expect(stops[0]()).toBe(false);
    button('Depois').click();
    await settle();
    expect(stops[0]()).toBe(true);
  });

  it('a new wait stops the one before it', async () => {
    const stops = pendingWaits();
    const { button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    onLost?.();
    await settle();
    button('Tentar de Novo').click();
    await settle();
    expect(stops[0]()).toBe(true);
    expect(stops[1]()).toBe(false);
  });

  it('destroying the sheet stops the wait and releases the lease', async () => {
    const stops = pendingWaits();
    const { fixture, button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    fixture.destroy();
    expect(stops[0]()).toBe(true);
    expect(release).toHaveBeenCalled();
  });

  it('asks nothing when the sheet is destroyed while the lease opens', async () => {
    let open!: () => void;
    leases.hold.mockReturnValue(
      new Promise((resolve) => (open = () => resolve({ lost: lost.asReadonly(), release }))),
    );
    const { fixture, button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    fixture.destroy();
    open();
    await new Promise((done) => setTimeout(done));
    expect(service.ask).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalled();
  });

  it('a lost lease (tab in the background) stops the wait and offers Tentar de Novo', async () => {
    let stop!: () => boolean;
    service.waitForGrant.mockImplementation((_check: unknown, options: { stop: () => boolean }) => {
      stop = options.stop;
      return new Promise<boolean>(() => undefined);
    });
    const { el, button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    expect(stop()).toBe(false);
    lost.set(true);
    onLost?.();
    await settle();
    expect(stop()).toBe(true);
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Ninguém Aceitou na TV');
    expect(button('Tentar de Novo')).toBeDefined();
  });

  it('the wait that ends after a lost lease does not close the open steps', async () => {
    let end!: (granted: boolean) => void;
    service.waitForGrant.mockReturnValue(new Promise<boolean>((resolve) => (end = resolve)));
    const { button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    lost.set(true);
    onLost?.();
    await settle();
    button('Como liberar na TV').click();
    end(false);
    await settle();
    expect(button('Como liberar na TV').getAttribute('aria-expanded')).toBe('true');
  });

  it('asks nothing when the lease is already lost', async () => {
    lost.set(true);
    const { el, button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    expect(service.ask).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Ninguém Aceitou na TV');
    expect(button('Tentar de Novo')).toBeDefined();
  });

  it('nothing reaches the TV nor the lease without the tap', async () => {
    await render();
    expect(leases.hold).not.toHaveBeenCalled();
    expect(service.ask).not.toHaveBeenCalled();
  });

  it('says where to allow it on the TV when nobody accepted', async () => {
    service.waitForGrant.mockResolvedValueOnce(false);
    const { el, button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    const steps = el.querySelector('.steps')!;
    expect(steps.classList).not.toContain('on');
    button('Como liberar na TV').click();
    await settle();
    expect(steps.classList).toContain('on');
    expect(button('Como liberar na TV').getAttribute('aria-expanded')).toBe('true');
    for (const part of [
      'nada apareceu ou a TV recusou',
      'Gerenciador de Conexão de Dispositivos',
      'Lista de Dispositivos',
    ]) {
      expect(steps.textContent).toContain(part);
    }
  });

  describe('a step that never answers', () => {
    /** The sheet is drawn with the real clock; only the request runs on the fake one. */
    async function askAndWait(stuck: ReturnType<typeof vi.fn>) {
      const view = await render();
      stuck.mockReturnValueOnce(new Promise(() => undefined));
      vi.useFakeTimers();
      try {
        view.button('Pedir Agora').click();
        await vi.advanceTimersByTimeAsync(44_000);
        view.fixture.detectChanges();
        expect(view.el.querySelector('h2')?.textContent?.trim()).toBe('Aceite na TV');
        await vi.advanceTimersByTimeAsync(2_000);
        view.fixture.detectChanges();
      } finally {
        vi.useRealTimers();
      }
      return view;
    }

    it.each([
      ['the lease', leases.hold],
      ['the request', service.ask],
    ])('ends in the right text inside the limit, and the next try works: %s', async (_, stuck) => {
      const { el, button, settle } = await askAndWait(stuck);
      expect(el.querySelector('h2')?.textContent?.trim()).toBe('Pedido sem Resposta');
      const asked = service.ask.mock.calls.length;
      button('Tentar de Novo').click();
      await settle();
      expect(service.ask).toHaveBeenCalledTimes(asked + 1);
      expect(el.querySelector('h2')?.textContent?.trim()).toBe('Pronto');
    });
  });

  it('a lease that opens after the end is let go and does not touch the new try', async () => {
    let open!: () => void;
    const late = vi.fn();
    leases.hold.mockReturnValueOnce(
      new Promise((resolve) => (open = () => resolve({ lost: lost.asReadonly(), release: late }))),
    );
    service.waitForGrant.mockReturnValue(new Promise<boolean>(() => undefined));
    const { button, settle } = await render();
    button('Pedir Agora').click();
    await settle();
    const cancelled = leases.hold.mock.calls[0][1] as () => void;
    cancelled();
    await settle();
    button('Tentar de Novo').click();
    await settle();
    open();
    await settle();
    expect(late).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
    button('Depois').click();
    await settle();
    expect(release).toHaveBeenCalled();
    expect(service.ask).toHaveBeenCalledOnce();
  });

  describe('a request that waits for the TV', () => {
    const requests = () => TestBed.inject(TvWaitingRequests);
    const title = (el: HTMLElement) => el.querySelector('h2')?.textContent?.trim();

    it.each(['unreachable', 'standby'] as const)(
      'is kept when the answer is %s',
      async (answer) => {
        service.ask.mockResolvedValue(answer);
        const { button, settle, later } = await render({ askNow: true });
        await settle();
        expect(requests().all()).toMatchObject([{ tvId: 'tv-2', name: 'Raphael' }]);
        expect(requests().take('tv-2')).toBe(true);
        button('Fechar').click();
        await settle();
        expect(requests().all()).toHaveLength(1);
        expect(later).toEqual([1]);
      },
    );

    it('is kept also when the screen goes to the background before the answer', async () => {
      let answer!: (outcome: PermissionAsk) => void;
      service.ask.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const { el, settle } = await render({ askNow: true });
      lost.set(true);
      onLost?.();
      answer('standby');
      await settle();
      expect(requests().all()).toHaveLength(1);
      expect(title(el)).toBe('A TV Está Desligada');
    });

    it.each(['failed', 'noanswer', 'unsupported'] as const)('is not made by %s', async (answer) => {
      service.ask.mockResolvedValue(answer);
      const { settle } = await render({ askNow: true });
      await settle();
      expect(requests().all()).toEqual([]);
    });

    it('opens saying that it waits, asks nothing, and can be cancelled', async () => {
      requests().keep({ tvId: 'tv-2', name: 'Raphael' });
      const { el, button, settle, closed } = await render();
      expect(title(el)).toBe('Esperando a TV Ligar');
      button('Cancelar Pedido').click();
      await settle();
      expect(requests().all()).toEqual([]);
      expect(service.ask).not.toHaveBeenCalled();
      expect(closed).toEqual([false]);
    });

    it('says that it ended, and forgets it when the person leaves', async () => {
      TestBed.overrideProvider(WAITING_REQUEST_MS, { useValue: 1000 });
      requests().keep({ tvId: 'tv-2', name: 'Raphael' });
      const { el, button, settle } = await render();
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2000 });
      requests().reread();
      vi.useRealTimers();
      await settle();
      expect(title(el)).toBe('O Pedido Venceu');
      expect(button('Pedir Agora')).toBeDefined();
      button('Depois').click();
      await settle();
      expect(requests().all()).toEqual([]);
    });

    it('ends when a new request reaches the TV', async () => {
      requests().keep({ tvId: 'tv-2', name: 'Raphael' });
      const { settle } = await render({ askNow: true });
      await settle();
      expect(requests().all()).toEqual([]);
    });

    it('follows the one that reached the TV in the same sheet, with its lease, and asks nothing', async () => {
      const stops = pendingWaits();
      requests().keep({ tvId: 'tv-2', name: 'Raphael' });
      const { fixture, el, button, settle } = await render();
      const stillNeeded = () => Promise.resolve(true);
      const lease = { lost: lost.asReadonly(), release };
      fixture.componentRef.setInput('delivered', {
        tvId: 'tv-2',
        name: 'Raphael',
        lease,
        stillNeeded,
      });
      await settle();
      expect(title(el)).toBe('Aceite na TV');
      expect(service.waitForGrant.mock.calls[0][0]).toBe(stillNeeded);
      expect(leases.hold).not.toHaveBeenCalled();
      expect(service.ask).not.toHaveBeenCalled();
      lost.set(true);
      await settle();
      expect(stops[0]()).toBe(true);
      expect(title(el)).toBe('Ninguém Aceitou na TV');
      expect(button('Tentar de Novo')).toBeDefined();
    });

    it('ends well when the TV accepts in another way', async () => {
      requests().keep({ tvId: 'tv-2', name: 'Raphael' });
      const { el, settle } = await render();
      service.accepted.set('tv-2');
      await settle();
      expect(title(el)).toBe('Pronto');
    });
  });

  describe('a PC on another TV', () => {
    const TITLE = 'O PC Está em Outra TV';

    async function refused(mayChoose: boolean) {
      const right = vi.fn().mockResolvedValue(mayChoose);
      TestBed.overrideProvider(TV_CHOICE_RIGHT, { useValue: right });
      service.ask.mockResolvedValue('elsewhere' satisfies PermissionAsk);
      const view = await render();
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      view.button('Pedir Agora').click();
      await view.settle();
      expect(view.el.querySelector('h2')?.textContent?.trim()).toBe(TITLE);
      expect(right).toHaveBeenCalledWith('tv-2');
      expect(service.waitForGrant).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalled();
      const words = () => view.el.querySelector('#tv-permission-text')?.textContent?.trim();
      return { ...view, navigate, words };
    }

    it('opens the choice of the TV only by a tap of who may choose it', async () => {
      const { button, words, navigate, later, settle } = await refused(true);
      expect(words()).toBe('Escolha esta TV e tente de novo.');
      expect(navigate).not.toHaveBeenCalled();
      button('Escolher Esta TV').click();
      await settle();
      await vi.waitFor(() =>
        expect(navigate).toHaveBeenCalledWith(['/tv'], { queryParams: { escolher: 'tv-2' } }),
      );
      // The sheet does not come back on top of the choice.
      expect(later).toHaveLength(1);
    });

    it('tells who may not choose it to ask who takes care of the PC, with no button for it', async () => {
      const { button, words } = await refused(false);
      expect(words()).toBe('Peça a quem cuida do PC para escolher esta TV.');
      expect(button('Escolher Esta TV')).toBeUndefined();
      expect(button('Tentar de Novo')).toBeUndefined();
      expect(button('Fechar')).toBeDefined();
    });
  });
});
