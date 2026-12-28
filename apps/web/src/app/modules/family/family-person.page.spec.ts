import {
  ALL_AIR,
  ALL_TVS,
  BED_TV,
  DAUGHTER,
  FakeServer,
  ROOM_TV,
  THE_LIST,
  VISIT,
  button,
  choose,
  flip,
  household,
  member,
  open,
  settle,
  stepUp,
  switches,
  tap,
  type,
  url,
  words,
} from './family-test-kit';

const TOKEN = 's'.repeat(43);
const TV_SCOPES = ALL_TVS.scopes;

describe('invite and person', () => {
  let server: FakeServer;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    server = new FakeServer();
  });
  afterEach(() => vi.restoreAllMocks());

  it('takes two touches from Família to a link', async () => {
    const screen = await open(server);
    await tap(screen, 'Convidar');
    expect(url()).toBe('/familia/convidar');
    await tap(screen, 'Criar Link');

    expect(server.writes()).toEqual(['POST family', 'PUT family/shares', 'POST family/invites']);
    expect(server.body('POST family')).toEqual({ name: 'Família de Ana' });
    expect(server.body('POST family/invites')).toEqual({
      kind: 'family',
      length: 'forever',
      shares: [],
    });
    expect(screen.el.querySelector('app-qr-code')).not.toBeNull();
    expect(words(screen.el)).toContain('Serve para uma pessoa e vale 48 horas.');
  });

  it('comes with everything of the holder chosen the first time, except the PCs', async () => {
    const screen = await open(server, '/familia/convidar');
    expect(switches(screen.el)).toEqual({
      'Todas as TVs': true,
      Mesa: false,
      'Ar da Sala': true,
      'Lista de compras': true,
    });
    await tap(screen, 'Criar Link');
    const { shares } = server.body('PUT family/shares') as { shares: unknown[] };
    expect(shares).toHaveLength(3);
    expect(shares).toEqual(expect.arrayContaining([ALL_TVS, ALL_AIR, THE_LIST]));
  });

  it('never offers nor names a module it does not know, as the videos', async () => {
    server.things = [
      ...server.things,
      { module: 'module:videos', scopes: ['use'], things: [{ id: 'v', name: 'Vídeos' }] },
    ];
    const screen = await open(server, '/familia/convidar');
    expect(words(screen.el)).not.toMatch(/v[ií]deo/i);
    await tap(screen, 'Criar Link');
    expect(JSON.stringify(server.body('PUT family/shares'))).not.toContain('videos');
  });

  it('starts with what the family already uses, and does not write it again', async () => {
    server.own = household([member(DAUGHTER, 'Bia')], [ALL_TVS]);
    const screen = await open(server, '/familia/convidar');
    expect(switches(screen.el)).toMatchObject({ 'Todas as TVs': true, 'Ar da Sala': false });
    await tap(screen, 'Criar Link');
    expect(server.writes()).toEqual(['POST family/invites']);
  });

  it('gives a guest one day and only what was chosen', async () => {
    server.own = household([]);
    const screen = await open(server, '/familia/convidar');
    await choose(screen, 'input[value="guest"]', 'guest');
    expect(Object.values(switches(screen.el))).toEqual([false, false, false, false]);
    expect(button(screen.el, 'Criar Link').disabled).toBe(true);
    await tap(screen, 'Escolher TVs');
    await flip(screen, 'TV da Sala');
    await tap(screen, 'Criar Link');
    expect(server.body('POST family/invites')).toEqual({
      kind: 'guest',
      length: 'day',
      shares: [{ module: 'module:tv', itemId: ROOM_TV, scopes: TV_SCOPES }],
    });
  });

  it('asks what a PC allows, and starts with only the control', async () => {
    server.own = household([]);
    const screen = await open(server, '/familia/convidar');
    await choose(screen, 'input[value="guest"]', 'guest');
    expect(switches(screen.el)).not.toHaveProperty('Ver a tela');
    await flip(screen, 'Mesa');
    expect(switches(screen.el)).toMatchObject({ 'Ver a tela': false, Desligar: false });
    await flip(screen, 'Ver a tela');
    await tap(screen, 'Criar Link');
    const { shares } = server.body('POST family/invites') as { shares: { scopes: string[] }[] };
    expect(shares.map((share) => share.scopes)).toEqual([['control', 'screen']]);
  });

  it.each([
    ['hours', 'hours:3'],
    ['day', 'day'],
    ['weekend', 'weekend'],
    ['week', 'week'],
    ['month', 'month'],
    ['forever', 'forever'],
  ])('sends the choice %s as %s, never an instant', async (choice, code) => {
    server.own = household([]);
    const screen = await open(server, '/familia/convidar');
    await choose(screen, '#family-length', choice);
    await tap(screen, 'Criar Link');
    expect(server.body('POST family/invites')).toEqual({
      kind: 'family',
      length: code,
      shares: [],
    });
  });

  it('sends the number of hours and the day that were picked', async () => {
    server.own = household([]);
    const screen = await open(server, '/familia/convidar');
    await choose(screen, '#family-length', 'hours');
    await choose(screen, '#family-hours', '12');
    await tap(screen, 'Criar Link');
    expect(server.body('POST family/invites')).toMatchObject({ length: 'hours:12' });
  });

  it('sends a chosen day as a date', async () => {
    server.own = household([]);
    const screen = await open(server, '/familia/convidar');
    await choose(screen, '#family-length', 'date');
    await choose(screen, '#family-date', '2027-01-31');
    await tap(screen, 'Criar Link');
    expect(server.body('POST family/invites')).toMatchObject({ length: 'date:2027-01-31' });
  });

  it('keeps the secret of the link out of the address and of the storage', async () => {
    const screen = await open(server, '/familia/convidar');
    await tap(screen, 'Criar Link');
    expect(url()).not.toContain(TOKEN);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(TOKEN);
  });

  it('asks for the password only when the server does, once for the two confirmations', async () => {
    server.confirmed = false;
    const ask = vi.spyOn(stepUp, 'stepUpWithPassword').mockImplementation((_token, action) => {
      if (action === 'identity.household-invite') server.confirmed = true;
      else server.answers.set('PUT family/shares', household([]));
      return Promise.resolve({});
    });
    const screen = await open(server, '/familia/convidar');
    expect(screen.el.querySelector('#family-password')).toBeNull();
    await tap(screen, 'Criar Link');
    await type(screen, '#family-password', 'uma-senha-longa');
    await tap(screen, 'Confirmar');
    // Two confirmations and the steps between them.
    await settle(screen.fixture);
    expect(ask.mock.calls.map((call) => call[1])).toEqual([
      'identity.household-manage',
      'identity.household-invite',
    ]);
    expect(screen.el.querySelector('app-qr-code')).not.toBeNull();
  });

  it('changes nothing when the confirmation is given up', async () => {
    server.own = household([]);
    server.confirmed = false;
    const screen = await open(server, '/familia/convidar');
    await tap(screen, 'Criar Link');
    await tap(screen, 'Voltar');
    expect(screen.el.querySelector('app-qr-code')).toBeNull();
    expect(words(screen.el.querySelector('[role="alert"]'))).toContain('Nada mudou');
    expect(button(screen.el, 'Criar Link').disabled).toBe(false);
  });

  it('gives something else to one person of the family, and goes back to the one of the family', async () => {
    server.own = household([member(DAUGHTER, 'Bia')]);
    const screen = await open(server, `/familia/pessoa/${DAUGHTER}`);
    expect(words(screen.el.querySelector('h2'))).toBe('Bia');
    expect(words(screen.el)).not.toContain('Só para esta pessoa');
    expect(button(screen.el, 'Salvar').disabled).toBe(true);

    await flip(screen, 'Ar da Sala');
    expect(words(screen.el)).toContain('Só para esta pessoa');
    await tap(screen, 'Voltar ao da Família');
    expect(switches(screen.el)).toMatchObject({ 'Ar da Sala': true });
    expect(words(screen.el)).not.toContain('Só para esta pessoa');

    await flip(screen, 'Ar da Sala');
    await tap(screen, 'Salvar');
    expect(server.body(`PUT family/members/${DAUGHTER}`)).toEqual({
      shares: [{ module: 'module:climate', itemId: null, scopes: [] }],
    });
    expect(url()).toBe('/familia');
  });

  it('keeps the other TVs when one is taken from everything', async () => {
    server.own = household([member(DAUGHTER, 'Bia')]);
    const screen = await open(server, `/familia/pessoa/${DAUGHTER}`);
    await tap(screen, 'Escolher TVs');
    await flip(screen, 'TV da Sala');
    await tap(screen, 'Salvar');
    expect(server.body(`PUT family/members/${DAUGHTER}`)).toEqual({
      shares: [{ module: 'module:tv', itemId: BED_TV, scopes: TV_SCOPES }],
    });
  });

  it('sends only what changed for a person, so the end does not start again', async () => {
    server.own = household([
      member(VISIT, 'Caio', {
        kind: 'guest',
        length: 'day',
        until: '2030-01-01T12:00:00Z',
        shares: [{ module: 'module:tv', itemId: ROOM_TV, scopes: TV_SCOPES }],
      }),
    ]);
    const screen = await open(server, `/familia/pessoa/${VISIT}`);
    await choose(screen, '#family-length', 'week');
    await tap(screen, 'Salvar');
    expect(server.body(`PUT family/members/${VISIT}`)).toEqual({ length: 'week' });
  });

  it('pauses at once and removes only after the question', async () => {
    server.own = household([member(DAUGHTER, 'Bia')]);
    const screen = await open(server, `/familia/pessoa/${DAUGHTER}`);
    await tap(screen, 'Pausar');
    expect(server.writes()).toEqual([`POST family/members/${DAUGHTER}/pause`]);
    await tap(screen, 'Remover');
    expect(words(screen.el)).toContain('Remover esta pessoa? O acesso para agora.');
    expect(server.writes()).toHaveLength(1);
    await tap(screen, 'Remover');
    expect(server.writes()[1]).toBe(`POST family/members/${DAUGHTER}/remove`);
    expect(url()).toBe('/familia');
  });

  it('says that a person is not there any more', async () => {
    server.own = household([]);
    const screen = await open(server, `/familia/pessoa/${DAUGHTER}`);
    expect(words(screen.el)).toContain('Esta pessoa não está mais na família.');
  });

  it('offers nothing while the account has nothing to give', async () => {
    server.things = [];
    const screen = await open(server, '/familia/convidar');
    expect(words(screen.el)).toContain('Você ainda não tem nada para compartilhar.');
    expect(button(screen.el, 'Criar Link').disabled).toBe(true);
  });

  it('changes what the family uses', async () => {
    server.own = household([member(DAUGHTER, 'Bia')]);
    const screen = await open(server);
    await tap(screen, 'Mudar');
    expect(url()).toBe('/familia/mudar');
    await flip(screen, 'Lista de compras');
    await tap(screen, 'Salvar');
    expect(server.body('PUT family/shares')).toEqual({ shares: [ALL_TVS, ALL_AIR] });
  });
});
