import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { StepUpService } from '../../../core/auth/step-up/step-up.service';
import { PcChoice } from '../../../core/direct/pc-choice';
import { FakeConnection } from '../data/pc-direct-test-kit';
import { PC_RTC_FACTORY } from '../data/pc-direct';
import { PrelogonApi } from './prelogon.page-api';
import { PRELOGON_POLL_MS, PrelogonPage } from './prelogon.page';

const PC = 'a1';
const SECRET = 'Marca-9f3!';

describe('PrelogonPage', () => {
  const steps: string[] = [];
  const connections: FakeConnection[] = [];
  const api = { own: vi.fn(), available: vi.fn(), open: vi.fn(), approve: vi.fn() };
  const confirm = vi.fn();
  const cancel = vi.fn();
  const choose = vi.fn();
  const gone = vi.fn();
  let logged: unknown[][] = [];

  beforeEach(() => {
    steps.length = 0;
    connections.length = 0;
    logged = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args));
    }
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    api.own.mockReset().mockResolvedValue({ name: 'PC de casa', connected: false });
    api.available.mockReset().mockResolvedValue(true);
    api.open.mockReset().mockImplementation(() => {
      steps.push('offer');
      return Promise.resolve({ sessionId: 's1', sdp: 'ANSWER', token: 'tok' });
    });
    api.approve.mockReset().mockImplementation(() => {
      steps.push('approval');
      return Promise.resolve({ accepted: true });
    });
    confirm.mockReset().mockImplementation(() => {
      steps.push('passkey');
      return Promise.resolve(true);
    });
    cancel.mockReset();
    choose.mockReset();
    gone.mockReset().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'pc', component: PrelogonPage },
          { path: 'fim', children: [] },
        ]),
        { provide: PrelogonApi, useValue: api },
        { provide: StepUpService, useValue: { confirm, cancel, gone } },
        { provide: PcChoice, useValue: { choose } },
        {
          provide: PC_RTC_FACTORY,
          useValue: () => {
            steps.push('connection');
            const connection = new FakeConnection();
            connections.push(connection);
            return connection as unknown as RTCPeerConnection;
          },
        },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function render(state?: Record<string, unknown>) {
    const harness = await RouterTestingHarness.create();
    const router = TestBed.inject(Router);
    if (state) {
      await router.navigateByUrl(`/pc?entrada=${PC}`, { state });
      harness.detectChanges();
    } else await harness.navigateByUrl(`/pc?entrada=${PC}`);
    const el = () => harness.routeNativeElement as HTMLElement;
    const settle = async () => {
      for (let turn = 0; turn < 5; turn++) {
        await vi.advanceTimersByTimeAsync(0);
        harness.detectChanges();
      }
    };
    await settle();
    const text = () => el().textContent?.replace(/\s+/g, ' ') ?? '';
    const action = () => el().querySelector<HTMLButtonElement>('button.open');
    const field = () => el().querySelector<HTMLInputElement>('input');
    const channel = () => connections.at(-1)!.channel('screen');
    const goLive = async () => {
      action()!.click();
      await settle();
      channel().open();
      channel().receive({
        k: 's.mon',
        monitors: [{ id: 1, primary: true, width: 1280, height: 720 }],
        layout: 1,
      });
      await settle();
    };
    const type = async (value: string) => {
      field()!.value = value;
      field()!.dispatchEvent(new InputEvent('input'));
      await settle();
    };
    const typed = () => channel().sent.filter((message) => message['k'] === 'cmd');
    return { router, el, settle, text, action, field, channel, goLive, type, typed };
  }

  /** The passkey dialog stays open until the test answers it. */
  function holdPasskey() {
    let answer!: (ok: boolean) => void;
    confirm.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    return (ok: boolean) => answer(ok);
  }

  it('asks for the passkey of this connection, and approves and shows nothing before it', async () => {
    const answer = holdPasskey();
    const { action, settle, field, el } = await render();
    expect(action()?.textContent?.trim()).toBe('Abrir Tela de Entrada');

    action()!.click();
    await settle();
    expect(confirm).toHaveBeenCalledExactlyOnceWith('devices.pc-prelogon', 's1');
    expect(steps).toEqual(['connection', 'offer']);
    expect(api.approve).not.toHaveBeenCalled();
    expect(field()).toBeNull();

    answer(false);
    await settle();
    expect(connections).toHaveLength(1);
    expect(connections[0].closed).toBe(true);
    expect(api.approve).not.toHaveBeenCalled();
    expect(el().querySelector('canvas')).toBeNull();
    expect(action()).not.toBeNull();
  });

  it('asks for another passkey confirmation for the next connection', async () => {
    const { goLive, channel, settle, action } = await render();
    await goLive();
    channel().close();
    await settle();
    api.open.mockResolvedValue({ sessionId: 's2', sdp: 'ANSWER' });
    action()!.click();
    await settle();
    expect(confirm.mock.calls).toEqual([
      ['devices.pc-prelogon', 's1'],
      ['devices.pc-prelogon', 's2'],
    ]);
    expect(api.approve).toHaveBeenLastCalledWith(PC, 's2');
  });

  it('waits for the passkey as long as it takes, and only then for the screen', async () => {
    const answer = holdPasskey();
    const { action, settle } = await render();
    action()!.click();
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(connections[0].closed).toBe(false);

    answer(true);
    await settle();
    expect(api.approve).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(19_000);
    expect(connections[0].closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connections[0].closed).toBe(true);
  });

  it('closes the passkey dialog when the connection ends under it', async () => {
    const answer = holdPasskey();
    const { action, settle, channel, text } = await render();
    action()!.click();
    await settle();
    expect(cancel).not.toHaveBeenCalled();
    channel().close();
    await settle();
    expect(cancel).toHaveBeenCalledOnce();
    expect(text()).toContain('Não foi possível abrir a tela de entrada.');

    answer(true);
    await settle();
    expect(api.approve).not.toHaveBeenCalled();
  });

  it('closes the passkey dialog and the connection when the person leaves', async () => {
    holdPasskey();
    const { action, settle, router } = await render();
    action()!.click();
    await settle();
    await router.navigateByUrl('/fim');
    expect(cancel).toHaveBeenCalledOnce();
    expect(connections[0].closed).toBe(true);
  });

  it('asks for the passkey once and then opens the screen and the typing', async () => {
    const { goLive, field, el, channel } = await render();
    await goLive();
    expect(steps).toEqual(['connection', 'offer', 'passkey', 'approval']);
    expect(api.approve).toHaveBeenCalledExactlyOnceWith(PC, 's1');
    expect(channel().sent[0]).toEqual({ k: 'auth', token: 'tok' });
    expect(channel().last('s.get')).toMatchObject({ monitor: 1, width: 1280 });
    expect(field()).not.toBeNull();
    expect(document.activeElement).toBe(field());
    expect(el().querySelector('canvas')?.getAttribute('aria-label')).toBe(
      'Tela de entrada do Windows',
    );
  });

  it('focuses the typing only after the passkey dialog left', async () => {
    let left!: () => void;
    gone.mockReturnValue(new Promise<void>((resolve) => (left = resolve)));
    const { goLive, field, settle } = await render();
    await goLive();
    expect(document.activeElement).not.toBe(field());
    left();
    await settle();
    expect(document.activeElement).toBe(field());
  });

  it('goes straight to the passkey when the person came from the action of the computer', async () => {
    await render({ prelogon: true });
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('does not send an auth message when the answer brings no token', async () => {
    api.open.mockResolvedValue({ sessionId: 's1', sdp: 'ANSWER' });
    const { goLive, channel, field } = await render();
    await goLive();
    expect(channel().last('auth')).toBeUndefined();
    expect(field()).not.toBeNull();
  });

  it('offers only the screen and the typing', async () => {
    const { goLive, el, channel, text } = await render();
    await goLive();
    expect(connections[0].channels.map(({ label }) => label)).toEqual(['screen']);
    expect(el().querySelectorAll('a')).toHaveLength(0);
    const names = Array.from(el().querySelectorAll('button'), (b) =>
      (b.getAttribute('aria-label') ?? b.textContent ?? '').trim(),
    );
    expect(names).toEqual(['Esc (Escape)', 'Tab', 'Para cima', 'Para baixo', 'Apagar', 'Enter']);
    for (const button of Array.from(el().querySelectorAll('button'))) button.click();
    const kinds = channel()
      .sent.filter(({ k }) => k === 'cmd')
      .map(({ t, b }) => [t, b]);
    expect(kinds).toEqual(
      ['ESCAPE', 'TAB', 'UP', 'DOWN', 'BACKSPACE', 'ENTER'].map((key) => ['pc.key.v1', { key }]),
    );
    expect(text()).toContain('só a tela de entrada');
    expect(text()).toContain('senha em todas as contas');
  });

  it('sends the typed text only by the direct channel and keeps none of it', async () => {
    const { goLive, type, typed, field, el, channel } = await render();
    await goLive();
    await type(SECRET);
    expect(typed().map(({ t, b }) => [t, b])).toEqual([['pc.text.v1', { text: SECRET }]]);
    expect(field()!.value).toBe('');
    expect(field()!.type).toBe('password');

    channel().receive({ k: 'ack', i: 'c1', ok: false });
    channel().close();
    const kept = [
      el().innerHTML,
      JSON.stringify({ ...localStorage }),
      JSON.stringify({ ...sessionStorage }),
      JSON.stringify(api.open.mock.calls),
      JSON.stringify(api.approve.mock.calls),
      JSON.stringify(logged),
      location.href,
    ];
    for (const place of kept) expect(place).not.toContain(SECRET);
  });

  it('drops what is typed after the connection ended instead of holding it', async () => {
    const { goLive, field, channel, typed } = await render();
    await goLive();
    const input = field()!;
    channel().close();
    input.value = SECRET;
    input.dispatchEvent(new InputEvent('input'));
    expect(typed()).toEqual([]);
    expect(input.value).toBe('');
  });

  it('waits for the end of a composition and splits a long text', async () => {
    const { goLive, field, typed, type } = await render();
    await goLive();
    const input = field()!;
    input.value = '~';
    input.dispatchEvent(new InputEvent('input', { isComposing: true }));
    expect(typed()).toEqual([]);
    input.value = 'ã';
    input.dispatchEvent(new CompositionEvent('compositionend'));
    await type('x'.repeat(250));
    expect(typed().map(({ b }) => (b as { text: string }).text)).toEqual([
      'ã',
      'x'.repeat(200),
      'x'.repeat(50),
    ]);
  });

  it('sends the Enter and the erase key of the keyboard, and leaves Tab to the page', async () => {
    const { goLive, field, typed } = await render();
    await goLive();
    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, cancelable: true });
      field()!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect([press('Enter'), press('Backspace'), press('Tab'), press('a')]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(typed().map(({ b }) => b)).toEqual([{ key: 'ENTER' }, { key: 'BACKSPACE' }]);
  });

  it('says that somebody signed in and opens the PC when its program connects', async () => {
    const { goLive, channel, settle, text, field, router } = await render();
    await goLive();
    api.available.mockResolvedValue(false);
    channel().receive({ k: 'bye', r: 'signed_in' });
    await settle();
    expect(connections[0].closed).toBe(true);
    expect(field()).toBeNull();
    expect(text()).toContain('Alguém entrou no Windows');
    expect(router.url).toBe(`/pc?entrada=${PC}`);

    api.own.mockResolvedValue({ name: 'PC de casa', connected: true });
    await vi.advanceTimersByTimeAsync(PRELOGON_POLL_MS);
    await settle();
    expect(choose).toHaveBeenCalledExactlyOnceWith({ id: PC, name: 'PC de casa' });
    expect(router.url).toBe('/pc');
  });

  it('does not claim a sign-in when the screen only closed', async () => {
    const { goLive, channel, settle, text } = await render();
    await goLive();
    api.available.mockResolvedValue(false);
    channel().close();
    await settle();
    expect(text()).toContain('A tela de entrada fechou. Se alguém entrou no Windows');
    expect(text()).not.toContain('Alguém entrou no Windows.');
  });

  it('offers the action again when the connection ended with the PC still waiting', async () => {
    const { goLive, channel, settle, text, action } = await render();
    await goLive();
    channel().close();
    await settle();
    expect(action()).not.toBeNull();
    expect(text()).toContain('A conexão terminou.');
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('shows no action while the PC is not waiting, and opens it if it is already connected', async () => {
    api.available.mockResolvedValue(false);
    const { action, text, settle, router } = await render();
    expect(action()).toBeNull();
    expect(text()).toContain('não está na tela de entrada');
    api.own.mockResolvedValue({ name: 'PC de casa', connected: true });
    await vi.advanceTimersByTimeAsync(PRELOGON_POLL_MS);
    await settle();
    expect(router.url).toBe('/pc');
  });

  it.each([
    ['busy', 'Já há uma conexão em andamento neste PC.'],
    ['not_ready', 'O PC saiu da tela de entrada.'],
    ['proof', 'O PC não aceitou a confirmação. Tente de novo.'],
    ['failed', 'Não foi possível abrir a tela de entrada. Tente de novo.'],
  ])('closes everything when the PC refuses with %s', async (reason, message) => {
    api.approve.mockResolvedValue({ accepted: false, reason });
    const { action, settle, text, field } = await render();
    action()!.click();
    await settle();
    expect(connections[0].closed).toBe(true);
    expect(field()).toBeNull();
    expect(text()).toContain(message);
  });

  it.each([
    [0, 'Sem resposta. Confira a conexão e tente de novo.'],
    [403, 'A confirmação não valeu. Confirme de novo.'],
    [404, 'Este PC não aceita esta conexão agora.'],
    [429, 'Muitas tentativas. Espere 1 minuto para tentar de novo.'],
    [500, 'Não foi possível abrir a tela de entrada. Tente de novo.'],
  ])('explains the answer %s of the server', async (status, message) => {
    api.open.mockRejectedValue(new HttpErrorResponse({ status }));
    const { action, settle, text } = await render();
    action()!.click();
    await settle();
    expect(text()).toContain(message);
    expect(connections[0].closed).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(api.approve).not.toHaveBeenCalled();
  });

  it('gives up when the PC accepts and never shows the screen', async () => {
    const { action, settle, text } = await render();
    action()!.click();
    await settle();
    await vi.advanceTimersByTimeAsync(20_000);
    await settle();
    expect(connections[0].closed).toBe(true);
    expect(text()).toContain('Não foi possível abrir a tela de entrada.');
  });

  it('closes the connection when the person leaves the page', async () => {
    const { goLive, router } = await render();
    await goLive();
    await router.navigateByUrl('/fim');
    expect(connections[0].closed).toBe(true);
  });
});
