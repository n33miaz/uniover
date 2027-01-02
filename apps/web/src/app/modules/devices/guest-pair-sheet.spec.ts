import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { SessionState } from '../../core/session/session-state';
import { DevicesApi } from './devices-api';
import { GuestPairSheet, PAIR_SELF_ACTION } from './guest-pair-sheet';

describe('GuestPairSheet', () => {
  const api = { approveOwn: vi.fn(), deny: vi.fn() };
  const authApi = { stepUpWithPassword: vi.fn() };
  const calls: string[] = [];

  beforeEach(() => {
    calls.length = 0;
    api.deny.mockReset().mockResolvedValue(undefined);
    api.approveOwn.mockReset().mockImplementation(() => {
      calls.push('approve');
      return Promise.resolve();
    });
    authApi.stepUpWithPassword.mockReset().mockImplementation(() => {
      calls.push('password');
      return Promise.resolve({ action: PAIR_SELF_ACTION, expiresAt: '2026-10-24T12:00:00Z' });
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: DevicesApi, useValue: api },
        { provide: AuthApi, useValue: authApi },
        {
          provide: AuthService,
          useValue: { authorized: (call: (token: string) => unknown) => call('token') },
        },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'guest-1',
      email: 'g@example.com',
      displayName: 'Raphael',
      role: 'guest',
      permissions: ['module:tv'],
    });
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  async function render(code = 'bcdf2345') {
    const fixture = TestBed.createComponent(GuestPairSheet);
    fixture.componentRef.setInput('initialCode', code);
    const done = vi.fn();
    const closed = vi.fn();
    fixture.componentInstance.done.subscribe(done);
    fixture.componentInstance.closed.subscribe(closed);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const field = (id: string) => el.querySelector<HTMLInputElement>(`#${id}`)!;
    const type = (id: string, value: string) => {
      const input = field(id);
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    const submit = () => el.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    return { fixture, el, field, type, submit, done, closed };
  }

  it('comes with the code and an empty nickname, and asks for the password', async () => {
    const { field, submit } = await render();
    expect(field('guest-pair-code').value).toBe('BCDF-2345');
    expect(field('guest-pair-name').value).toBe('');
    expect(field('guest-pair-name').placeholder).toBe('TV');
    expect(field('guest-pair-name').maxLength).toBe(20);
    expect(field('guest-pair-password').type).toBe('password');
    expect(field('guest-pair-password').getAttribute('autocomplete')).toBe('current-password');
    // Sem a senha não aprova.
    expect(submit().disabled).toBe(true);
  });

  describe('without the TV (only the PC control)', () => {
    async function renderWithoutTv() {
      const view = await render();
      view.fixture.componentRef.setInput('withTv', false);
      view.fixture.detectChanges();
      await view.fixture.whenStable();
      return view;
    }

    it('asks no TV name and says the PC is controlled by the app', async () => {
      const { el, field, submit, type } = await renderWithoutTv();
      expect(el.querySelector('#guest-pair-name')).toBeNull();
      expect(el.querySelector('#guest-pair-no-tv')).toBeNull();
      expect(el.textContent).toContain('Este PC passa a ser controlado pelo app.');
      expect(el.textContent).not.toContain('controlar a sua TV');
      expect(field('guest-pair-code').value).toBe('BCDF-2345');
      type('guest-pair-password', 'minha-senha-123');
      expect(submit().disabled).toBe(false);
    });

    it('confirms the password and approves with no TV name', async () => {
      const { type, submit, done, fixture } = await renderWithoutTv();
      type('guest-pair-password', 'minha-senha-123');
      submit().click();
      await vi.waitFor(() => expect(api.approveOwn).toHaveBeenCalled());

      expect(api.approveOwn).toHaveBeenCalledExactlyOnceWith('BCDF2345', null, false);
      expect(calls).toEqual(['password', 'approve']);
      fixture.detectChanges();
      await vi.waitFor(() =>
        expect(done).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ kind: 'approved', tv: false }),
        ),
      );
    });
  });

  it('lets an account with the TV say this PC has none', async () => {
    const { fixture, field, type, submit, el, done } = await render();
    type('guest-pair-name', 'a!');
    field('guest-pair-no-tv').click();
    fixture.detectChanges();
    expect(el.querySelector('#guest-pair-name')).toBeNull();
    expect(el.textContent).toContain('Este PC passa a ser controlado pelo app.');
    type('guest-pair-password', 'minha-senha-123');
    submit().click();
    await vi.waitFor(() => expect(api.approveOwn).toHaveBeenCalled());
    expect(api.approveOwn).toHaveBeenCalledExactlyOnceWith('BCDF2345', null, false);
    await vi.waitFor(() =>
      expect(done).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tv: false })),
    );
  });

  describe('refusing a code that is not theirs', () => {
    const refuse = (el: HTMLElement) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === 'Não fui eu',
      )!;

    it('refuses without asking the password and tells the page', async () => {
      const { el, done } = await render();
      refuse(el).click();
      await vi.waitFor(() => expect(done).toHaveBeenCalledExactlyOnceWith({ kind: 'denied' }));
      expect(api.deny).toHaveBeenCalledExactlyOnceWith('BCDF2345');
      expect(authApi.stepUpWithPassword).not.toHaveBeenCalled();
      expect(api.approveOwn).not.toHaveBeenCalled();
    });

    it('needs a whole code', async () => {
      const { el } = await render('bcd');
      expect(refuse(el).disabled).toBe(true);
    });

    it.each([
      [404, 'Código inválido, vencido, já usado ou recusado.'],
      [500, 'Não foi possível recusar agora.'],
    ])('explains a %i and stays open', async (status, message) => {
      api.deny.mockRejectedValue(new HttpErrorResponse({ status }));
      const { fixture, el, done } = await render();
      refuse(el).click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(el.querySelector('.error')?.textContent).toContain(message);
      });
      expect(done).not.toHaveBeenCalled();
    });
  });

  it('shows no choice of people: the TV is only his', async () => {
    const { el } = await render();
    expect(el.querySelectorAll('input[role="switch"]:not(#guest-pair-no-tv)')).toHaveLength(0);
    expect(el.textContent).not.toContain('Para Quem é a TV');
  });

  it('confirms the password first and then approves his own PC with the nickname', async () => {
    const { fixture, type, submit, done } = await render();
    type('guest-pair-name', 'Sala');
    type('guest-pair-password', 'minha-senha-123');
    expect(submit().disabled).toBe(false);
    submit().click();
    await vi.waitFor(() => expect(api.approveOwn).toHaveBeenCalled());

    expect(authApi.stepUpWithPassword).toHaveBeenCalledExactlyOnceWith(
      'token',
      'devices.pair-self',
      'minha-senha-123',
    );
    expect(api.approveOwn).toHaveBeenCalledExactlyOnceWith('BCDF2345', 'Sala');
    expect(calls).toEqual(['password', 'approve']);
    fixture.detectChanges();
    await vi.waitFor(() => expect(done).toHaveBeenCalled());
  });

  it('sends no name when the nickname is left empty, so the TV is just "TV"', async () => {
    const { type, submit } = await render();
    type('guest-pair-password', 'minha-senha-123');
    submit().click();
    await vi.waitFor(() => expect(api.approveOwn).toHaveBeenCalled());
    expect(api.approveOwn).toHaveBeenCalledExactlyOnceWith('BCDF2345', null);
  });

  it('does not approve when the password is wrong, and says so', async () => {
    authApi.stepUpWithPassword.mockRejectedValue(
      new ApiProblem(403, 'invalid-password', 'Senha incorreta.'),
    );
    const { fixture, el, type, submit, done } = await render();
    type('guest-pair-password', 'errada');
    submit().click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.error')?.textContent).toContain('Senha incorreta.');
    });
    expect(api.approveOwn).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
  });

  it('explains the limit of computers', async () => {
    api.approveOwn.mockRejectedValue(new ApiProblem(409, 'guest-agent-limit', 'limite'));
    const { fixture, el, type, submit } = await render();
    type('guest-pair-password', 'minha-senha-123');
    submit().click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.error')?.textContent).toContain(
        'Peça ao administrador para tirar o acesso de um.',
      );
    });
  });

  it('says the code is invalid or expired on 404 and a network failure on status 0', async () => {
    api.approveOwn.mockRejectedValueOnce(new HttpErrorResponse({ status: 404 }));
    const { fixture, el, type, submit } = await render();
    type('guest-pair-password', 'minha-senha-123');
    submit().click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.error')?.textContent).toContain(
        'Código inválido, vencido, já usado ou recusado.',
      );
    });
    api.approveOwn.mockRejectedValueOnce(new HttpErrorResponse({ status: 0 }));
    type('guest-pair-code', 'ghjk6789');
    submit().click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.error')?.textContent).toContain('Sem conexão');
    });
  });

  it('cannot be submitted without a network', async () => {
    const { fixture, type, submit } = await render();
    type('guest-pair-password', 'minha-senha-123');
    TestBed.inject(ConnectivityService).online.set(false);
    fixture.detectChanges();
    expect(submit().disabled).toBe(true);
  });

  describe('giving the focus back to whatever opened it', () => {
    let opener: HTMLButtonElement;

    beforeEach(() => {
      opener = document.createElement('button');
      document.body.append(opener);
      opener.focus();
    });

    afterEach(() => opener.remove());

    async function renderOpen() {
      const view = await render();
      const dialog = view.el.querySelector<HTMLDialogElement>('dialog')!;
      view.field('guest-pair-password').focus();
      expect(dialog.open).toBe(true);
      expect(document.activeElement).not.toBe(opener);
      return { ...view, dialog };
    }

    const button = (el: HTMLElement, text: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === text,
      )!;

    it('closes and restores the focus on Cancelar', async () => {
      const { el, dialog, closed } = await renderOpen();
      button(el, 'Cancelar').click();
      await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(opener);
    });

    it('closes and restores the focus on Esc', async () => {
      const { dialog, closed } = await renderOpen();
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(opener);
    });

    it('closes and restores the focus after approving', async () => {
      const { dialog, type, submit, done } = await renderOpen();
      type('guest-pair-password', 'minha-senha-123');
      submit().click();
      await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(opener);
    });

    it('closes and restores the focus after refusing', async () => {
      const { el, dialog, done } = await renderOpen();
      button(el, 'Não fui eu').click();
      await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(opener);
    });
  });

  it('cancels without calling the API', async () => {
    const { fixture, el, closed } = await render();
    Array.from(el.querySelectorAll<HTMLButtonElement>('button'))
      .find((b) => b.textContent?.trim() === 'Cancelar')!
      .click();
    fixture.detectChanges();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    expect(authApi.stepUpWithPassword).not.toHaveBeenCalled();
    expect(api.approveOwn).not.toHaveBeenCalled();
  });

  it('stays open when dismissed while the approval is pending', async () => {
    let answer!: () => void;
    api.approveOwn.mockImplementation(() => new Promise<void>((resolve) => (answer = resolve)));
    const { fixture, el, type, submit, done, closed } = await render();
    type('guest-pair-password', 'minha-senha-123');
    submit().click();
    await vi.waitFor(() => expect(api.approveOwn).toHaveBeenCalled());
    fixture.detectChanges();

    const cancel = Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Cancelar',
    )!;
    expect(cancel.disabled).toBe(true);
    const dialog = el.querySelector<HTMLDialogElement>('dialog')!;
    // Esc
    const escape = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    // Backdrop
    Object.defineProperty(dialog, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 10, top: 10, right: 300, bottom: 500 }),
    });
    dialog.dispatchEvent(
      Object.assign(new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0 }), {
        isPrimary: true,
      }),
    );
    dialog.dispatchEvent(new MouseEvent('click', { clientX: 0, clientY: 0 }));
    expect(closed).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Enviando…');

    answer();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(closed).not.toHaveBeenCalled();
  });

  it('closes from the backdrop with the same exit path as Cancelar', async () => {
    const { el, closed } = await render();
    const dialog = el.querySelector<HTMLDialogElement>('dialog')!;
    Object.defineProperty(dialog, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 10, top: 10, right: 300, bottom: 500 }),
    });
    dialog.dispatchEvent(
      Object.assign(new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0 }), {
        isPrimary: true,
      }),
    );
    dialog.dispatchEvent(new MouseEvent('click', { clientX: 0, clientY: 0 }));

    expect(closed).toHaveBeenCalledOnce();
    expect(authApi.stepUpWithPassword).not.toHaveBeenCalled();
    expect(api.approveOwn).not.toHaveBeenCalled();
  });

  it('says whose the computer will be and hands over the code when the account is another', async () => {
    const { fixture, el } = await render();
    const owner = el.querySelector('app-pc-owner')!;
    expect(owner.textContent).toContain('Este computador será de Raphael');
    expect(owner.textContent).toContain('g@example.com');
    const switched = vi.fn();
    fixture.componentInstance.switchAccount.subscribe(switched);
    owner.querySelector<HTMLButtonElement>('.switch')!.click();
    expect(switched).toHaveBeenCalledExactlyOnceWith('BCDF-2345');
    expect(api.approveOwn).not.toHaveBeenCalled();
  });

  it('a code that is over leaves one main action, which starts with another code', async () => {
    api.approveOwn.mockRejectedValue(
      new HttpErrorResponse({
        status: 404,
        error: { type: 'https://uniover.app/problems/pairing-not-found', title: 'x' },
      }),
    );
    const { fixture, el, field, type, submit } = await render();
    type('guest-pair-password', 'senha-de-teste');
    submit().click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.error')?.textContent).toContain('vencido, já usado ou recusado');
    });
    const main = el.querySelectorAll<HTMLButtonElement>('.ui-btn.primary');
    expect(Array.from(main).map((b) => b.textContent?.trim())).toEqual(['Digitar Outro Código']);
    main[0].click();
    fixture.detectChanges();
    expect(field('guest-pair-code').value).toBe('');
    expect(document.activeElement).toBe(field('guest-pair-code'));
    expect(el.querySelector('.error')).toBeNull();
    expect(submit().textContent?.trim()).toBe('Aprovar');
  });
});
