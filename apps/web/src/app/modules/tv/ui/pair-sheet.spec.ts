import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TV_CHOICE_RIGHT } from '../../../core/tv-permission/tv-choice';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { ADD_CODE_MS } from '../data/tv-add-steps';
import { TvApi } from '../data/tv-api';
import { TvSelection } from '../data/tv-selection';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { PAIR_CONFIRM_MS, PAIR_DONE_CLOSE_MS, PairSheet } from './pair-sheet';

function problem(status: number, body: Record<string, unknown>): HttpErrorResponse {
  return new HttpErrorResponse({ status, error: body });
}

describe('PairSheet', () => {
  const ASKING = 'A TV vai mostrar um código na tela. Digite-o aqui.';
  let api: {
    layout: ReturnType<typeof vi.fn>;
    pair: ReturnType<typeof vi.fn<(code?: string) => Promise<void>>>;
    cancelPair: ReturnType<typeof vi.fn<() => Promise<void>>>;
  };
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PairSheet>>;
  let root: HTMLElement;
  let closed: ReturnType<typeof vi.fn<() => void>>;
  /** O aval do celular: o texto à vista, o aval e o pedido vêm nesta ordem. */
  let order: string[];
  let lost: ReturnType<typeof signal<boolean>>;
  let onLost: (() => void) | undefined;
  let release: ReturnType<typeof vi.fn>;
  const leases = { hold: vi.fn() };
  let paint: () => Promise<void>;

  const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('button')];
  const named = (name: string) => buttons().find((b) => b.textContent?.trim() === name)!;
  const label = () => buttons().map((b) => b.textContent?.trim());
  const text = () => root.querySelector('#pair-text')?.textContent?.replace(/\s+/g, ' ').trim();
  const title = () => root.querySelector('#pair-step')?.textContent?.trim();
  const scene = () => root.querySelector<HTMLElement>('app-tv-scene')!.dataset['scene'];
  const settle = async () => {
    // O toque passa pelo desenho do texto, pelo aval e só então pelo pedido: deixa as respostas em fila andarem.
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const input = () => root.querySelector<HTMLInputElement>('input.code')!;
  const type = async (value: string) => {
    input().value = value;
    input().dispatchEvent(new Event('input'));
    await settle();
  };
  const create = () => {
    fixture = TestBed.createComponent(PairSheet);
    root = fixture.nativeElement;
    closed = vi.fn<() => void>();
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();
  };
  /** The path of the person: the tap that opens the sheet is the request, and the field of the code follows. */
  const showCode = async () => {
    create();
    await settle();
  };

  beforeEach(() => {
    order = [];
    paint = () => Promise.resolve().then(() => fixture.detectChanges());
    lost = signal(false);
    onLost = undefined;
    release = vi.fn(() => order.push('release'));
    leases.hold.mockReset().mockImplementation(async (_tv: unknown, cb?: () => void) => {
      order.push(`lease:${text()}`);
      onLost = cb;
      return { lost: lost.asReadonly(), release };
    });
    api = {
      layout: vi.fn().mockResolvedValue(null),
      pair: vi.fn<(code?: string) => Promise<void>>().mockImplementation(async (code) => {
        order.push(code === undefined ? 'request' : 'pair');
      }),
      cancelPair: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    };
    store = createFakeTvStore();
    store.status.set('not-paired');
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
        { provide: TvStore, useValue: store },
        { provide: TvPromptLease, useValue: leases },
        // A tela desenha o texto novo antes de o aval abrir (no navegador, o fim do desenho).
        { provide: WAIT_FOR_PAINT, useValue: () => paint() },
      ],
    });
  });

  it('opens as a modal sheet, and the tap that opened it asks for one code', async () => {
    await showCode();
    expect(root.querySelector('dialog')!.hasAttribute('open')).toBe(true);
    expect(root.querySelector('h2')?.textContent).toBe('Parear a TV');
    expect(order).toEqual([`lease:${ASKING}`, 'request']);
  });

  it('asks nothing from the TV when the sheet closes before its text is painted', async () => {
    let painted: () => void = () => undefined;
    paint = () => new Promise<void>((resolve) => (painted = resolve));
    create();
    expect(text()).toBe(ASKING);
    named('Cancelar').click();
    painted();
    await settle();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(leases.hold).not.toHaveBeenCalled();
    expect(api.pair).not.toHaveBeenCalled();
  });

  it('shows the field once the TV has the code (no code in the request)', async () => {
    await showCode();
    expect(api.pair).toHaveBeenCalledTimes(1);
    expect(api.pair).toHaveBeenCalledWith();
    expect(title()).toBe('Digite o Código');
    expect(scene()).toBe('code');
    expect(input().getAttribute('aria-label')).toBe('Digite o código que aparece na TV.');
    expect(document.activeElement).toBe(input());
    expect(label()).toEqual(['Cancelar']);
    expect(input().getAttribute('autocomplete')).toBe('off');
  });

  it('cleans what is typed to the code format and sends it at the sixth character', async () => {
    await showCode();
    await type('a1 b2-c');
    expect(input().value).toBe('A1B2C');
    expect(api.pair).toHaveBeenCalledOnce();
    await type('a1b2c3d4');
    expect(api.pair).toHaveBeenLastCalledWith('A1B2C3');
  });

  it('has no length limit of its own, so a code pasted with a space and a hyphen is sent whole, once', async () => {
    await showCode();
    // O navegador cortaria o texto colado antes da limpeza, e o fim do código se perderia.
    expect(input().hasAttribute('maxlength')).toBe(false);
    await type('a1 b2-c3');
    expect(api.pair.mock.calls).toEqual([[], ['A1B2C3']]);
  });

  it('delivers the typed code, never keeps it, and finishes with Pronto once the state moves on', async () => {
    await showCode();
    await type('a1b2c3');

    expect(api.pair).toHaveBeenLastCalledWith('A1B2C3');
    // A TV aceitou o código, mas só vale "pareada" quando o estado deixa de ser "não pareada".
    expect(title()).toBe('Pareando…');
    store.status.set('hot');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(title()).toBe('TV Pareada');
    });
    expect(scene()).toBe('done');
    expect(label()).toEqual(['Pronto']);
    // O código não fica em lugar nenhum da folha depois de usado.
    expect(root.textContent).not.toContain('A1B2C3');
    expect(root.querySelector('input')).toBeNull();
    named('Pronto').click();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('closes by itself a moment after the TV is paired, once', async () => {
    vi.useFakeTimers();
    try {
      await showCode();
      store.status.set('hot');
      await type('a1b2c3');
      expect(title()).toBe('TV Pareada');
      await vi.advanceTimersByTimeAsync(PAIR_DONE_CLOSE_MS - 100);
      expect(closed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5000);
      expect(closed).toHaveBeenCalledTimes(1);
      expect(api.cancelPair).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws the time left of the code, and starts it again with another code', async () => {
    vi.useFakeTimers();
    try {
      const gone = () => root.querySelectorAll('.piece.gone').length;
      await showCode();
      expect(gone()).toBe(0);
      await vi.advanceTimersByTimeAsync(ADD_CODE_MS / 2);
      fixture.detectChanges();
      expect(gone()).toBe(18);
      await vi.advanceTimersByTimeAsync(ADD_CODE_MS / 2);
      await settle();
      expect(title()).toBe('Peça Outro Código');
      expect(api.cancelPair).toHaveBeenCalledTimes(1);
      named('Mostrar Outro Código').click();
      await settle();
      expect(gone()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the TV did not accept the pairing when the state stays not paired', async () => {
    vi.useFakeTimers();
    try {
      await showCode();
      await type('a1b2c3');
      await vi.advanceTimersByTimeAsync(PAIR_CONFIRM_MS + 1000);
      fixture.detectChanges();
      expect(title()).toBe('A TV Não Aceitou');
      expect(label()).toEqual(['Fechar', 'Mostrar Outro Código']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a TV that is off after pairing as paired (the state is no longer not paired)', async () => {
    await showCode();
    store.status.set('agent-off');
    await type('a1b2c3');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(title()).toBe('TV Pareada');
    });
  });

  it('closing with the code on the TV screen tells the computer to drop the pairing', async () => {
    await showCode();
    named('Cancelar').click();
    expect(api.cancelPair).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('closing while the code is being asked also cancels, and a failed cancel is silent', async () => {
    api.cancelPair.mockRejectedValue(new Error('sem rede'));
    let release: () => void = () => undefined;
    api.pair.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
    await showCode();
    root.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(api.cancelPair).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
    release();
    await settle();
  });

  it('does not cancel after a refused code (the computer already dropped it)', async () => {
    await showCode();
    api.pair.mockRejectedValueOnce(problem(502, { agentError: 'invalid_code' }));
    await type('a1b2c3');
    named('Fechar').click();
    expect(api.cancelPair).not.toHaveBeenCalled();
  });

  it('asks to wait when the API says the code was asked for too soon', async () => {
    api.pair.mockRejectedValueOnce(
      problem(429, { type: 'https://uniover.dev/problems/pair-too-soon' }),
    );
    await showCode();
    expect(title()).toBe('Espere um Instante');
    expect(label()).toEqual(['Fechar', 'Mostrar Outro Código']);
  });

  it('a refused code asks for a new one and starts over only by another tap', async () => {
    await showCode();
    api.pair.mockRejectedValueOnce(problem(502, { agentError: 'invalid_code' }));
    await type('a1b2c3');

    expect(title()).toBe('Peça Outro Código');
    expect(text()).toBe('O código não serviu ou venceu.');
    // Next to the six boxes, empty and marked, with no field until another code is on the TV.
    expect(root.querySelectorAll('app-tv-code-boxes.wrong b')).toHaveLength(6);
    expect(input()).toBeNull();
    expect(label()).toEqual(['Fechar', 'Mostrar Outro Código']);
    expect(document.activeElement).toBe(named('Mostrar Outro Código'));
    expect(root.textContent).not.toContain('A1B2C3');
    expect(api.pair).toHaveBeenCalledTimes(2);

    named('Mostrar Outro Código').click();
    await settle();
    expect(api.pair).toHaveBeenCalledTimes(3);
    expect(api.pair).toHaveBeenLastCalledWith();
    expect(input().value).toBe('');
    expect(root.querySelector('app-tv-code-boxes.wrong')).toBeNull();
  });

  it('says the TV did not answer when the agent or the TV is out, and offers another try', async () => {
    api.pair.mockRejectedValueOnce(problem(502, { agentError: 'tv_unreachable' }));
    await showCode();
    expect(title()).toBe('A TV Não Respondeu');
    expect(text()).toBe('Veja se ela está ligada e tente de novo.');
    expect(label()).toEqual(['Fechar', 'Tentar de Novo']);
  });

  it('explains an old computer without offering a retry that cannot work', async () => {
    api.pair.mockRejectedValueOnce(
      problem(409, { type: 'https://uniover.dev/problems/pair-unsupported' }),
    );
    await showCode();
    expect(title()).toBe('Pareamento Indisponível');
    expect(label()).toEqual(['Fechar']);
  });

  it('tells a non-owner that only the administrator pairs', async () => {
    api.pair.mockRejectedValueOnce(
      problem(403, { type: 'https://uniover.dev/problems/forbidden' }),
    );
    await showCode();
    expect(title()).toBe('Só Quem Administra');
    expect(label()).toEqual(['Fechar']);
  });

  it('any other failure is told plainly, with another try', async () => {
    api.pair.mockRejectedValueOnce(problem(500, {}));
    await showCode();
    expect(title()).toBe('Não Deu Certo');
    expect(label()).toEqual(['Fechar', 'Tentar de Novo']);
  });

  it('is busy while the request is out, with no button that sends it twice', async () => {
    let release: () => void = () => undefined;
    api.pair.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
    await showCode();
    expect(root.querySelector('dialog')?.getAttribute('aria-busy')).toBe('true');
    release();
    await settle();
    expect(api.pair).toHaveBeenCalledTimes(1);
  });

  it('Esc closes like Cancelar', async () => {
    await showCode();
    const cancel = new Event('cancel', { cancelable: true });
    root.querySelector('dialog')!.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('keeps the lease while the code is typed and ends it when pairing finishes', async () => {
    await showCode();
    await type('A1B2C');
    expect(release).not.toHaveBeenCalled();
    await type('A1B2C3');
    expect(order).toContain('pair');
    expect(release).toHaveBeenCalledOnce();
    expect(order.indexOf('release')).toBeGreaterThan(order.indexOf('pair'));
  });

  it('ends the lease when the sheet closes with the code on the TV, and when the request fails', async () => {
    await showCode();
    named('Cancelar').click();
    expect(release).toHaveBeenCalledOnce();
    expect(api.cancelPair).toHaveBeenCalledOnce();
  });

  it('ends the lease when the code request fails', async () => {
    api.pair.mockRejectedValueOnce(problem(502, { agentError: 'permission_screen_required' }));
    await showCode();
    expect(release).toHaveBeenCalledOnce();
    expect(label()).toContain('Tentar de Novo');
  });

  it('a lost lease (tab in the background) turns the code into the expired state with a retry', async () => {
    await showCode();
    await type('A1B2C3');
    lost.set(true);
    onLost?.();
    await settle();
    expect(title()).toBe('Peça Outro Código');
    expect(label()).toContain('Mostrar Outro Código');
    expect(input()).toBeNull();
  });

  it('asks nothing from the TV when the lease is already lost', async () => {
    lost.set(true);
    await showCode();
    expect(api.pair).not.toHaveBeenCalled();
    expect(title()).toBe('Peça Outro Código');
  });

  it('ends the lease and the pairing once when the page removes the sheet', async () => {
    await showCode();
    fixture.destroy();
    expect(release).toHaveBeenCalledOnce();
    expect(api.cancelPair).toHaveBeenCalledOnce();
    expect(closed).not.toHaveBeenCalled();
  });

  it('does not end the pairing again when the sheet closes and then leaves the page', async () => {
    await showCode();
    named('Cancelar').click();
    fixture.destroy();
    expect(release).toHaveBeenCalledOnce();
    expect(api.cancelPair).toHaveBeenCalledOnce();
  });

  it('stops renewing the lease when the page removes the sheet', async () => {
    const LEASE_URL = '/api/v1/tv/permission/lease';
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: TvApi, useValue: api },
        { provide: TvStore, useValue: store },
        { provide: WAIT_FOR_PAINT, useValue: () => paint() },
      ],
    });
    vi.useFakeTimers();
    try {
      const http = TestBed.inject(HttpTestingController);
      const calls = () => http.match((request) => request.url === LEASE_URL);
      create();
      await vi.advanceTimersByTimeAsync(0);
      const [opened] = calls();
      opened.flush({ supported: true, seconds: 15 });
      await vi.advanceTimersByTimeAsync(0);
      expect(api.pair).toHaveBeenCalledOnce();

      fixture.destroy();
      const ended = calls();
      expect(ended.map((call) => call.request.body.active)).toEqual([false]);
      ended[0].flush({ supported: true, seconds: 0 });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls()).toEqual([]);
      expect(api.cancelPair).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('a PC on another TV', () => {
    async function refused(mayChoose: boolean, at: 'request' | 'code' = 'request') {
      const right = vi.fn().mockResolvedValue(mayChoose);
      TestBed.overrideProvider(TV_CHOICE_RIGHT, { useValue: right });
      const no = problem(502, { agentError: 'tv_not_selected' });
      if (at === 'request') api.pair.mockRejectedValueOnce(no);
      TestBed.inject(TvSelection).setTvs([makeTv('tv-2')]);
      await showCode();
      if (at === 'code') {
        api.pair.mockRejectedValueOnce(no);
        await type('A1B2C3');
      }
      expect(title()).toBe('O PC Está em Outra TV');
      expect(right).toHaveBeenCalledWith('tv-2');
      expect(release).toHaveBeenCalled();
      return vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    }

    it.each(['request', 'code'] as const)(
      'offers to choose the TV to who may, refused at the %s',
      async (at) => {
        const navigate = await refused(true, at);
        expect(text()).toBe('Escolha esta TV e tente de novo.');
        expect(navigate).not.toHaveBeenCalled();
        named('Escolher Esta TV').click();
        await settle();
        await vi.waitFor(() =>
          expect(navigate).toHaveBeenCalledWith(['/tv'], { queryParams: { escolher: 'tv-2' } }),
        );
        expect(closed).toHaveBeenCalledOnce();
        expect(api.cancelPair).not.toHaveBeenCalled();
      },
    );

    it('tells who may not choose it to ask who takes care of the PC', async () => {
      await refused(false);
      expect(text()).toBe('Peça a quem cuida do PC para escolher esta TV.');
      expect(label()).toEqual(['Fechar']);
    });
  });
});
