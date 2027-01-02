import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  DEFAULT_FULL_WIDTH_NOTICES,
  FULL_WIDTH_NOTICES,
} from '../../core/connectivity/full-width-notices';
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
import { SessionState } from '../../core/session/session-state';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { mountTvPage, resetTvPage, tvPageActions } from './tv-page-group-cases-kit';
import { createFakeTvStore, FakeTvStore, makeTv } from './tv-test-kit';

describe('TvPage', () => {
  let store: FakeTvStore;
  let pairApi: {
    hasPcPairingHistory: ReturnType<typeof vi.fn<TvApi['hasPcPairingHistory']>>;
    pair: ReturnType<typeof vi.fn<(code?: string) => Promise<void>>>;
    cancelPair: ReturnType<typeof vi.fn<() => Promise<void>>>;
  };
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const { render, byLabel, menuButton } = tvPageActions(() => ({ fixture, root }));
  const line = () => root.querySelector<HTMLElement>('.tv-notice.shown');
  const label = () => line()?.querySelector('.label')?.textContent?.trim() ?? null;
  const lineButton = () => line()?.querySelector<HTMLButtonElement>('.act') ?? null;
  const titleButton = () => root.querySelector<HTMLButtonElement>('h1 button')!;

  beforeEach(async () => {
    ({ store, pairApi, fixture, root } = await mountTvPage());
  });

  afterEach(resetTvPage);
  describe('states of the TV', () => {
    const unconfigure = async () => {
      store.status.set('unconfigured');
      store.canSend.set(false);
      store.disabledReason.set('Nenhum computador foi configurado para controlar a TV.');
      await render();
    };

    it('without a TV configured, the owner gets an empty state with one action, "Configurar TV", in place of the control', async () => {
      await unconfigure();
      expect(root.querySelector('app-tv-control, app-tv-view-only')).toBeNull();
      expect(line()).toBeNull();
      const empty = root.querySelector('.empty')!;
      expect(empty.querySelector('h2')?.textContent?.trim()).toBe('Nenhuma TV Configurada');
      const actions = empty.querySelectorAll('a, button');
      expect(actions).toHaveLength(1);
      expect(actions[0].textContent?.trim()).toBe('Configurar TV');
      expect(actions[0].getAttribute('href')).toBe('/tv/configurar');
      // Sem comandos no estado de configuração.
      expect(
        root.querySelectorAll('button.round, button.pill-btn, button.seg, button.num'),
      ).toHaveLength(0);
    });

    it('without a TV configured, whoever cannot choose the computer gets one sentence and no button', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'g',
        email: 'g@example.com',
        displayName: 'Gi',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      await unconfigure();
      const empty = root.querySelector('.empty')!;
      expect(empty.querySelector('h2')?.textContent?.trim()).toBe('Nenhuma TV Configurada');
      expect(empty.textContent).toContain('Peça a quem administra o app para configurar a TV.');
      expect(empty.querySelector('a, button')).toBeNull();
    });

    it('the control comes back by itself when a TV is configured', async () => {
      await unconfigure();
      store.status.set('hot');
      store.canSend.set(true);
      store.disabledReason.set(null);
      await render();
      expect(root.querySelector('.empty')).toBeNull();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
    });

    const reportNoTv = (status: 'agent-off' | 'unconfigured') => {
      store.tvs.set([]);
      store.status.set(status);
      store.canSend.set(false);
      store.disabledReason.set('O computador que controla a TV está desligado.');
      store.linkState.set('pc_offline');
    };

    it('offers to connect a TV when no TV or paired PC exists', async () => {
      reportNoTv('agent-off');
      await render();

      const empty = root.querySelector('.empty');
      expect(empty?.querySelector('h2')?.textContent?.trim()).toBe('Nenhuma TV Conectada');
      const actions = empty?.querySelectorAll('a, button');
      expect(actions).toHaveLength(1);
      expect(actions?.[0].textContent?.trim()).toBe('Conectar nova TV');
      expect(actions?.[0].classList.contains('primary')).toBe(true);
      expect(
        root.querySelector(
          'app-tv-control, app-tv-view-only, app-status-indicator, .power, .tv-notice.shown, .notice-room, .link-state, .seal',
        ),
      ).toBeNull();
      expect(root.querySelector('.head button')).toBeNull();
      expect(pairApi.hasPcPairingHistory).toHaveBeenCalledTimes(1);
    });

    it('opens the step by step from the empty state, and it stays when the TV arrives', async () => {
      reportNoTv('agent-off');
      await render();
      root.querySelector<HTMLButtonElement>('.empty button')!.click();
      await render();
      expect(root.querySelector('app-tv-panel h2')?.textContent?.trim()).toBe('Conectar nova TV');
      expect(root.querySelector('app-tv-add-flow')).not.toBeNull();

      store.tvs.set([makeTv('tv1')]);
      store.status.set('hot');
      await render();
      expect(root.querySelector('.empty')).toBeNull();
      expect(root.querySelector('app-tv-add-flow')).not.toBeNull();
    });

    it('restores the controls when the TV and its PC become available', async () => {
      reportNoTv('agent-off');
      await render();
      expect(root.querySelector('.empty button')).not.toBeNull();

      store.tvs.set([makeTv('tv1')]);
      store.status.set('hot');
      store.canSend.set(true);
      store.disabledReason.set(null);
      store.linkState.set('ready');
      await render();

      expect(root.querySelector('.empty')).toBeNull();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
    });

    it('offers to connect a TV when the API reports no TV configuration and no paired PC', async () => {
      reportNoTv('unconfigured');
      await render();

      expect(root.querySelector('.empty button')?.textContent?.trim()).toBe('Conectar nova TV');
    });

    it('keeps TV setup available when a PC is paired but no TV is configured', async () => {
      pairApi.hasPcPairingHistory.mockResolvedValue(true);
      reportNoTv('agent-off');
      await render();

      expect(root.querySelector('.empty a')?.getAttribute('href')).toBe('/tv/configurar');
      expect(pairApi.hasPcPairingHistory).toHaveBeenCalledTimes(1);
    });

    it('keeps TV setup available when checking for paired PCs fails', async () => {
      pairApi.hasPcPairingHistory.mockRejectedValue(new Error('unavailable'));
      reportNoTv('unconfigured');
      await render();

      expect(root.querySelector('.empty a')?.getAttribute('href')).toBe('/tv/configurar');
    });

    it('gives a guest without a configured TV guidance and no connection action', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'g',
        email: 'g@example.com',
        displayName: 'Gi',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      reportNoTv('agent-off');
      await render();

      const empty = root.querySelector('.empty');
      expect(empty?.textContent).toContain('Peça a quem administra o app para configurar a TV.');
      expect(empty?.querySelector('a, button')).toBeNull();
      expect(pairApi.hasPcPairingHistory).not.toHaveBeenCalled();
    });

    it('keeps an offline TV when the agent slug is hidden from the guest', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'g',
        email: 'g@example.com',
        displayName: 'Gi',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      reportNoTv('agent-off');
      store.tvs.set([makeTv('tv1', { agentSlug: null, online: false })]);
      await render();

      expect(root.querySelector('.empty')).toBeNull();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
      expect(line()).not.toBeNull();
      expect(pairApi.hasPcPairingHistory).not.toHaveBeenCalled();
    });

    it('shows the owner an unpaired-TV state with a button that opens the pairing sheet, only on tap', async () => {
      store.status.set('not-paired');
      store.canSend.set(false);
      store.disabledReason.set('A TV não está pareada.');
      await render();

      expect(label()).toBe('Pareie a TV');
      expect(line()!.textContent).toContain('Sem pareamento válido com a TV.');
      // Um botão (nada de ir para o guia geral) e a folha só existe depois do toque, sem falar com a API.
      expect(line()!.querySelector('a')).toBeNull();
      const action = lineButton()!;
      expect(action.textContent?.trim()).toBe('Parear');
      expect(root.querySelector('app-tv-pair-sheet')).toBeNull();
      expect(pairApi.pair).not.toHaveBeenCalled();

      action.click();
      await render();
      const sheet = root.querySelector<HTMLDialogElement>('app-tv-pair-sheet dialog')!;
      expect(sheet.hasAttribute('open')).toBe(true);
      expect(sheet.querySelector('h2')?.textContent).toBe('Parear a TV');
      // The tap on "Parear" is the request: one code, with no second button to tap.
      await vi.waitFor(() => expect(pairApi.pair).toHaveBeenCalledTimes(1));
    });

    it('keeps the pairing sheet open when the TV comes back, so the person sees it finish', async () => {
      store.status.set('not-paired');
      await render();
      lineButton()!.click();
      await render();

      store.status.set('hot');
      await render();

      expect(line()).toBeNull();
      expect(root.querySelector('app-tv-pair-sheet dialog')).not.toBeNull();
    });

    describe('to an account that is not the administrator', () => {
      const signIn = async (tvId: string | null, permissions: string[]) => {
        store.tvs.set([makeTv('casa', { isDefault: true })]);
        const pcs = TestBed.inject(TvAddApi).pcs as unknown as ReturnType<typeof vi.fn>;
        pcs.mockResolvedValue([{ slug: 'pc-ana', name: 'pc-da-ana', online: true, tvId }]);
        TestBed.inject(SessionState).setUser({
          id: 'ana',
          email: 'ana@example.com',
          displayName: 'Ana',
          role: 'guest',
          permissions,
        });
        store.status.set('not-paired');
        await render();
        await render();
      };

      it('offers re-pairing when an own PC drives the TV, and closes it with the account', async () => {
        await signIn('casa', ['module:tv', 'tv:control']);
        lineButton()!.click();
        await render();
        expect(root.querySelector('app-tv-pair-sheet')).not.toBeNull();

        TestBed.inject(SessionState).setUser({
          id: 'bia',
          email: 'bia@example.com',
          displayName: 'Bia',
          role: 'guest',
          permissions: ['module:tv', 'tv:control'],
        });
        await render();
        expect(root.querySelector('app-tv-pair-sheet')).toBeNull();
      });

      it.each([
        ['the TV is only shared with it', 'outra', ['module:tv', 'tv:control']],
        ['the own PC has no TV', null, ['module:tv', 'tv:control']],
        ['it may not ask the TV for a code', 'casa', ['module:tv']],
      ] as const)('does not offer it when %s', async (_name, tvId, permissions) => {
        await signIn(tvId, [...permissions]);
        expect(label()).toBe('Fale com o Dono');
        expect(lineButton()).toBeNull();
      });
    });

    it('does not offer re-pairing to a guest', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'g',
        email: 'g@example.com',
        displayName: 'Gi',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      store.status.set('not-paired');
      store.canSend.set(false);
      await render();

      expect(label()).toBe('Fale com o Dono');
      expect(line()!.querySelector('a, button')).toBeNull();
      expect(line()!.textContent).toContain('Peça a quem administra o app para parear a TV.');
    });

    it('with the agent off the control stays, dimmed, and the one action is to try again', async () => {
      store.status.set('agent-off');
      store.canSend.set(false);
      store.disabledReason.set(
        'O computador que controla a TV está desligado, então os botões não funcionam agora.',
      );
      await render();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
      expect(label()).toBe('Falha ao Conectar');
      expect(line()!.textContent).toContain('computador que controla a TV está desligado');
      expect(lineButton()!.textContent?.trim()).toBe('Tentar');

      lineButton()!.click();
      await render();
      expect(store.refresh).toHaveBeenCalledTimes(1);
      expect(store.wake).toHaveBeenCalled();
    });

    it('when the PC cannot reach the TV the buttons stay on and one tap asks the PC to look for it', async () => {
      store.status.set('tv-unreachable');
      store.canSend.set(true);
      store.disabledReason.set('O PC não alcança a TV. Veja se ela está ligada.');
      await render();
      expect(byLabel('Mudo').disabled).toBe(false);
      expect(label()).toBe('TV sem Resposta');
      expect(line()!.textContent).toContain('O PC não alcança a TV');
      lineButton()!.click();
      await render();
      expect(store.refresh).toHaveBeenCalledTimes(1);
      expect(store.wake).toHaveBeenCalled();
    });

    it('when only the accept on the TV is missing the action asks the TV, not a new search', async () => {
      store.status.set('permission-needed');
      store.canSend.set(true);
      store.disabledReason.set('Falta escolher Permitir na tela da TV.');
      await render();
      expect(label()).toBe('Aceite na TV');
      expect(line()!.textContent).toContain('Permitir');
      const buttons = line()!.querySelectorAll<HTMLButtonElement>('button');
      expect(Array.from(buttons, (button) => button.textContent?.trim())).toEqual(['Pedir']);
      buttons[0].click();
      await render();
      expect(store.askPermission).toHaveBeenCalledTimes(1);
      expect(store.refresh).not.toHaveBeenCalled();
    });

    it('with the PC of this TV off, names the TV that answers and switches only when asked', async () => {
      const other = makeTv('tv2', { nickname: 'Quarto' });
      store.tvs.set([makeTv('tv1', { online: false }), other]);
      store.status.set('pc-off');
      store.pcOff.set(true);
      await render();
      expect(label()).toBe('Falha ao Conectar');

      store.otherTv.set(other);
      await render();
      expect(label()).toBe('Outra TV Ligada');
      expect(line()!.textContent).toContain('Outra TV está disponível: Quarto.');
      expect(lineButton()!.getAttribute('aria-label')).toBe('Usar Quarto');
      expect(store.selectTv).not.toHaveBeenCalled();
      lineButton()!.click();
      expect(store.selectTv).toHaveBeenCalledExactlyOnceWith('tv2');
    });

    it('offers no retry when the network is the problem or the TV is starting, which fix themselves', async () => {
      for (const [status, text] of [
        ['offline', 'Sem Conexão'],
        ['tv-waking', 'Ligando'],
      ] as const) {
        store.status.set(status);
        store.canSend.set(status === 'tv-waking');
        store.disabledReason.set('Um motivo longo.');
        await render();
        expect(label(), status).toBe(text);
        expect(line()!.textContent, status).toContain('Um motivo longo.');
        expect(line()!.querySelector('button'), status).toBeNull();
        expect(line()!.querySelector('.run') !== null, status).toBe(status === 'tv-waking');
        expect(root.querySelector('.tv')!.classList.contains('waiting'), status).toBe(true);
        expect(root.querySelector('.tv')!.classList.contains('pc-off'), status).toBe(false);
      }
    });

    it('dims every command while the remote cannot send, and keeps the menu, which sends nothing', async () => {
      store.status.set('agent-off');
      store.canSend.set(false);
      store.disabledReason.set(
        'O computador que controla a TV está desligado, então os botões não funcionam agora.',
      );
      await render();
      expect(root.querySelector<HTMLButtonElement>('.power')!.disabled).toBe(true);
      expect(byLabel('Mudo').disabled).toBe(true);
      expect(byLabel('Teclado').classList.contains('off')).toBe(true);
      expect(menuButton().disabled).toBe(false);
    });
  });

  describe('a TV without a PC', () => {
    const show = async (status: 'app-only' | 'app-unpaired') => {
      store.tvs.set([makeTv('casa'), makeTv('sala', { appOnly: true, agentSlug: null })]);
      store.selectTv('sala');
      store.canSend.set(false);
      store.disabledReason.set('motivo');
      store.status.set(status);
      await render();
    };
    const empty = () => root.querySelector<HTMLElement>('.empty');

    it('says where it works when this is not the app, and offers nothing that would not', async () => {
      await show('app-only');
      expect(empty()?.textContent).toContain('app Android');
      expect(empty()?.textContent).toContain('mesma rede');
      expect(empty()?.querySelector('button, a')).toBeNull();
      expect(root.querySelector('app-tv-control')).toBeNull();
      expect(line()).toBeNull();
      // The other TVs are still one tap away.
      expect(titleButton().getAttribute('aria-label')).toContain('trocar de TV');
    });

    it('asks the PC that is on by itself, instead of offering to connect one', async () => {
      const api = TestBed.inject(TvAddApi);
      api.reachablePcs = vi
        .fn<TvAddApi['reachablePcs']>()
        .mockResolvedValue([{ slug: 'pc', name: 'Sala', online: true }]);
      const scan = vi.fn<TvAddApi['scan']>().mockResolvedValue({ status: 'ok', items: [] });
      api.scan = scan;
      await show('app-only');
      await new Promise((done) => setTimeout(done));
      await render();
      expect(scan).toHaveBeenCalledExactlyOnceWith('pc');
      expect(root.textContent).toContain('O PC Sala não encontrou esta TV na rede dele.');
      expect(root.textContent).not.toContain('Conectar por um PC');
    });

    it('offers the app in an Android browser, and tells which network the phone needs', async () => {
      fixture.destroy();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          { provide: TvStore, useValue: store },
          { provide: TvApi, useValue: pairApi },
          { provide: INSTALL_ENV, useValue: { userAgent: 'Linux; Android 14' } },
        ],
      });
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement;
      await show('app-only');
      const get = empty()?.querySelector('a');
      expect(get?.textContent?.trim()).toBe('Baixar o app');
      expect(get?.getAttribute('href')).toBe('/instalar');
      expect(empty()?.querySelector('p')?.textContent?.trim()).toBe(
        'Esta TV funciona só pelo app Android, num celular na mesma rede que ela.',
      );
    });

    it('pairs this phone from one button, and the sheet stays to the end', async () => {
      await show('app-unpaired');
      const pair = empty()!.querySelector<HTMLButtonElement>('button')!;
      expect(pair.textContent?.trim()).toBe('Parear este celular');
      expect(root.querySelector('app-tv-pair-sheet')).toBeNull();
      pair.click();
      await render();
      expect(root.querySelector('app-tv-pair-sheet dialog')).not.toBeNull();
      store.status.set('hot');
      await render();
      expect(root.querySelector('app-tv-pair-sheet dialog')).not.toBeNull();
      expect(root.querySelector('app-tv-control')).not.toBeNull();
    });
  });

  describe('reason notice switch', () => {
    const agentOff = async () => {
      store.status.set('agent-off');
      store.canSend.set(false);
      store.disabledReason.set('O computador que controla a TV está desligado.');
      await render();
    };

    it('shows the reason by default', async () => {
      await agentOff();
      expect(line()).not.toBeNull();
    });

    it('hides the reason when the switch is off', async () => {
      TestBed.resetTestingModule();
      store = createFakeTvStore();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          { provide: TvStore, useValue: store },
          { provide: TvApi, useValue: pairApi },
          {
            provide: FULL_WIDTH_NOTICES,
            useValue: { ...DEFAULT_FULL_WIDTH_NOTICES, tvReasonRow: false },
          },
        ],
      });
      TestBed.inject(SessionState).setUser({
        id: 'tv-page-user',
        email: 'tv@example.com',
        displayName: 'TV',
      });
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement as HTMLElement;
      await agentOff();
      expect(line()).toBeNull();
    });
  });

  describe('state not sure yet', () => {
    it('keeps the remote enabled and the dot green while the state is unknown', async () => {
      store.status.set('loading');
      store.canSend.set(true);
      store.disabledReason.set(null);
      await render();
      expect(line()).toBeNull();
      expect(root.querySelector('.head app-status-dot svg')!.getAttribute('data-phase')).toBe(
        'connecting',
      );
      expect(byLabel('Mudo').disabled).toBe(false);
    });

    it('a read with no answer offers "Tentar" while the buttons stay on', async () => {
      store.status.set('unresponsive');
      store.canTurnOn.set(false);
      store.canSend.set(true);
      store.disabledReason.set('O controle não recebeu resposta. Tente de novo.');
      await render();
      expect(label()).toBe('TV sem Resposta');
      expect(lineButton()?.textContent?.trim()).toBe('Tentar');
      expect(byLabel('Mudo').disabled).toBe(false);
    });

    it('says only for the screen reader that it is loading, and only while the store says so', async () => {
      expect(root.querySelector('.ui-visually-hidden[role="status"]')?.textContent?.trim()).toBe(
        '',
      );
      store.loading.set(true);
      await render();
      expect(root.querySelector('.ui-visually-hidden[role="status"]')?.textContent?.trim()).toBe(
        'Carregando o controle…',
      );
    });
  });

  describe('scheduled power off', () => {
    const schedule = {
      id: 'a',
      dueAtUtc: '2026-10-30T23:40:00Z',
      timeZone: 'UTC',
      status: 'pending' as const,
      result: null,
      reason: null,
      version: 1,
    };

    it('puts a discreet clock on the power button only while there is a schedule, and says so in its name', async () => {
      expect(root.querySelector('.power .scheduled')).toBeNull();
      expect(byLabel('Desligar a TV')).not.toBeNull();
      store.powerSchedule.set(schedule);
      await render();
      expect(root.querySelector('.power .scheduled')).not.toBeNull();
      expect(byLabel('Desligar a TV, há desligamento agendado')).not.toBeNull();
      // O tempo que falta fica só dentro da folha: o cabeçalho não escreve hora nenhuma.
      expect(root.querySelector('.power')!.textContent?.trim()).toBe('');
      store.powerSchedule.set({ ...schedule, status: 'completed' });
      await render();
      expect(root.querySelector('.power .scheduled')).toBeNull();
    });
  });

  describe('title centered whatever sits beside it', () => {
    it('counts the buttons of the fuller side, so the two side columns stay equal and the name stays in the middle', async () => {
      const head = root.querySelector<HTMLElement>('.head')!;
      expect(head.style.getPropertyValue('--items')).toBe('2');
    });

    it('keeps the arrow of the TV picker out of the text: the arrow is inside the label but beside the text, never in its flow', async () => {
      store.tvs.set([
        makeTv('a', { isDefault: true, name: 'Sala' }),
        makeTv('b', { name: 'Quarto' }),
      ]);
      await render();
      const label = root.querySelector('h1 .label')!;
      expect(label.querySelector('.title-text')).not.toBeNull();
      expect(label.querySelector('.chevron')).not.toBeNull();
      // A seta é a única coisa fora do texto, e quem a solta do fluxo é o CSS da página (posição absoluta).
      expect([...label.children].map((el) => el.className.split(' ')[0])).toEqual([
        'title-text',
        'chevron',
      ]);
    });
  });
});
