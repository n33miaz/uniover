import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import type { UniOverTvAcceptNotice } from '../../../core/native/native-plugins';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { TvAdbPermission } from '../data/tv-adb-permission';
import { TvApi } from '../data/tv-api';
import { TvNoticeBoard } from '../data/tv-notice-board';
import { PhoneTvs } from '../data/transport/phone-tvs';
import { TvSelection } from '../data/tv-selection';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, HOT, createFakeTvStore } from '../tv-test-kit';
import { AdbPermissionNotice } from './adb-permission';

function unauthorized() {
  return new HttpErrorResponse({
    status: 502,
    error: {
      type: 'https://uniover.app/problems/command-failed',
      status: 502,
      agentError: 'adb_unauthorized',
    },
  });
}

describe('AdbPermissionNotice', () => {
  let store: FakeTvStore;
  let permission: TvAdbPermission;
  let fixture: ReturnType<typeof TestBed.createComponent<AdbPermissionNotice>>;
  let root: HTMLElement;
  let acceptance: ReturnType<typeof signal<UniOverTvAcceptNotice | null>>;
  const api = {
    refreshShortcuts: vi.fn<() => Promise<void>>(),
    rebindAdb: vi.fn<() => Promise<void>>(),
    state: vi.fn(),
  };

  const sheet = () => root.querySelector<HTMLElement>('.sheet');
  /** This component is alone here, as in the TV Livre screen: it draws the notice line itself. */
  const line = () => root.querySelector<HTMLElement>('.tv-notice.shown');
  const label = () => line()?.querySelector('.label')?.textContent?.trim() ?? null;
  const later = () => line()?.querySelector<HTMLButtonElement>('button[aria-label="Agora Não"]');
  const button = (label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button')].find((item) =>
      item.textContent?.includes(label),
    );

  beforeEach(() => {
    localStorage.clear();
    api.refreshShortcuts.mockReset().mockResolvedValue(undefined);
    api.rebindAdb.mockReset().mockResolvedValue(undefined);
    api.state.mockReset().mockResolvedValue(HOT);
    store = createFakeTvStore();
    acceptance = signal<UniOverTvAcceptNotice | null>(null);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: api },
        {
          provide: TvPromptLease,
          useValue: {
            hold: vi.fn().mockResolvedValue({ lost: signal(false), release: vi.fn() }),
          },
        },
        { provide: WAIT_FOR_PAINT, useValue: () => Promise.resolve() },
        {
          provide: PhoneTvs,
          useValue: {
            find: (id: string | null) =>
              id === 'account-tv' ? { nativeId: 'phone-tv', status: { reachable: false } } : null,
            plugin: signal(null),
            acceptance: (id: string) => (acceptance()?.id === id ? acceptance() : undefined),
          },
        },
        {
          provide: TvSelection,
          useValue: {
            selected: signal({ id: 'account-tv' }),
            tvId: signal('account-tv'),
            scope: signal<string | null>(null),
          },
        },
      ],
    });
    permission = TestBed.inject(TvAdbPermission);
    fixture = TestBed.createComponent(AdbPermissionNotice);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => fixture.destroy());

  it('says what will appear on the TV while the request is being asked', async () => {
    permission.denied();
    let finish: () => void = () => undefined;
    api.refreshShortcuts.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    const asking = permission.ask();
    fixture.detectChanges();
    expect(label()).toBe('Aceite na TV');
    expect(line()?.querySelector('.ui-visually-hidden')?.textContent).toBe(
      'A TV vai mostrar um pedido do UniOver. Aceite na TV e marque Sempre permitir.',
    );
    finish();
    await asking;
  });

  it('draws nothing while the TV trusts the computer', () => {
    expect(sheet()).toBeNull();
    expect(line()).toBeNull();
  });

  it('shows the native TV acceptance wait and its short result for the selected TV', () => {
    acceptance.set({ id: 'phone-tv', phase: 'waiting' });
    fixture.detectChanges();
    expect(label()).toBe('Aceite na TV');
    expect(line()?.textContent).toContain('A TV está esperando que você aceite este telefone.');
    acceptance.set({ id: 'phone-tv', phase: 'accepted' });
    fixture.detectChanges();
    expect(label()).toBe('TV liberada');
    acceptance.set({ id: 'other-tv', phase: 'waiting' });
    fixture.detectChanges();
    expect(line()).toBeNull();
  });

  it('shows "Aceite na TV" with "Pedir" and "Agora Não" when an ADB action is refused', () => {
    permission.denied();
    fixture.detectChanges();
    expect(sheet()).toBeNull();
    expect(label()).toBe('Aceite na TV');
    expect(button('Pedir')).toBeDefined();
    expect(later()).not.toBeNull();
  });

  it('does not block the remote: it is not a modal dialog and nothing is made inert', () => {
    permission.denied();
    fixture.detectChanges();
    expect(root.querySelector('dialog')).toBeNull();
    expect(line()!.closest('[inert]')).toBeNull();
    expect(document.body.hasAttribute('inert')).toBe(false);
    // O foco não é roubado: nada dentro do aviso o recebe sozinho.
    expect(root.contains(document.activeElement)).toBe(false);
  });

  it('"Agora Não" closes it and a later failure does not reopen it', () => {
    permission.denied();
    fixture.detectChanges();
    later()!.click();
    fixture.detectChanges();
    expect(line()).toBeNull();
    expect(permission.denied()).toBe(false);
    fixture.detectChanges();
    expect(line()).toBeNull();
  });

  it('"Pedir" leaves the notice for the accept until the TV answers', async () => {
    permission.denied();
    fixture.detectChanges();
    api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
    button('Pedir')!.click();
    await fixture.whenStable();
    // A folha segue "pedindo" até o agente contar o aviso; um agente que não conta o estado deixa o recado valer.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(permission.waiting()).toBe(true);
    });
    expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
    expect(label()).toBe('Aceite na TV');
    expect(line()?.textContent).toContain('Aceite na TV e marque Sempre permitir');
  });

  it('shows a prompt opened automatically and replaces it with the result', () => {
    store.state.set({ ...HOT, adbPermission: 'pending' });
    fixture.detectChanges();
    expect(label()).toBe('Aceite na TV');
    expect(line()?.textContent).toContain('Aceite na TV e marque Sempre permitir');
    store.state.set({ ...HOT, adbPermission: 'granted' });
    fixture.detectChanges();
    expect(label()).toBe('TV liberada');
  });

  it('opens by itself when the TV forgot the permission, and only with a live connection', () => {
    store.link.set('offline');
    store.state.set({ ...HOT, adbPermission: 'missing', adbPermissionReason: 'tv_forgot' });
    fixture.detectChanges();
    expect(line()).toBeNull(); // estado guardado, sem rede: não diz o que a TV pensa agora
    store.link.set('ok');
    fixture.detectChanges();
    expect(line()).not.toBeNull();
  });

  it('never opens by itself for a TV that was never released', () => {
    store.state.set({ ...HOT, adbPermission: 'missing', adbPermissionReason: 'never' });
    fixture.detectChanges();
    expect(line()).toBeNull();
    store.state.set({ ...HOT, adbPermission: 'missing' });
    fixture.detectChanges();
    expect(line()).toBeNull();
  });

  it('says the TV showed nothing when the refused request brings no prompt', async () => {
    vi.useFakeTimers();
    try {
      api.state.mockResolvedValue({
        ...HOT,
        adbPermission: 'missing',
        adbPermissionReason: 'never',
      });
      permission.denied();
      fixture.detectChanges();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      void permission.ask();
      await vi.advanceTimersByTimeAsync(3000);
      fixture.detectChanges();
      expect(line()).toBeNull();
      expect(sheet()?.textContent).toContain('A TV não mostrou o pedido');
      expect(sheet()?.textContent).toContain('Depuração USB');
      // A saída fica à vista: pedir de novo ou deixar para depois.
      button('Tentar de Novo')!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores the state of an agent that is off', () => {
    store.state.set({ ...HOT, agentOnline: false, adbPermission: 'missing' });
    fixture.detectChanges();
    expect(line()).toBeNull();
  });

  it('tells an expired wait and offers to ask again', () => {
    store.state.set({ ...HOT, adbPermission: 'pending' });
    fixture.detectChanges();
    store.state.set({ ...HOT, adbPermission: 'missing', adbPermissionReason: 'prompt_expired' });
    fixture.detectChanges();
    expect(label()).toBe('Ninguém Aceitou');
    expect(line()?.textContent).toContain('Ninguém aceitou na TV');
    expect(button('Pedir')).toBeDefined();
  });

  it('offers "É a Mesma TV" for another device at the address, asks to confirm, and only then rebinds', async () => {
    permission.deviceChanged();
    fixture.detectChanges();
    expect(sheet()?.textContent).toContain('Outro aparelho respondeu no endereço da TV');
    expect(line()).toBeNull(); // não há como "pedir" a um aparelho que não é a TV
    button('É a Mesma TV')!.click();
    fixture.detectChanges();
    expect(sheet()?.textContent).toContain('Esta é a mesma TV? (ex.: trocou de Wi-Fi para cabo)');
    expect(api.rebindAdb).not.toHaveBeenCalled();
    button('Não')!.click();
    fixture.detectChanges();
    expect(sheet()?.textContent).toContain('Outro aparelho respondeu no endereço da TV');
    button('É a Mesma TV')!.click();
    fixture.detectChanges();
    button('Sim, É a Mesma')!.click();
    await fixture.whenStable();
    expect(api.rebindAdb).toHaveBeenCalledTimes(1);
    expect(api.refreshShortcuts).toHaveBeenCalledTimes(1); // o pedido de permissão de sempre
  });

  it('shows a guest "Peça ao dono da TV" instead of the "É a Mesma TV" button', () => {
    TestBed.inject(SessionState).setUser({
      id: 'convidada',
      email: 'c@exemplo.com',
      displayName: 'Convidada',
      role: 'guest',
    });
    permission.deviceChanged();
    fixture.detectChanges();
    expect(sheet()).toBeNull();
    expect(label()).toBe('Fale com o Dono');
    expect(line()?.textContent).toContain('Peça ao dono da TV');
    expect(line()?.querySelector('.act')).toBeNull();
    expect(later()).not.toBeNull();
  });

  it('shows a calm notice when the agent deleted the registration, and the confirmation explains the prompt', () => {
    store.state.set({
      ...HOT,
      adbPermission: 'missing',
      adbPermissionReason: 'registration_cleared',
    });
    fixture.detectChanges();
    expect(label()).toBe('Aceite na TV');
    expect(line()?.textContent).toContain('Permissão apagada: a TV mudou');
    expect(sheet()).toBeNull();
    permission.deviceChanged();
    fixture.detectChanges();
    button('É a Mesma TV')!.click();
    fixture.detectChanges();
    expect(sheet()?.textContent).toContain(
      'A TV vai pedir permissão; aceite marcando Sempre permitir.',
    );
  });

  it.each([
    ['noanswer', 'Sem Resposta', 'O pedido ficou sem resposta'],
    ['unreachable', 'TV sem Resposta', 'desligada ou em outra rede'],
    ['failed', 'Falha ao Conectar', 'Tente de novo'],
    ['outdated', 'Atualize o PC', 'precisa de uma atualização'],
  ] as const)(
    'says how the request ended (%s) and offers "Tentar"',
    async (phase, text, detail) => {
      permission.denied();
      permission.phase.set(phase);
      fixture.detectChanges();
      expect(label()).toBe(text);
      expect(line()?.textContent).toContain(detail);
      button('Tentar')!.click();
      await fixture.whenStable();
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
    },
  );

  it('says how to clear an old refusal on the TV, and "Agora Não" closes it', () => {
    permission.denied();
    permission.phase.set('refused');
    fixture.detectChanges();
    expect(sheet()?.textContent).toContain('Revogar autorizações de depuração USB');
    button('Agora Não')!.click();
    fixture.detectChanges();
    expect(permission.sheetOpen()).toBe(false);
  });

  it('a request made from the deleted registration notice shows its own failure', async () => {
    store.state.set({
      ...HOT,
      adbPermission: 'missing',
      adbPermissionReason: 'registration_cleared',
    });
    fixture.detectChanges();
    api.refreshShortcuts.mockRejectedValueOnce(new HttpErrorResponse({ status: 500 }));
    button('Pedir')!.click();
    await fixture.whenStable();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(label()).toBe('Falha ao Conectar');
    });
  });

  it('leaves the line to the page that draws it', () => {
    TestBed.runInInjectionContext(() => TestBed.inject(TvNoticeBoard).host());
    fixture.detectChanges();
    expect(root.querySelector('.tv-notice')).toBeNull();
  });
});
