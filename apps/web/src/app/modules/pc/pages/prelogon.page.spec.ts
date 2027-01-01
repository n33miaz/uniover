/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
/** The same messages that the PC side and the API are tested with. */
const VECTORS = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../../contracts/agent/prelogon/vectors/phone.v1.json'),
    'utf8',
  ),
) as {
  http: {
    session: { sessionId: string; sdp: string; token: string };
    accepted: { accepted: boolean; reason: null };
    refused: { accepted: boolean; reason: string }[];
  };
  channels: { label: string; ordered: boolean; auth: Record<string, unknown> }[];
  ready: Record<string, unknown>;
  commands: { k: string; i: string; t: string; b: Record<string, unknown> }[];
  acks: Record<'accepted' | 'beforeTheProof' | 'unsupported', Record<string, unknown>>;
  bye: { signedIn: Record<string, unknown>; others: Record<string, unknown>[] };
};
const { session: SESSION } = VECTORS.http;
const SECRET = VECTORS.commands[0].b['text'] as string;

const REFUSALS: Record<string, string> = {
  busy: 'Já há uma conexão em andamento neste PC.',
  not_ready: 'O PC saiu da tela de entrada.',
  proof: 'O PC não aceitou a confirmação. Tente de novo.',
  failed: 'Não foi possível abrir a tela de entrada. Tente de novo.',
};
const MONITORS = {
  k: 's.mon',
  monitors: [{ id: 1, primary: true, width: 1280, height: 720 }],
  layout: 1,
};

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
      return Promise.resolve(SESSION);
    });
    api.approve.mockReset().mockImplementation(() => {
      steps.push('approval');
      return Promise.resolve(VECTORS.http.accepted);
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
    const input = () => connections.at(-1)!.channel('input');
    const goLive = async () => {
      action()!.click();
      await settle();
      input().open();
      channel().open();
      input().receive(VECTORS.ready);
      channel().receive(MONITORS);
      await settle();
    };
    const type = async (value: string) => {
      field()!.value = value;
      field()!.dispatchEvent(new InputEvent('input'));
      await settle();
    };
    const typed = () => input().sent.filter((message) => message['k'] === 'cmd');
    return { router, el, settle, text, action, field, channel, input, goLive, type, typed };
  }

  /** The passkey dialog stays open until the test answers it. */
  function holdPasskey() {
    let answer!: (ok: boolean) => void;
    confirm.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    return (ok: boolean) => answer(ok);
  }

  /** What cancels the confirmation the page asked for. */
  const request = () => confirm.mock.lastCall![2] as AbortSignal;

  it('asks for the passkey of this connection, and approves and shows nothing before it', async () => {
    const answer = holdPasskey();
    const { action, settle, field, el } = await render();
    expect(action()?.textContent?.trim()).toBe('Abrir Tela de Entrada');

    action()!.click();
    await settle();
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      'devices.pc-prelogon',
      SESSION.sessionId,
      expect.any(AbortSignal),
    );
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
    api.open.mockResolvedValue({ ...SESSION, sessionId: 's2' });
    action()!.click();
    await settle();
    expect(confirm.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['devices.pc-prelogon', SESSION.sessionId],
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
    expect(request().aborted).toBe(false);
    channel().close();
    await settle();
    expect(request().aborted).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
    expect(text()).toContain('Não foi possível abrir a tela de entrada.');

    answer(true);
    await settle();
    expect(api.approve).not.toHaveBeenCalled();
  });

  it('cancels only its own confirmation, and the connection, when the person leaves', async () => {
    holdPasskey();
    const { action, settle, router } = await render();
    action()!.click();
    await settle();
    expect(request().aborted).toBe(false);
    await router.navigateByUrl('/fim');
    expect(request().aborted).toBe(true);
    // Another confirmation may be the one on the screen.
    expect(cancel).not.toHaveBeenCalled();
    expect(connections[0].closed).toBe(true);
  });

  it('asks for the passkey once and then opens the screen and the typing', async () => {
    const { goLive, field, el, channel } = await render();
    await goLive();
    expect(steps).toEqual(['connection', 'offer', 'passkey', 'approval']);
    expect(api.approve).toHaveBeenCalledExactlyOnceWith(PC, SESSION.sessionId);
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

  it('opens the two channels of the PC and presents the token first on each', async () => {
    const { goLive } = await render();
    await goLive();
    const { channels, remoteDescription } = connections[0];
    expect(remoteDescription).toEqual({ type: 'answer', sdp: SESSION.sdp });
    expect(channels.map(({ label, options }) => ({ label, ...options }))).toEqual(
      VECTORS.channels.map(({ label, ordered }) => ({ label, ordered })),
    );
    expect(channels.map(({ sent }) => sent[0])).toEqual(VECTORS.channels.map(({ auth }) => auth));
  });

  it('waits for the two channels before it offers the typing', async () => {
    const { action, settle, channel, input, field } = await render();
    action()!.click();
    await settle();
    channel().open();
    input().open();
    channel().receive(MONITORS);
    await settle();
    expect(field()).toBeNull();
    input().receive(VECTORS.ready);
    await settle();
    expect(field()).not.toBeNull();
  });

  it('gives up on a PC that does not take the typing of this page', async () => {
    const { action, settle, input, channel, text } = await render();
    action()!.click();
    await settle();
    input().open();
    channel().open();
    input().receive({ ...VECTORS.ready, caps: ['pc.text.v2'] });
    await settle();
    expect(connections[0].closed).toBe(true);
    expect(text()).toContain('Não foi possível abrir a tela de entrada.');
  });

  it('sends the commands as the PC takes them, and only on the input channel', async () => {
    const { goLive, type, typed, input, channel, el, field } = await render();
    await goLive();
    await type(SECRET);
    el().querySelectorAll<HTMLButtonElement>('.key')[5].click();
    expect(typed()).toEqual(VECTORS.commands.slice(0, 2));
    expect(channel().last('cmd')).toBeUndefined();
    for (const ack of Object.values(VECTORS.acks)) input().receive(ack);
    expect(connections[0].closed).toBe(false);
    expect(field()).not.toBeNull();
  });

  it('offers only the screen and the typing', async () => {
    const { goLive, el, typed, text } = await render();
    await goLive();
    expect(connections[0].channels.map(({ label }) => label)).toEqual(['input', 'screen']);
    expect(el().querySelectorAll('a')).toHaveLength(0);
    const names = Array.from(el().querySelectorAll('button'), (b) =>
      (b.getAttribute('aria-label') ?? b.textContent ?? '').trim(),
    );
    expect(names).toEqual(['Esc (Escape)', 'Tab', 'Para cima', 'Para baixo', 'Apagar', 'Enter']);
    for (const button of Array.from(el().querySelectorAll('button'))) button.click();
    const kinds = typed().map(({ t, b }) => [t, b]);
    expect(kinds).toEqual(
      ['ESCAPE', 'TAB', 'UP', 'DOWN', 'BACKSPACE', 'ENTER'].map((key) => ['pc.key.v2', { key }]),
    );
    expect(text()).toContain('só a tela de entrada');
    expect(text()).toContain('senha em todas as contas');
  });

  it('sends the typed text only by the direct channel and keeps none of it', async () => {
    const { goLive, type, typed, field, el, channel, input } = await render();
    await goLive();
    await type(SECRET);
    expect(typed().map(({ t, b }) => [t, b])).toEqual([['pc.text.v2', { text: SECRET }]]);
    expect(field()!.value).toBe('');
    expect(field()!.type).toBe('password');

    input().receive(VECTORS.acks.beforeTheProof);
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
    const box = field()!;
    channel().close();
    box.value = SECRET;
    box.dispatchEvent(new InputEvent('input'));
    expect(typed()).toEqual([]);
    expect(box.value).toBe('');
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
    const { goLive, input, settle, text, field, router } = await render();
    await goLive();
    api.available.mockResolvedValue(false);
    input().receive(VECTORS.bye.signedIn);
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

  it.each(VECTORS.bye.others)('does not claim a sign-in when the PC ends with $r', async (bye) => {
    const { goLive, input, settle, text } = await render();
    await goLive();
    input().receive(bye);
    await settle();
    expect(connections[0].closed).toBe(true);
    expect(text()).toContain('A conexão terminou.');
    expect(text()).not.toContain('Alguém entrou no Windows');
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

  it('has a message for every refusal of the contract', () => {
    expect(Object.keys(REFUSALS).sort()).toEqual(
      VECTORS.http.refused.map(({ reason }) => reason).sort(),
    );
  });

  it.each(Object.entries(REFUSALS))(
    'closes everything when the PC refuses with %s',
    async (reason, message) => {
      api.approve.mockResolvedValue({ accepted: false, reason });
      const { action, settle, text, field } = await render();
      action()!.click();
      await settle();
      expect(connections[0].closed).toBe(true);
      expect(field()).toBeNull();
      expect(text()).toContain(message);
    },
  );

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

  it.each([
    [409, 'prelogon-busy', 'Já há uma conexão em andamento neste PC.'],
    [409, 'prelogon-not-ready', 'O PC saiu da tela de entrada.'],
    [409, 'prelogon-session-gone', 'A conexão terminou antes da confirmação. Abra de novo.'],
    [503, 'agent-offline', 'O PC está sem sinal. Espere ele voltar e tente de novo.'],
  ])('explains the problem %s %s of the server', async (status, type, message) => {
    const error = { type: `https://uniover.example.com/problems/${type}` };
    api.approve.mockRejectedValue(new HttpErrorResponse({ status, error }));
    const { action, settle, text } = await render();
    action()!.click();
    await settle();
    expect(text()).toContain(message);
    expect(connections[0].closed).toBe(true);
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
