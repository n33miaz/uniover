import { TestBed } from '@angular/core/testing';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { UnsavedWork } from '../../core/pwa/unsaved-work';
import { SessionState } from '../../core/session/session-state';
import { PcShareApi } from './pc-share-api';
import { PcShareSheet, pcShareUrl } from './pc-share-sheet';

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
const LINK = {
  id: 'l1',
  createdAt: '2026-12-25T10:00:00Z',
  expiresAt: '2026-12-27T10:00:00Z',
  scopes: ['control', 'screen', 'power'],
};
const BRUNO = {
  userId: 'b',
  displayName: 'Bruno',
  scopes: ['control', 'screen'],
  since: '2026-12-25T11:00:00Z',
  lastUsedAt: null,
};
const NAMELESS = {
  userId: 'c',
  displayName: '',
  scopes: ['control'],
  since: '2026-12-25T11:00:00Z',
  lastUsedAt: '2026-12-25T12:30:00Z',
};

const needsPassword = (action = 'devices.pair-self') =>
  new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', action);
const gone = () => new ApiProblem(404, 'not-found', 'x');
const date = (iso: string) =>
  new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(
    new Date(iso),
  );
const about = (url: string) => {
  const text = url.slice(url.indexOf('.', url.indexOf('#')) + 1);
  const bytes = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return JSON.parse(
    new TextDecoder().decode(Uint8Array.from(bytes, (char) => char.charCodeAt(0))),
  ) as unknown;
};
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};

describe('pcShareUrl', () => {
  it('keeps the secret and the description in the fragment', () => {
    const url = new URL(pcShareUrl(SECRET, { pc: 'PC', owner: 'Ana', scopes: ['control'] }));

    expect(url.origin).toBe(location.origin);
    expect(url.pathname).toBe('/pc/convite');
    expect(url.search).toBe('');
    expect(url.hash.startsWith(`#${SECRET}.`)).toBe(true);
  });

  it.each(['', 'a', 'ab', 'Computador do João 🖥️', '???>>>~~~'])(
    'encodes %j as unpadded base64url that decodes back',
    (name) => {
      const data = { pc: name, owner: name, scopes: ['control', 'power'] as const };
      const url = pcShareUrl(SECRET, data);

      expect(url.split('#')[1]).toMatch(/^[\w-]+\.[\w-]+$/);
      expect(about(url)).toEqual(data);
    },
  );
});

describe('PcShareSheet', () => {
  const api = {
    members: vi.fn(),
    links: vi.fn(),
    createLink: vi.fn(),
    revokeLink: vi.fn(),
    setScopes: vi.fn(),
    removeMember: vi.fn(),
    history: vi.fn(),
  };
  const stepUpWithPassword = vi.fn();
  const authorized = vi.fn();
  const closed = vi.fn();
  let fixture: ReturnType<typeof TestBed.createComponent<PcShareSheet>>;

  const root = () => fixture.nativeElement as HTMLElement;
  const find = <T extends Element = HTMLElement>(selector: string) =>
    root().querySelector<T & HTMLElement>(selector);
  const text = () => root().textContent ?? '';
  const button = (label: string) =>
    [...root().querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
  const toggles = (within: string) => [
    ...root().querySelectorAll<HTMLInputElement>(`${within} input[role="switch"]`),
  ];
  const link = () => find<HTMLInputElement>('input[readonly]');
  const password = () => find<HTMLInputElement>('input[type="password"]');
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  };
  const press = async (label: string) => {
    button(label)!.click();
    await settle();
  };
  const click = async (selector: string) => {
    find(selector)!.click();
    await settle();
  };
  const type = async (value: string) => {
    password()!.value = value;
    password()!.dispatchEvent(new Event('input'));
    await settle();
  };

  const mount = async (displayName: string | null = 'Alice') => {
    TestBed.configureTestingModule({
      providers: [
        { provide: PcShareApi, useValue: api },
        { provide: AuthApi, useValue: { stepUpWithPassword } },
        { provide: AuthService, useValue: { authorized } },
      ],
    });
    if (displayName !== null) {
      TestBed.inject(SessionState).setUser({
        id: 'me',
        email: 'me@example.com',
        displayName,
        role: 'guest',
        permissions: [],
      });
    }
    fixture = TestBed.createComponent(PcShareSheet);
    fixture.componentRef.setInput('pcId', 'pc-1');
    fixture.componentRef.setInput('name', 'Escritório');
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();
    await settle();
  };

  beforeEach(() => {
    vi.resetAllMocks();
    api.members.mockResolvedValue([BRUNO, NAMELESS]);
    api.links.mockResolvedValue([LINK]);
    api.createLink.mockResolvedValue({ id: 'l2', secret: SECRET });
    api.revokeLink.mockResolvedValue(undefined);
    api.setScopes.mockResolvedValue(undefined);
    api.removeMember.mockResolvedValue(undefined);
    api.history.mockResolvedValue([]);
    stepUpWithPassword.mockResolvedValue({});
    authorized.mockImplementation((call: (token: string) => unknown) => call('token'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('opening and closing', () => {
    it('names the computer and focuses the title', async () => {
      await mount();

      const title = find('#pc-share-title')!;
      expect(title.textContent?.trim()).toBe('Compartilhar Escritório');
      expect(document.activeElement).toBe(title);
    });

    it('closes on cancel, keeping the native dialog from closing by itself', async () => {
      const opener = document.body.appendChild(document.createElement('button'));
      opener.focus();
      await mount();
      const event = new Event('cancel', { cancelable: true });

      find('dialog')!.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(closed).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(opener);
      opener.remove();
    });

    it('closes on a tap that starts and ends on the backdrop', async () => {
      await mount();
      const dialog = find('dialog')!;
      const at = { bubbles: true, button: 0, clientX: 10, clientY: 10 };
      const down = new MouseEvent('pointerdown', at);
      Object.defineProperty(down, 'isPrimary', { value: true });

      dialog.dispatchEvent(down);
      dialog.dispatchEvent(new MouseEvent('click', at));

      expect(closed).toHaveBeenCalledTimes(1);
    });
  });

  describe('reading the lists', () => {
    it('shows a loading frame until both lists arrive', async () => {
      const links = deferred<unknown[]>();
      api.links.mockReturnValue(links.promise);
      await mount();

      expect(find('app-loading-frame')).not.toBeNull();
      expect(find('.members')).toBeNull();

      links.resolve([]);
      await settle();
      expect(find('app-loading-frame')).toBeNull();
      expect(find('.members')).not.toBeNull();
      expect(api.members).toHaveBeenCalledWith('pc-1');
      expect(api.links).toHaveBeenCalledWith('pc-1');
    });

    it.each(['members', 'links'] as const)('offers a retry when %s fails', async (list) => {
      api[list].mockRejectedValueOnce(networkProblem());
      await mount();

      expect(text()).toContain('Não deu para ver quem usa o PC.');
      expect(find('app-loading-frame')).toBeNull();

      await press('Tentar de Novo');
      expect(text()).not.toContain('Não deu para ver quem usa o PC.');
      expect(text()).toContain('Bruno');
    });

    it('says there is nobody else and hides the empty list of links', async () => {
      api.members.mockResolvedValue([]);
      api.links.mockResolvedValue([]);
      await mount();

      expect(text()).toContain('Só você.');
      expect(find('.links')).toBeNull();
    });

    it('shows each person with the last use and what is allowed', async () => {
      await mount();

      const people = [...root().querySelectorAll('.person')];
      expect(people[0].textContent).toContain('Bruno');
      expect(people[0].textContent).toContain('Ainda não usou');
      expect(people[1].textContent).toContain('Conta sem nome');
      expect(people[1].textContent).toContain(`Último uso em ${date(NAMELESS.lastUsedAt)}`);
      expect(toggles('.members').map((toggle) => toggle.checked)).toEqual([
        true,
        false,
        false,
        false,
      ]);
    });

    it('shows when each waiting link expires and what it allows', async () => {
      api.links.mockResolvedValue([LINK, { ...LINK, id: 'l3', scopes: ['control'] }]);
      await mount();

      const rows = [...root().querySelectorAll('.links li')];
      expect(rows[0].textContent).toContain(`Vale até ${date(LINK.expiresAt)}`);
      expect(rows[0].textContent).toContain('Controlar, ver a tela, desligar e reiniciar');
      expect(rows[1].querySelector('.ui-row-sub')?.textContent).toBe('Controlar');
    });

    it('reads an opened history again after a change', async () => {
      await mount();
      await press('Ver Histórico');
      expect(api.history).toHaveBeenCalledTimes(1);
      // The real API answers with a new array on every read.
      api.members.mockResolvedValue([BRUNO]);

      await click('.links button');
      expect(api.history).toHaveBeenCalledTimes(2);
    });
  });

  describe('new link', () => {
    it.each([
      [[], ['control']],
      [[1], ['control', 'power']],
      [
        [1, 0],
        ['control', 'screen', 'power'],
      ],
    ])('asks for the switches turned on, in a fixed order (%j)', async (turned, scopes) => {
      await mount();
      for (const index of turned) toggles('ul')[index].click();

      await press('Criar Link');

      expect(api.createLink).toHaveBeenCalledWith('pc-1', scopes);
      expect(about(link()!.value)).toEqual({ pc: 'Escritório', owner: 'Alice', scopes });
    });

    it('drops a permission that was turned off again', async () => {
      await mount();
      toggles('ul')[0].click();
      toggles('ul')[0].click();

      await press('Criar Link');

      expect(api.createLink).toHaveBeenCalledWith('pc-1', ['control']);
    });

    it('leaves the owner empty without a signed in user', async () => {
      await mount(null);
      await press('Criar Link');

      expect(about(link()!.value)).toMatchObject({ owner: '' });
    });

    it('holds the secret as unsaved work until the sheet goes away', async () => {
      await mount();
      const work = TestBed.inject(UnsavedWork);
      expect(work.reasons()).not.toContain('secret');

      await press('Criar Link');
      expect(work.reasons()).toContain('secret');

      fixture.destroy();
      expect(work.reasons()).not.toContain('secret');
    });

    it('asks only once while the first request is pending', async () => {
      const created = deferred<{ id: string; secret: string }>();
      api.createLink.mockReturnValue(created.promise);
      await mount();

      await press('Criar Link');
      expect(button('Criar Link')!.disabled).toBe(true);
      expect(find<HTMLButtonElement>('.links button')!.disabled).toBe(true);
      await click('.links button');
      expect(api.revokeLink).not.toHaveBeenCalled();

      created.resolve({ id: 'l2', secret: SECRET });
      await settle();
      expect(api.createLink).toHaveBeenCalledTimes(1);
      expect(button('Criar Outro Link')!.disabled).toBe(false);
    });

    it('copies the link, and forgets that once another one is made', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      await mount();
      await press('Criar Link');

      await press('Copiar Link');
      expect(writeText).toHaveBeenCalledWith(link()!.value);
      expect(button('Copiado')).toBeDefined();

      await press('Criar Outro Link');
      expect(button('Copiar Link')).toBeDefined();
    });

    it('explains how to copy by hand when the clipboard refuses', async () => {
      const writeText = vi.fn().mockRejectedValue(new Error('denied'));
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      await mount();
      await press('Criar Link');

      await press('Copiar Link');

      expect(find('[role="alert"]')?.textContent).toContain('Não deu para copiar');
      expect(button('Copiado')).toBeUndefined();
    });

    it('has no send button where the browser cannot share', async () => {
      vi.stubGlobal('navigator', {});
      await mount();
      await press('Criar Link');

      expect(button('Enviar')).toBeUndefined();
      expect(button('Copiar Link')!.classList).toContain('primary');
    });

    it('sends the link, and ignores a closed share sheet', async () => {
      const share = vi.fn().mockRejectedValue(new Error('AbortError'));
      vi.stubGlobal('navigator', { share });
      await mount();
      await press('Criar Link');

      await press('Enviar');

      expect(share).toHaveBeenCalledWith({ url: link()!.value });
      expect(find('[role="alert"]')).toBeNull();
    });
  });

  describe('waiting links', () => {
    it('takes the new link off the screen when it is the one cancelled', async () => {
      api.links.mockResolvedValue([{ ...LINK, id: 'l2' }]);
      await mount();
      await press('Criar Link');

      await click('.links button');

      expect(api.revokeLink).toHaveBeenCalledWith('pc-1', 'l2');
      expect(link()).toBeNull();
    });

    it('keeps the new link when another one is cancelled', async () => {
      await mount();
      await press('Criar Link');

      await click('.links button');

      expect(api.revokeLink).toHaveBeenCalledWith('pc-1', 'l1');
      expect(link()).not.toBeNull();
    });

    it('treats a link that is already gone as cancelled', async () => {
      api.links.mockResolvedValue([{ ...LINK, id: 'l2' }]);
      api.revokeLink.mockRejectedValue(gone());
      await mount();
      await press('Criar Link');
      api.links.mockResolvedValue([]);

      await click('.links button');

      expect(link()).toBeNull();
      expect(find('.links')).toBeNull();
      expect(find('[role="alert"]')).toBeNull();
    });

    it('keeps the link when cancelling fails', async () => {
      api.revokeLink.mockRejectedValue(networkProblem());
      await mount();

      await click('.links button');

      expect(find('.links li')).not.toBeNull();
      expect(text()).toContain('Sem sinal');
    });
  });

  describe('permissions of a person', () => {
    it('saves the whole list of scopes and shows what the server kept', async () => {
      await mount();
      api.members.mockResolvedValue([{ ...BRUNO, scopes: ['control', 'screen', 'power'] }]);

      toggles('.members')[1].click();
      await settle();

      expect(api.setScopes).toHaveBeenCalledWith('pc-1', 'b', ['control', 'screen', 'power']);
      expect(toggles('.members').map((toggle) => toggle.checked)).toEqual([true, true]);
    });

    it('puts the switch back when the change fails', async () => {
      api.setScopes.mockRejectedValue(new Error('boom'));
      await mount();

      toggles('.members')[0].click();
      await settle();

      expect(api.setScopes).toHaveBeenCalledWith('pc-1', 'b', ['control']);
      expect(toggles('.members')[0].checked).toBe(true);
      expect(text()).toContain('Não deu certo');
    });

    it('puts the switch back while another request is pending', async () => {
      api.createLink.mockReturnValue(deferred().promise);
      await mount();
      await press('Criar Link');

      toggles('.members')[1].click();
      await settle();

      expect(api.setScopes).not.toHaveBeenCalled();
      expect(toggles('.members')[1].checked).toBe(false);
    });

    it('reads the lists again, without an error, when the person is gone', async () => {
      api.setScopes.mockRejectedValue(gone());
      await mount();
      api.members.mockResolvedValue([]);

      toggles('.members')[0].click();
      await settle();

      expect(text()).toContain('Só você.');
      expect(find('[role="alert"]')).toBeNull();
    });
  });

  describe('removing a person', () => {
    it('asks first, with the focus on keeping the access', async () => {
      await mount();

      await click('#pc-share-remove-b');

      expect(api.removeMember).not.toHaveBeenCalled();
      expect(text()).toContain('Remover o acesso?');
      expect(document.activeElement).toBe(find('.question .sheet-buttons button'));
    });

    it('gives the focus back to the remove button when the access is kept', async () => {
      await mount();
      await click('#pc-share-remove-b');

      await click('.question .sheet-buttons button');

      expect(api.removeMember).not.toHaveBeenCalled();
      expect(text()).not.toContain('Remover o acesso?');
      expect(document.activeElement).toBe(find('#pc-share-remove-b'));
    });

    it('removes the person and moves the focus to the title', async () => {
      await mount();
      await click('#pc-share-remove-b');
      api.members.mockResolvedValue([NAMELESS]);

      await click('.question button.danger');

      expect(api.removeMember).toHaveBeenCalledWith('pc-1', 'b');
      expect(text()).not.toContain('Bruno');
      expect(document.activeElement).toBe(find('#pc-share-title'));
    });
  });

  describe('password confirmation', () => {
    const ask = async () => {
      api.createLink.mockRejectedValueOnce(needsPassword());
      await mount();
      await press('Criar Link');
    };

    it('focuses the password and needs one to confirm', async () => {
      await ask();

      expect(document.activeElement).toBe(password());
      expect(button('Confirmar')!.disabled).toBe(true);
      find('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
      expect(stepUpWithPassword).not.toHaveBeenCalled();
    });

    it('confirms with the password and repeats the request', async () => {
      await ask();
      await type('secret phrase');

      await press('Confirmar');

      expect(authorized).toHaveBeenCalledWith(expect.any(Function), { stepUp: false });
      expect(stepUpWithPassword).toHaveBeenCalledWith(
        'token',
        'devices.pair-self',
        'secret phrase',
      );
      expect(api.createLink).toHaveBeenCalledTimes(2);
      expect(password()).toBeNull();
      expect(link()).not.toBeNull();
    });

    it('confirms once while the answer is pending', async () => {
      stepUpWithPassword.mockReturnValue(deferred().promise);
      await ask();
      await type('secret phrase');

      await press('Confirmar');
      find('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();

      expect(button('Confirmar')!.disabled).toBe(true);
      expect(stepUpWithPassword).toHaveBeenCalledTimes(1);
    });

    it('stays on the form after a wrong password', async () => {
      stepUpWithPassword.mockRejectedValueOnce(new ApiProblem(403, 'invalid-password', 'x'));
      await ask();
      await type('wrong');

      await press('Confirmar');

      expect(text()).toContain('Senha incorreta');
      expect(password()).not.toBeNull();
      expect(button('Confirmar')!.disabled).toBe(false);
      expect(api.createLink).toHaveBeenCalledTimes(1);
    });

    it('drops the request, the password and the error on going back', async () => {
      stepUpWithPassword.mockRejectedValueOnce(new ApiProblem(403, 'invalid-password', 'x'));
      await ask();
      await type('wrong');
      await press('Confirmar');

      await press('Voltar');

      expect(password()).toBeNull();
      expect(find('[role="alert"]')).toBeNull();
      expect(button('Criar Link')).toBeDefined();
      api.createLink.mockRejectedValueOnce(needsPassword());
      await press('Criar Link');
      expect(password()!.value).toBe('');
    });

    it.each([
      ['going back', () => press('Voltar')],
      [
        'closing the sheet',
        async () => {
          find('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
          await settle();
        },
      ],
    ])('abandons the request on %s while the password is checked', async (_case, leave) => {
      const checked = deferred<object>();
      stepUpWithPassword.mockReturnValue(checked.promise);
      await ask();
      await type('secret phrase');
      await press('Confirmar');

      await leave();
      checked.resolve({});
      await settle();

      expect(api.createLink).toHaveBeenCalledTimes(1);
      expect(link()).toBeNull();
      expect(button('Criar Link')!.disabled).toBe(false);
    });

    it('shows no password error after going back during the check', async () => {
      const checked = deferred<object>();
      stepUpWithPassword.mockReturnValue(checked.promise);
      await ask();
      await type('wrong');
      await press('Confirmar');

      await press('Voltar');
      checked.reject(new ApiProblem(403, 'invalid-password', 'x'));
      await settle();

      expect(find('[role="alert"]')).toBeNull();
      expect(button('Criar Link')!.disabled).toBe(false);
    });

    it('asks for the password to remove a person, then removes', async () => {
      api.removeMember.mockRejectedValueOnce(needsPassword());
      await mount();
      await click('#pc-share-remove-b');
      await click('.question button.danger');
      expect(document.activeElement).toBe(password());
      await type('secret phrase');

      await press('Confirmar');

      expect(api.removeMember).toHaveBeenCalledTimes(2);
      expect(password()).toBeNull();
    });
  });

  describe('errors', () => {
    it.each([
      [
        'too many links',
        new ApiProblem(409, 'pc-too-many-share-links', 'x'),
        'Há links demais esperando',
      ],
      ['another confirmation', needsPassword('devices.other'), 'Faltou a confirmação'],
      ['no network', networkProblem(), 'Sem sinal'],
      ['a server failure', new ApiProblem(500, 'internal', 'x'), 'Não deu certo'],
      ['an unknown failure', new Error('boom'), 'Não deu certo'],
    ])('explains %s', async (_case, error, message) => {
      api.createLink.mockRejectedValueOnce(error);
      await mount();

      await press('Criar Link');

      expect(find('[role="alert"]')?.textContent).toContain(message);
      expect(password()).toBeNull();
      expect(link()).toBeNull();
    });

    it('clears the error on the next request', async () => {
      api.createLink.mockRejectedValueOnce(networkProblem());
      await mount();
      await press('Criar Link');

      await press('Criar Link');

      expect(find('[role="alert"]')).toBeNull();
    });
  });
});
