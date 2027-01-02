import type { GuestInviteSummary, GuestSummary } from '../../core/auth/auth-api';
import {
  DAUGHTER,
  FakeServer,
  VISIT,
  household,
  member,
  open,
  settle,
  stepUp,
  tap,
  words,
} from './family-test-kit';

const NEIGHBOR = '00000000-0000-4000-8000-000000000005';
const COUSIN = '00000000-0000-4000-8000-000000000006';
const MANAGER = { manages: ['people'] };
const OWNER = { role: 'owner' as const };

const account = (id: string, displayName: string, more: Partial<GuestSummary> = {}) =>
  ({
    id,
    displayName,
    email: 'pessoa@exemplo.com',
    createdAt: '2026-10-01T12:00:00Z',
    disabledAt: null,
    pausedAt: null,
    permissions: ['module:tv'],
    managesPeople: false,
    ...more,
  }) satisfies GuestSummary;

const invite = (id: string, displayName: string, more: Partial<GuestInviteSummary> = {}) =>
  ({
    id,
    displayName,
    createdAt: '2026-10-01T12:00:00Z',
    expiresAt: '2030-01-01T12:00:00Z',
    usedAt: null,
    revokedAt: null,
    status: 'pending',
    permissions: [],
    ...more,
  }) satisfies GuestInviteSummary;

describe('FamilyAccounts', () => {
  let server: FakeServer;
  const guests = () => vi.spyOn(stepUp, 'guests');
  const invites = () => vi.spyOn(stepUp, 'guestInvites');
  const group = (el: HTMLElement) => el.querySelector<HTMLElement>('app-family-accounts section');
  const titles = (el: HTMLElement) =>
    [...(group(el)?.querySelectorAll('.ui-row-title') ?? [])].map(words);

  const inFamily = (el: HTMLElement) =>
    [...el.querySelectorAll('[href^="/familia/pessoa/"] .ui-row-title')].map(words);

  beforeEach(() => {
    localStorage.clear();
    server = new FakeServer();
    server.own = household([member(DAUGHTER, 'Bia')]);
  });
  afterEach(() => vi.restoreAllMocks());

  it('an account that administers nobody asks nothing new and sees no extra group', async () => {
    const asked = [guests(), invites()];
    const { el } = await open(server);
    expect(words(el)).toContain('Bia');
    for (const request of asked) expect(request).not.toHaveBeenCalled();
    expect(group(el)).toBeNull();
  });

  it.each([
    ['the owner', OWNER],
    ['a manager who is not the owner', MANAGER],
  ])('%s sees the other accounts, last on the page', async (_, who) => {
    guests().mockResolvedValue([account(NEIGHBOR, 'Davi')]);
    const { el } = await open(server, '/familia', [], who);
    expect(titles(el)).toEqual(['Davi']);
    expect(words(group(el)!.querySelector('h2'))).toContain('Outras Contas');
    expect([...el.querySelectorAll('section')].at(-1)).toBe(group(el));
  });

  it('a person of the family is listed once', async () => {
    guests().mockResolvedValue([account(DAUGHTER, 'Bia'), account(NEIGHBOR, 'Davi')]);
    const { el } = await open(server, '/familia', [], OWNER);
    expect(titles(el)).toEqual(['Davi']);
    expect([...el.querySelectorAll('.ui-row-title')].map(words).filter((n) => n === 'Bia')).toEqual(
      ['Bia'],
    );
  });

  it('with everybody in the family there is no group', async () => {
    guests().mockResolvedValue([account(DAUGHTER, 'Bia')]);
    const { el } = await open(server, '/familia', [], OWNER);
    expect(group(el)).toBeNull();
  });

  it('a row has only the chips that ask for attention, and who lost the access comes last', async () => {
    const at = '2026-12-01T12:00:00Z';
    guests().mockResolvedValue([
      account('a', 'Removido', { disabledAt: at, pausedAt: at, managesPeople: true }),
      account('b', 'Comum'),
      account('c', 'Gerente', { managesPeople: true }),
      account('d', 'Parado', { pausedAt: at }),
    ]);
    const { el } = await open(server, '/familia', [], OWNER);
    const rows = [...group(el)!.querySelectorAll('li')].map((row) => [
      words(row.querySelector('.ui-row-title')),
      ...[...row.querySelectorAll('.ui-chip')].map(words),
    ]);
    expect(rows).toEqual([
      ['Comum'],
      ['Gerente', 'Admin'],
      ['Parado', 'Pausado'],
      ['Removido', 'Acesso Removido'],
    ]);
  });

  it('a row opens the account, and the one without access has nothing to open', async () => {
    guests().mockResolvedValue([
      account(NEIGHBOR, 'Davi'),
      account(COUSIN, 'Eva', { disabledAt: '2026-12-01T12:00:00Z' }),
    ]);
    const { el } = await open(server, '/familia', [], MANAGER);
    const links = [...group(el)!.querySelectorAll('a')].map((link) => link.getAttribute('href'));
    expect(links).toEqual([`/ajustes/pessoas?pessoa=${NEIGHBOR}`]);
  });

  it('the family opens when the accounts fail, and they can be asked again', async () => {
    const asked = guests().mockRejectedValue(new Error('offline'));
    const screen = await open(server, '/familia', [], OWNER);
    expect(inFamily(screen.el)).toEqual(['Bia']);
    expect(words(group(screen.el)!.querySelector('[role="alert"]'))).toBe(
      'Não deu para abrir as outras contas.',
    );
    asked.mockResolvedValue([account(NEIGHBOR, 'Davi')]);
    await tap(screen, 'Tentar de Novo');
    expect(titles(screen.el)).toEqual(['Davi']);
    expect(group(screen.el)!.querySelector('[role="alert"]')).toBeNull();
  });

  it('the family opens when the accounts are slow', async () => {
    let answer: (list: GuestSummary[]) => void = () => undefined;
    guests().mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { el, fixture } = await open(server, '/familia', [], OWNER);
    expect(inFamily(el)).toEqual(['Bia']);
    expect(group(el)).toBeNull();
    answer([account(NEIGHBOR, 'Davi')]);
    await settle(fixture);
    expect(titles(el)).toEqual(['Davi']);
  });

  it('shows only the invites still open, and removes one after a question', async () => {
    invites().mockResolvedValue([
      invite('i1', 'Gil'),
      invite('i2', 'Usado', { status: 'used' }),
      invite('i3', 'Hugo'),
    ]);
    const revoke = vi.spyOn(stepUp, 'revokeGuestInvite');
    const screen = await open(server, '/familia', [], MANAGER);
    expect(titles(screen.el)).toEqual(['Gil', 'Hugo']);
    await tap(screen, 'Remover convite de Gil');
    expect(words(group(screen.el))).toContain('Remover este convite? O link para de funcionar.');
    expect(revoke).not.toHaveBeenCalled();
    await tap(screen, 'Voltar');
    expect(titles(screen.el)).toEqual(['Gil', 'Hugo']);
    await tap(screen, 'Remover convite de Gil');
    await tap(screen, 'Remover');
    expect(revoke.mock.calls).toEqual([['t', 'i1']]);
    expect(titles(screen.el)).toEqual(['Hugo']);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Remover convite de Hugo');
  });

  it('an invite that could not be removed stays, and the screen says so', async () => {
    invites().mockResolvedValue([invite('i1', 'Gil')]);
    vi.spyOn(stepUp, 'revokeGuestInvite').mockRejectedValue(new Error('offline'));
    const screen = await open(server, '/familia', [], OWNER);
    await tap(screen, 'Remover convite de Gil');
    await tap(screen, 'Remover');
    expect(titles(screen.el)).toEqual(['Gil']);
    expect(group(screen.el)!.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('a person who enters the family leaves the other accounts', async () => {
    guests().mockResolvedValue([account(VISIT, 'Caio'), account(NEIGHBOR, 'Davi')]);
    server.own = household([
      member(DAUGHTER, 'Bia', { kind: 'guest', length: 'day', until: '2030-01-01T12:00:00Z' }),
    ]);
    const screen = await open(server, '/familia', [], OWNER);
    expect(titles(screen.el)).toEqual(['Caio', 'Davi']);
    server.own = household([member(DAUGHTER, 'Bia'), member(VISIT, 'Caio')]);
    await tap(screen, '+ 1 dia');
    expect(titles(screen.el)).toEqual(['Davi']);
  });
});
