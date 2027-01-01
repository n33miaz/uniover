import {
  ALL_AIR,
  ALL_TVS,
  BED_TV,
  DAUGHTER,
  DESK_PC,
  FakeServer,
  LIST,
  ROOM_TV,
  THE_LIST,
  UNIT,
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
    expect(words(screen.el)).not.toContain('Salvar');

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

  const PC_ROW = { module: 'module:pc', itemId: null, scopes: ['control'] };
  const TV_STAYS = 'continua ligada à conta';

  it.each([
    ['their own', member(DAUGHTER, 'Bia', { shares: [PC_ROW] }), [ALL_TVS]],
    ['the one of the family', member(DAUGHTER, 'Bia'), [PC_ROW]],
  ])(
    'says that a TV added through a PC stays, on pause and removal, when the PC is %s',
    async (_, person, shares) => {
      server.own = household([person], shares);
      const screen = await open(server, `/familia/pessoa/${DAUGHTER}`);
      expect(words(screen.el)).not.toContain(TV_STAYS);
      await tap(screen, 'Remover');
      expect(words(screen.el)).toContain(TV_STAYS);
      await tap(screen, 'Voltar');
      await tap(screen, 'Pausar');
      expect(words(screen.el)).toContain(TV_STAYS);
    },
  );

  it('says nothing about TVs when the person uses no PC', async () => {
    server.own = household(
      [member(DAUGHTER, 'Bia', { shares: [{ module: 'module:pc', itemId: null, scopes: [] }] })],
      [ALL_TVS, PC_ROW],
    );
    const screen = await open(server, `/familia/pessoa/${DAUGHTER}`);
    await tap(screen, 'Remover');
    expect(words(screen.el)).not.toContain(TV_STAYS);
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
    await tap(screen, 'A Família Usa');
    expect(url()).toBe('/familia/mudar');
    // Nothing changed yet: there is nothing to save.
    expect(words(screen.el)).not.toContain('Salvar');
    await flip(screen, 'Lista de compras');
    await tap(screen, 'Salvar');
    expect(server.body('PUT family/shares')).toEqual({ shares: [ALL_TVS, ALL_AIR] });
  });

  describe('opened by a module, with one thing chosen', () => {
    const at = (module: string, thing: string) =>
      `/familia/convidar?modulo=${module}&coisa=${thing}`;
    const ordinary = {
      'Todas as TVs': true,
      Mesa: false,
      'Ar da Sala': true,
      'Lista de compras': true,
    };

    it('chooses only that thing, in sight, and gives only it', async () => {
      const screen = await open(server, at('module:tv', BED_TV));
      expect(switches(screen.el)).toEqual({
        'Todas as TVs': false,
        'TV da Sala': false,
        'TV do Quarto': true,
        Mesa: false,
        'Ar da Sala': false,
        'Lista de compras': false,
      });
      const one = [{ module: 'module:tv', itemId: BED_TV, scopes: TV_SCOPES }];
      await choose(screen, 'input[value="guest"]', 'guest');
      expect(switches(screen.el)['TV do Quarto']).toBe(true);
      await tap(screen, 'Criar Link');
      expect(server.writes()).toEqual(['POST family', 'POST family/invites']);
      expect(server.body('POST family/invites')).toEqual({
        kind: 'guest',
        length: 'day',
        shares: one,
      });
    });

    it('gives a person of the family only that thing, whatever the family uses', async () => {
      server.own = household([member(DAUGHTER, 'Filha')]);
      const screen = await open(server, at('module:tv', ROOM_TV));
      expect(words(screen.el)).toContain('Só para esta pessoa');
      await tap(screen, 'Criar Link');
      const { shares } = server.body('POST family/invites') as { shares: unknown[] };
      expect(shares).toEqual([
        { module: 'module:tv', itemId: ROOM_TV, scopes: TV_SCOPES },
        { module: 'module:climate', itemId: null, scopes: [] },
        { module: 'module:shopping', itemId: null, scopes: [] },
      ]);
    });

    it.each([
      ['module:pc', DESK_PC, 'Mesa'],
      ['module:climate', UNIT, 'Ar da Sala'],
      ['module:shopping', LIST, 'Lista de compras'],
    ])('chooses the only thing of %s', async (module, id, name) => {
      const screen = await open(server, at(module, id));
      const chosen = Object.entries(switches(screen.el)).filter(([, on]) => on);
      expect(chosen).toEqual([[name, true]]);
      // It is that thing, not the ones to come. The list is one, and has nothing to come.
      const row = [...screen.el.querySelectorAll('label.ui-row')].find((item) =>
        words(item).startsWith(name),
      );
      expect(words(row)).toBe(name);
    });

    it('gives of a PC only the control until more is chosen', async () => {
      const screen = await open(server, at('module:pc', DESK_PC));
      expect(switches(screen.el)).toMatchObject({ 'Ver a tela': false, Desligar: false });
    });

    it.each([
      ['an unknown thing', 'module:tv', VISIT],
      ['a thing of another module', 'module:tv', DESK_PC],
      ['an unknown module', 'module:nada', ROOM_TV],
      ['a module that is never offered', 'module:videos', 'v'],
      ['no thing', 'module:tv', ''],
    ])('opens with the ordinary choices for %s', async (_name, module, id) => {
      server.things = [
        ...server.things,
        { module: 'module:videos', scopes: ['use'], things: [{ id: 'v', name: 'Vídeos' }] },
      ];
      const screen = await open(server, at(module, id));
      expect(switches(screen.el)).toEqual(ordinary);
      expect(screen.el.querySelector('[role="alert"]')).toBeNull();
    });

    it('opens with the ordinary choices for a thing the account may not give', async () => {
      server.things = server.things.filter(({ module }) => module !== 'module:pc');
      const screen = await open(server, at('module:pc', DESK_PC));
      expect(switches(screen.el)['Todas as TVs']).toBe(true);
      expect(screen.el.querySelector('[role="alert"]')).toBeNull();
    });
  });
});

describe('the button that saves', () => {
  let server: FakeServer;
  beforeEach(() => {
    localStorage.clear();
    server = new FakeServer();
    server.own = household([member(DAUGHTER, 'Bia')]);
  });

  it('comes with a change and leaves when the change is undone', async () => {
    const screen = await open(server, `/familia/pessoa/${DAUGHTER}`);
    await flip(screen, 'Ar da Sala');
    expect(button(screen.el, 'Salvar').disabled).toBe(false);
    await flip(screen, 'Ar da Sala');
    expect(words(screen.el)).not.toContain('Salvar');
  });

  it('comes before what pauses and removes', async () => {
    const screen = await open(server, `/familia/pessoa/${DAUGHTER}`);
    await flip(screen, 'Ar da Sala');
    const order = [
      ...screen.el.querySelectorAll('app-family-person-page > :not(app-family-confirm) .ui-btn'),
    ];
    expect(order.map(words)).toEqual(['Voltar ao da Família', 'Salvar', 'Pausar', 'Remover']);
  });

  it('is in sight for a family that has nothing saved yet, with what is already chosen', async () => {
    server.own = household([], []);
    const screen = await open(server, '/familia/mudar');
    expect(button(screen.el, 'Salvar').disabled).toBe(false);
  });

  it('stays while it saves, and says the error beside it', async () => {
    server.answers.set(`PUT family/members/${DAUGHTER}`, 0);
    const screen = await open(server, `/familia/pessoa/${DAUGHTER}`);
    await flip(screen, 'Ar da Sala');
    await tap(screen, 'Salvar');
    const alert = button(screen.el, 'Salvar').closest('.save')!.querySelector('[role="alert"]');
    expect(words(alert)).toBe('Sem sinal. Tente de novo quando voltar.');
    expect(screen.el.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });

  it('says the error of a pause with nothing to save', async () => {
    server.answers.set(`POST family/members/${DAUGHTER}/pause`, 0);
    const screen = await open(server, `/familia/pessoa/${DAUGHTER}`);
    await tap(screen, 'Pausar');
    expect(words(screen.el.querySelector('[role="alert"]'))).toContain('Sem sinal');
  });
});
