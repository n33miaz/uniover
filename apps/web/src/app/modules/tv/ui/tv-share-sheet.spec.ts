import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiProblem } from '../../../core/auth/api-problem';
import { AuthApi } from '../../../core/auth/auth-api';
import { AuthService } from '../../../core/auth/auth.service';
import { SessionState } from '../../../core/session/session-state';
import { TvPeople } from '../../../core/tv-people/tv-people';
import { TvSelection } from '../data/tv-selection';
import { TvShareApi } from '../data/tv-share-api';
import { TvStore } from '../data/tv-store';
import type { TvSummary } from '../data/tv-types';
import { createFakeTvStore, makeTv } from '../tv-test-kit';
import { TvMenu } from './tv-menu';

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
const LINK = { id: 'l1', createdAt: '2026-12-23T10:00:00Z', expiresAt: '2026-12-25T10:00:00Z' };
const needsPassword = () =>
  new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', 'devices.pair-self');

describe('sharing a TV from its menu', () => {
  const api = {
    links: vi.fn(),
    createLink: vi.fn(),
    revokeLink: vi.fn(),
    people: vi.fn(),
    changeMembers: vi.fn(),
  };
  const tvPeople = { members: vi.fn(), change: vi.fn() };
  const stepUpWithPassword = vi.fn();
  let fixture: ReturnType<typeof TestBed.createComponent<TvMenu>>;

  const root = () => fixture.nativeElement as HTMLElement;
  const sheet = () => root().querySelector('app-tv-share-sheet');
  const button = (label: string) =>
    [...root().querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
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

  const mount = (tv: Partial<TvSummary>, role: 'guest' | 'owner' = 'guest') => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: createFakeTvStore() },
        { provide: TvShareApi, useValue: api },
        { provide: TvPeople, useValue: tvPeople },
        { provide: AuthApi, useValue: { stepUpWithPassword } },
        {
          provide: AuthService,
          useValue: { authorized: (call: (token: string) => unknown) => call('token') },
        },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'me',
      email: 'me@example.com',
      displayName: 'Alice',
      role,
      permissions: ['module:tv', 'tv:control'],
    });
    TestBed.inject(TvSelection).setTvs([makeTv('t1', tv)]);
    fixture = TestBed.createComponent(TvMenu);
    fixture.detectChanges();
  };

  const open = async (role: 'guest' | 'owner' = 'guest') => {
    mount({ agentSlug: 'meu-pc' }, role);
    await press('Compartilhar TV');
  };

  beforeEach(() => {
    vi.resetAllMocks();
    tvPeople.members.mockResolvedValue([
      { userId: 'me', displayName: 'Alice' },
      { userId: 'b', displayName: 'Bruno' },
    ]);
    api.links.mockResolvedValue([LINK]);
    api.createLink.mockResolvedValue({ id: 'l2', secret: SECRET, expiresAt: LINK.expiresAt });
    api.revokeLink.mockResolvedValue(undefined);
    tvPeople.change.mockResolvedValue(['me']);
    api.people.mockResolvedValue([
      { id: 'b', name: 'Bruno', uses: true, paused: false, opensTv: true },
    ]);
    stepUpWithPassword.mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it.each(['guest', 'owner'] as const)(
    'has no entry for a TV the account (%s) does not own',
    (role) => {
      mount({ agentSlug: null }, role);
      expect(button('Compartilhar TV')).toBeUndefined();
    },
  );

  it.each(['guest', 'owner'] as const)(
    'shares a TV without a computer that the server says is of the account (%s)',
    async (role) => {
      mount({ agentSlug: null, appOnly: true, isOwner: true }, role);
      await press('Compartilhar TV');
      expect(role === 'owner' ? api.people : tvPeople.members).toHaveBeenCalledWith('t1');
    },
  );

  it('has no entry for a TV without a computer that the account only received', () => {
    mount({ agentSlug: null, appOnly: true, isOwner: false });
    expect(button('Compartilhar TV')).toBeUndefined();
  });

  it('shows who has the TV and the live links, with no way to remove the account itself', async () => {
    await open();
    expect(tvPeople.members).toHaveBeenCalledWith('t1');
    expect(sheet()?.textContent).toContain('Bruno');
    expect(sheet()?.querySelectorAll('.members button')).toHaveLength(1);
    expect(sheet()?.querySelectorAll('.links li')).toHaveLength(1);
  });

  it('has one main action at a time: create the link, then copy it', async () => {
    const primary = () =>
      [...sheet()!.querySelectorAll('.ui-btn.primary')].map((item) => item.textContent?.trim());
    await open();
    expect(primary()).toEqual(['Criar Link']);
    await press('Criar Link');
    expect(primary()).toEqual(['Copiar Link']);
  });

  it('shows the new link once, with the secret only in the fragment', async () => {
    await open();
    await press('Criar Link');
    const field = sheet()!.querySelector<HTMLInputElement>('input[readonly]')!;
    expect(field.value).toBe(`${location.origin}/tv/convite#${SECRET}`);
    expect(new URL(field.value).search).toBe('');

    await press('Criar Outro Link');
    expect(sheet()!.querySelectorAll('input[readonly]')).toHaveLength(1);

    TestBed.inject(TvSelection).setTvs([]);
    await settle();
    TestBed.inject(TvSelection).setTvs([makeTv('t1', { agentSlug: 'meu-pc' })]);
    await settle();
    expect(root().querySelector('input[readonly]')).toBeNull();
  });

  it('copies the link, and offers to send it only where the browser can', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await open();
    await press('Criar Link');
    expect(button('Enviar')).toBeUndefined();
    await press('Copiar Link');
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/tv/convite#${SECRET}`);
    expect(button('Copiado')).toBeDefined();
  });

  it('cancels a link, and removes a person only after the question', async () => {
    await open();
    root().querySelector<HTMLButtonElement>('.links button')!.click();
    await settle();
    expect(api.revokeLink).toHaveBeenCalledWith('t1', 'l1');
    await press('Remover');
    expect(tvPeople.change).not.toHaveBeenCalled();
    expect(root().querySelector('.members')?.textContent).toContain('Remover o acesso?');
    await press('Remover Acesso');
    expect(tvPeople.change).toHaveBeenCalledExactlyOnceWith('t1', new Map([['b', false]]));
  });

  it('gives up the removal with "Cancelar" and gives the focus back', async () => {
    await open();
    await press('Remover');
    await vi.waitFor(() => expect(document.activeElement).toBe(button('Cancelar')));
    await press('Cancelar');
    expect(tvPeople.change).not.toHaveBeenCalled();
    expect(button('Remover Acesso')).toBeUndefined();
    await vi.waitFor(() => expect(document.activeElement).toBe(button('Remover')));
  });

  it('asks the password when the API wants it, then repeats what was asked', async () => {
    api.createLink.mockRejectedValueOnce(needsPassword());
    await open();
    await press('Criar Link');
    const field = root().querySelector<HTMLInputElement>('input[type="password"]')!;
    field.value = 'minha senha';
    field.dispatchEvent(new Event('input'));
    await settle();
    await press('Confirmar');
    expect(stepUpWithPassword).toHaveBeenCalledWith('token', 'devices.pair-self', 'minha senha');
    expect(api.createLink).toHaveBeenCalledTimes(2);
    expect(root().querySelector('input[type="password"]')).toBeNull();
    expect(root().querySelector('input[readonly]')).not.toBeNull();
  });

  it('keeps asking after a wrong password and changes nothing', async () => {
    tvPeople.change.mockRejectedValueOnce(needsPassword());
    stepUpWithPassword.mockRejectedValueOnce(new ApiProblem(403, 'invalid-password', 'x'));
    await open();
    await press('Remover');
    await press('Remover Acesso');
    const field = root().querySelector<HTMLInputElement>('input[type="password"]')!;
    field.value = 'errada';
    field.dispatchEvent(new Event('input'));
    await settle();
    await press('Confirmar');
    expect(sheet()?.textContent).toContain('Senha incorreta');
    expect(root().querySelector('input[type="password"]')).not.toBeNull();
    expect(tvPeople.change).toHaveBeenCalledTimes(1);
  });

  it('never asks the administrator for the password: a refused passkey only says nothing changed', async () => {
    api.createLink.mockRejectedValueOnce(
      new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', 'tv.bind-agent'),
    );
    await open('owner');
    await press('Criar Link');
    expect(root().querySelector('input[type="password"]')).toBeNull();
    expect(sheet()?.textContent).toContain('Nada mudou');
  });

  it('says when too many links are waiting', async () => {
    api.createLink.mockRejectedValueOnce(new ApiProblem(409, 'tv-too-many-share-links', 'x'));
    await open();
    await press('Criar Link');
    expect(sheet()?.textContent).toContain('links demais');
  });

  it('gives the administrator the switches above the link, in place of the list of who uses it', async () => {
    await open('owner');
    const list = sheet()!.querySelector('app-tv-people-list')!;
    expect(list.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(sheet()!.querySelector('.members')).toBeNull();
    expect(
      list.compareDocumentPosition(button('Criar Link')!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(sheet()!.querySelectorAll('.links li')).toHaveLength(1);
  });

  it('shows no switch to an owner who is not the administrator, only the removal', async () => {
    await open('guest');
    expect(sheet()!.querySelector('[role="switch"]')).toBeNull();
    expect(api.people).not.toHaveBeenCalled();
    expect(sheet()!.querySelectorAll('.members button')).toHaveLength(1);
  });

  it.each([
    ['guest', 'Não deu para ver quem usa a TV.'],
    ['owner', 'Não deu para ver os links.'],
  ] as const)('says the lists failed to load (%s) and reads them again', async (role, message) => {
    api.links.mockRejectedValueOnce(new Error('offline'));
    await open(role);
    expect(sheet()?.textContent).toContain(message);
    expect(sheet()!.querySelector('.links')).toBeNull();

    await press('Tentar de Novo');
    expect(sheet()?.textContent).not.toContain(message);
    expect(sheet()!.querySelectorAll('.links li')).toHaveLength(1);
  });

  it('shows a loading frame until the lists arrive', async () => {
    api.links.mockReturnValue(new Promise(() => undefined));
    await open();
    expect(sheet()!.querySelector('app-loading-frame')).not.toBeNull();
    expect(sheet()!.querySelector('.members')).toBeNull();
  });

  it('says when nobody uses the TV, and hides the links when none is waiting', async () => {
    tvPeople.members.mockResolvedValue([]);
    api.links.mockResolvedValue([]);
    await open();
    expect(sheet()!.querySelector('.members')?.textContent).toContain('Ninguém ainda.');
    expect(sheet()!.querySelector('.links')).toBeNull();
  });

  it('names a person who has no display name', async () => {
    tvPeople.members.mockResolvedValue([{ userId: 'c', displayName: '' }]);
    await open();
    expect(sheet()!.querySelector('.members')?.textContent).toContain('Conta sem nome');
  });

  it('says how to copy by hand when the clipboard refuses', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await open();
    await press('Criar Link');
    await press('Copiar Link');
    expect(sheet()?.textContent).toContain('Não deu para copiar');
    expect(button('Copiado')).toBeUndefined();
  });

  it('sends the link, and keeps it quietly when the person closes the share panel', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('closed', 'AbortError'));
    vi.stubGlobal('navigator', { share });
    await open();
    await press('Criar Link');
    await press('Enviar');
    expect(share).toHaveBeenCalledExactlyOnceWith({
      url: `${location.origin}/tv/convite#${SECRET}`,
    });
    expect(sheet()!.querySelector('[role="alert"]')).toBeNull();
    expect(sheet()!.querySelector('input[readonly]')).not.toBeNull();
  });

  it('sends no empty password, and drops the request with "Voltar"', async () => {
    api.createLink.mockRejectedValueOnce(needsPassword());
    await open();
    await press('Criar Link');
    expect(button('Confirmar')!.disabled).toBe(true);
    sheet()!
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(stepUpWithPassword).not.toHaveBeenCalled();

    await press('Voltar');
    expect(sheet()!.querySelector('input[type="password"]')).toBeNull();
    expect(button('Criar Link')).toBeDefined();
    expect(api.createLink).toHaveBeenCalledTimes(1);
  });

  it('asks no password for a confirmation of another action', async () => {
    api.createLink.mockRejectedValueOnce(
      new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', 'tv.bind-agent'),
    );
    await open();
    await press('Criar Link');
    expect(sheet()!.querySelector('input[type="password"]')).toBeNull();
    expect(sheet()!.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('reports an unexpected failure and clears it on the next request', async () => {
    api.revokeLink.mockRejectedValueOnce(new Error('boom'));
    await open();
    sheet()!.querySelector<HTMLButtonElement>('.links button')!.click();
    await settle();
    expect(sheet()!.querySelector('[role="alert"]')?.textContent).toContain('Não deu certo');

    await press('Criar Link');
    expect(sheet()!.querySelector('[role="alert"]')).toBeNull();
  });

  it('holds the other actions while a request is running', async () => {
    api.createLink.mockReturnValue(new Promise(() => undefined));
    await open();
    await press('Criar Link');
    expect(button('Criar Link')!.disabled).toBe(true);
    expect(button('Remover')!.disabled).toBe(true);
    expect(sheet()!.querySelector<HTMLButtonElement>('.links button')!.disabled).toBe(true);
    expect(api.createLink).toHaveBeenCalledTimes(1);
  });
});
