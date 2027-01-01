import {
  BED_TV,
  DAUGHTER,
  DESK_PC,
  FakeServer,
  ME,
  ROOM_TV,
  VISIT,
  button,
  household,
  member,
  open,
  settle,
  tap,
  words,
} from './family-test-kit';

const SHARED_TV = '00000000-0000-4000-8000-000000000013';
const SHARED_PC = '00000000-0000-4000-8000-000000000022';
const TV_PEOPLE = `tv/tvs/${ROOM_TV}/members`;
const PC_PEOPLE = `pc/pcs/${DESK_PC}/members`;

const tvPeople = (...people: [id: string, name: string][]) => ({
  userIds: people.map(([id]) => id),
  members: people.map(([userId, displayName]) => ({ userId, displayName })),
});
const pcPerson = (userId: string, displayName: string) => ({
  userId,
  displayName,
  scopes: ['control'],
  since: '2026-11-01T12:00:00Z',
  lastUsedAt: null,
});
const inList = (userId: string, name: string, more: object = {}) => ({
  userId,
  name,
  isOwner: false,
  isMember: true,
  ...more,
});

const inGroup = (userId: string, more: object = {}) => ({
  userId,
  isOwner: false,
  createdAt: '2026-11-01T12:00:00Z',
  deleted: false,
  ...more,
});
const LEAVE = 'POST shopping/group/leave';

describe('FamilyBefore', () => {
  let server: FakeServer;
  /** The open list is of Caio, by an old link or by the family, with the answers of `FamilyListTests`. */
  const enterList = (byOldLink = true) => {
    const people = [inList(VISIT, 'Caio', { isOwner: true }), inList(ME, 'Ana')];
    server.answers.set('GET shopping/group/people', people);
    // Entered by an old link, that list is the own one too; the family leaves the own one as it was.
    if (byOldLink) server.answers.set('GET shopping/group/people?own=true', people);
    server.answers.set('GET shopping/group/members', [
      inGroup(VISIT, { isOwner: true }),
      ...(byOldLink ? [inGroup(ME)] : []),
    ]);
  };
  /** What the API answers after leaving: an empty list of the account. */
  const ownList = () => {
    const people = [inList(ME, 'Ana', { isOwner: true })];
    server.answers.set('GET shopping/group/people', people);
    server.answers.set('GET shopping/group/people?own=true', people);
    server.answers.set('GET shopping/group/members', [inGroup(ME, { isOwner: true })]);
  };
  const group = (el: HTMLElement) =>
    [...el.querySelectorAll('section')].find((s) => words(s.querySelector('h2')) === 'De antes');
  const rows = (el: HTMLElement) => [...(group(el)?.querySelectorAll('li') ?? [])].map(words);
  const asked = (path: string) => server.requests.some((request) => request.path === path);

  beforeEach(() => {
    localStorage.clear();
    server = new FakeServer();
    server.answers.set('GET tv/tvs', {
      items: [
        { id: ROOM_TV, name: 'TV da Sala', isOwner: true },
        { id: SHARED_TV, name: 'TV de Edu', isOwner: false },
      ],
    });
    server.answers.set(`GET ${TV_PEOPLE}`, tvPeople([ME, 'Ana'], [DAUGHTER, 'Bia']));
    server.answers.set('GET pc/status', {
      pcs: [
        { agentId: DESK_PC, name: 'Mesa', shared: false },
        { agentId: SHARED_PC, name: 'PC de Edu', shared: true },
      ],
    });
    server.answers.set(`GET ${PC_PEOPLE}`, {
      items: [pcPerson(DAUGHTER, 'Bia'), pcPerson(VISIT, 'Caio')],
    });
    server.answers.set('GET shopping/group/people?own=true', [
      inList(ME, 'Ana', { isOwner: true }),
      inList(DAUGHTER, 'Bia'),
      inList(BED_TV, 'Duda', { isMember: false }),
    ]);
  });

  const start = async () => {
    const screen = await open(server);
    await settle(screen.fixture);
    return screen;
  };

  it('shows one row for each person, with everything they use, and never the account itself', async () => {
    const { el } = await start();
    expect(rows(el)).toEqual(['Bia TV da Sala Mesa Lista de compras Remover', 'Caio Mesa Remover']);
  });

  it('asks only about the things of this account', async () => {
    await start();
    expect(asked(TV_PEOPLE)).toBe(true);
    expect(asked(`tv/tvs/${SHARED_TV}/members`)).toBe(false);
    expect(asked(`pc/pcs/${SHARED_PC}/members`)).toBe(false);
  });

  it('leaves out the list of somebody else', async () => {
    server.answers.set('GET shopping/group/people?own=true', [
      inList(VISIT, 'Caio', { isOwner: true }),
      inList(ME, 'Ana'),
      inList(DAUGHTER, 'Bia'),
    ]);
    const { el } = await start();
    expect(rows(el)).toEqual(['Bia TV da Sala Mesa Remover', 'Caio Mesa Remover']);
  });

  it('leaves out the list received by the family', async () => {
    // The people are the ones of an old group of two; only the members tell them apart.
    enterList(false);
    const { el } = await start();
    expect(asked('shopping/group/members')).toBe(true);
    // No way out of the received list, and the people of the own one stay listed.
    expect(rows(el)).toEqual(['Bia TV da Sala Mesa Lista de compras Remover', 'Caio Mesa Remover']);
  });

  it('leaves out the list that the account was taken out of', async () => {
    enterList();
    server.answers.set('GET shopping/group/members', [
      inGroup(VISIT, { isOwner: true }),
      inGroup(ME, { deleted: true }),
    ]);
    const { el } = await start();
    expect(asked('shopping/group/members')).toBe(true);
    expect(rows(el)).toEqual(['Bia TV da Sala Mesa Remover', 'Caio Mesa Remover']);
  });

  it('offers no way out of the list to who created it', async () => {
    server.answers.set('GET shopping/group/members', [
      inGroup(ME, { isOwner: true }),
      inGroup(DAUGHTER),
    ]);
    const { el } = await start();
    expect(asked('shopping/group/members')).toBe(true);
    expect(rows(el)).toEqual(['Bia TV da Sala Mesa Lista de compras Remover', 'Caio Mesa Remover']);
  });

  it('shows the list entered by an old link, and leaves it with two touches', async () => {
    enterList();
    const screen = await start();
    // Who created it also uses something of this account: the two rows do not mix.
    expect(rows(screen.el)).toEqual([
      'Bia TV da Sala Mesa Remover',
      'Caio Mesa Remover',
      'Caio Lista de compras Sair',
    ]);

    await tap(screen, 'Sair');
    expect(words(group(screen.el))).toContain('Sair desta lista? O acesso para agora.');
    expect(server.writes()).toEqual([]);

    ownList();
    const read = server.requests.length;
    await tap(screen, 'Sair');
    await settle(screen.fixture);
    expect(server.writes()).toEqual([LEAVE]);
    expect(server.body(LEAVE)).toEqual({
      operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      deleted: false,
    });
    expect(rows(screen.el)).toEqual(['Bia TV da Sala Mesa Remover', 'Caio Mesa Remover']);
    expect(server.requests.slice(read).map(({ path }) => path)).toContain(
      'shopping/group/people?own=true',
    );
  });

  it('leaves the list once when touched twice', async () => {
    enterList();
    const screen = await start();
    await tap(screen, 'Sair');
    ownList();
    const leave = button(screen.el, 'Sair');
    leave.click();
    leave.click();
    await settle(screen.fixture);
    expect(server.writes()).toEqual([LEAVE]);
  });

  it.each([
    [500, 'Não deu certo. Tente de novo.'],
    [0, 'Sem sinal. Tente de novo quando voltar.'],
  ])(
    'keeps the list after %s, says so, and tries the same operation again',
    async (status, text) => {
      enterList();
      server.answers.set(LEAVE, status);
      const screen = await start();
      await tap(screen, 'Sair');
      await tap(screen, 'Sair');
      await settle(screen.fixture);
      expect(rows(screen.el)[2]).toMatch(/^Caio Lista de compras/);
      expect(words(group(screen.el)!.querySelector('[role="alert"]'))).toBe(text);

      const first = server.body(LEAVE);
      server.answers.delete(LEAVE);
      ownList();
      await tap(screen, 'Sair');
      await settle(screen.fixture);
      // The answer may have been lost after the server left the list: the same operation is not refused there.
      expect(server.writes()).toEqual([LEAVE, LEAVE]);
      expect(server.body(LEAVE)).toEqual(first);
      expect(rows(screen.el)).toEqual(['Bia TV da Sala Mesa Remover', 'Caio Mesa Remover']);
    },
  );

  it('has a name for who the old routes do not name', async () => {
    server.answers.set(`GET ${TV_PEOPLE}`, { userIds: [VISIT], members: [] });
    server.answers.set(`GET ${PC_PEOPLE}`, { items: [] });
    server.answers.set('GET shopping/group/people?own=true', []);
    const { el } = await start();
    expect(rows(el)).toEqual(['Pessoa sem nome TV da Sala Remover']);
  });

  it('does not appear without anybody', async () => {
    server.answers.set(`GET ${TV_PEOPLE}`, tvPeople([ME, 'Ana']));
    server.answers.set(`GET ${PC_PEOPLE}`, { items: [] });
    server.answers.set('GET shopping/group/people?own=true', [
      inList(ME, 'Ana', { isOwner: true }),
    ]);
    const { el } = await start();
    expect(asked(PC_PEOPLE)).toBe(true);
    expect(group(el)).toBeUndefined();
  });

  it.each([403, 404, 500, 0])('reads %s of every old route as nobody', async (status) => {
    server.own = household([member(VISIT, 'Caio')]);
    for (const route of ['tv/tvs', 'pc/status', 'shopping/group/people?own=true']) {
      server.answers.set(`GET ${route}`, status);
    }
    const { el } = await start();
    expect(asked('tv/tvs')).toBe(true);
    expect(group(el)).toBeUndefined();
    expect(words(el)).toContain('Caio');
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([
    ['tv/tvs', 'Bia Mesa Lista de compras Remover'],
    [TV_PEOPLE, 'Bia Mesa Lista de compras Remover'],
    ['pc/status', 'Bia TV da Sala Lista de compras Remover'],
    [PC_PEOPLE, 'Bia TV da Sala Lista de compras Remover'],
    ['shopping/group/people?own=true', 'Bia TV da Sala Mesa Remover'],
  ])('shows what the others answer when %s fails', async (route, row) => {
    server.answers.set(`GET ${route}`, 500);
    const { el } = await start();
    expect(rows(el)[0]).toBe(row);
  });

  it('asks before it removes, and then calls the route of each thing', async () => {
    const screen = await start();
    await tap(screen, 'Remover');
    expect(words(group(screen.el))).toContain('Remover esta pessoa? O acesso para agora.');
    expect(server.writes()).toEqual([]);

    // Somebody else entered meanwhile: the list that goes is the one of now.
    server.answers.set(
      `GET ${TV_PEOPLE}`,
      tvPeople([ME, 'Ana'], [DAUGHTER, 'Bia'], [VISIT, 'Caio']),
    );
    await tap(screen, 'Remover');
    await settle(screen.fixture);
    expect(server.writes().sort()).toEqual([
      `DELETE ${PC_PEOPLE}/${DAUGHTER}`,
      `PUT shopping/group/members/${DAUGHTER}`,
      `PUT ${TV_PEOPLE}`,
    ]);
    expect(server.body(`PUT ${TV_PEOPLE}`)).toEqual({ userIds: [ME, VISIT] });
    expect(server.body(`PUT shopping/group/members/${DAUGHTER}`)).toEqual({
      operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      deleted: true,
    });
    expect(rows(screen.el)).toEqual(['Caio Mesa Remover']);
    expect(document.activeElement?.closest('li')?.dataset['row']).toBe(VISIT);
  });

  it('changes nothing when the question is given up', async () => {
    const screen = await start();
    await tap(screen, 'Remover');
    await tap(screen, 'Voltar');
    expect(rows(screen.el)).toHaveLength(2);
    expect(server.writes()).toEqual([]);
  });

  it('takes as removed who is not there any more, and writes no list for it', async () => {
    const screen = await start();
    server.answers.set(`GET ${TV_PEOPLE}`, tvPeople([ME, 'Ana']));
    server.answers.set(`DELETE ${PC_PEOPLE}/${DAUGHTER}`, 404);
    server.answers.set(`PUT shopping/group/members/${DAUGHTER}`, 404);
    await tap(screen, 'Remover');
    await tap(screen, 'Remover');
    await settle(screen.fixture);
    expect(server.writes()).not.toContain(`PUT ${TV_PEOPLE}`);
    expect(rows(screen.el)).toEqual(['Caio Mesa Remover']);
    expect(group(screen.el)!.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps the person with what could not be removed, and says so', async () => {
    const screen = await start();
    server.answers.set(`DELETE ${PC_PEOPLE}/${DAUGHTER}`, 500);
    await tap(screen, 'Remover');
    await tap(screen, 'Remover');
    await settle(screen.fixture);
    expect(rows(screen.el)[0]).toMatch(/^Bia Mesa/);
    expect(words(group(screen.el)!.querySelector('[role="alert"]'))).toBe(
      'Não deu certo. Tente de novo.',
    );

    server.answers.delete(`DELETE ${PC_PEOPLE}/${DAUGHTER}`);
    await tap(screen, 'Remover');
    await settle(screen.fixture);
    expect(rows(screen.el)).toEqual(['Caio Mesa Remover']);
    expect(server.writes().filter((route) => route.startsWith('PUT'))).toHaveLength(2);
  });

  const LINKS = `pc/pcs/${DESK_PC}/share-links`;
  const TV_LINKS = `tv/tvs/${ROOM_TV}/share-links`;
  const INVITES = 'shopping/group/invites';
  const later = { createdAt: '2026-11-01T12:00:00Z', expiresAt: '2099-01-01T12:00:00Z' };

  it.each([
    ['the invite of the list', INVITES, 'Lista de compras', `POST ${INVITES}/i1/revoke`],
    ['the link of a PC', LINKS, 'Mesa', `DELETE ${LINKS}/i1`],
    ['the link of a TV', TV_LINKS, 'TV da Sala', `DELETE ${TV_LINKS}/i1`],
  ])('cancels %s that still waits', async (_, path, name, write) => {
    const waiting = [{ id: 'i1', scopes: ['control'], ...later }];
    server.answers.set(`GET ${path}`, path === INVITES ? waiting : { items: waiting });
    const screen = await start();
    expect(rows(screen.el).at(-1)).toMatch(new RegExp(`^${name} Link esperando .*Cancelar$`));

    server.answers.set(`GET ${path}`, path === INVITES ? [] : { items: [] });
    await tap(screen, 'Cancelar');
    // The write, then the whole section is read again.
    await settle(screen.fixture);
    expect(server.writes()).toEqual([write]);
    expect(rows(screen.el)).toEqual([
      'Bia TV da Sala Mesa Lista de compras Remover',
      'Caio Mesa Remover',
    ]);
  });

  it.each([
    ['Tirar Tela', ['control', 'power'], 'Tirar Energia'],
    ['Tirar Energia', ['control', 'screen'], 'Tirar Tela'],
  ])('%s of a PC and leaves the rest', async (action, scopes, other) => {
    const share = (...given: string[]) => ({
      items: [{ ...pcPerson(VISIT, 'Caio'), scopes: given }],
    });
    server.answers.set(`GET ${PC_PEOPLE}`, share('control', 'screen', 'power'));
    const screen = await start();

    server.answers.set(`PUT ${PC_PEOPLE}/${VISIT}`, {});
    const read = server.requests.length;
    button(screen.el, action).click();
    server.answers.set(`GET ${PC_PEOPLE}`, share(...scopes));
    await settle(screen.fixture);
    await settle(screen.fixture);
    expect(server.requests.slice(read)[0].path).toBe(PC_PEOPLE);
    expect(server.writes()).toEqual([`PUT ${PC_PEOPLE}/${VISIT}`]);
    expect(words(group(screen.el))).toContain(other);
    expect(words(group(screen.el))).not.toContain(action);
  });
});
