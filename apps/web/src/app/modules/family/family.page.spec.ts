import {
  ALL_TVS,
  DAUGHTER,
  FakeServer,
  ME,
  ROOM_TV,
  VISIT,
  button,
  household,
  member,
  open,
  tap,
  words,
} from './family-test-kit';

const OLD = '00000000-0000-4000-8000-000000000009';

describe('FamilyPage', () => {
  let server: FakeServer;
  const section = (el: HTMLElement, title: string) =>
    [...el.querySelectorAll('section')].find((s) => words(s.querySelector('h2')) === title);

  beforeEach(() => {
    localStorage.clear();
    server = new FakeServer();
  });
  afterEach(() => vi.useRealTimers());

  it('shows what the family uses and what each person has', async () => {
    server.own = household([
      member(DAUGHTER, 'Bia'),
      member(VISIT, 'Caio', {
        kind: 'guest',
        shares: [{ module: 'module:tv', itemId: ROOM_TV, scopes: ALL_TVS.scopes }],
      }),
    ]);
    const { el } = await open(server);
    expect(words(section(el, 'A família usa'))).toContain('TVs, Ar e Compras');
    const people = [...section(el, 'Pessoas')!.querySelectorAll('li')].map(words);
    expect(people).toHaveLength(2);
    expect(people[0]).toContain('Bia Tudo da família');
    expect(people[1]).toContain('Caio TV da Sala');
  });

  it('sends one request when "+ 1 dia" is touched twice', async () => {
    server.own = household([
      member(VISIT, 'Caio', { kind: 'guest', length: 'day', until: '2030-01-01T12:00:00Z' }),
    ]);
    server.wait = 5;
    const screen = await open(server);
    const extend = button(screen.el, '+ 1 dia');
    extend.click();
    extend.click();
    await vi.waitFor(() => expect(extend.disabled).toBe(false));
    expect(server.writes()).toEqual([`POST family/members/${VISIT}/extend`]);
  });

  it('says when the time is already as far as one touch takes it', async () => {
    server.own = household([
      member(VISIT, 'Caio', { kind: 'guest', length: 'day', until: '2030-01-01T12:00:00Z' }),
    ]);
    server.answers.set(`POST family/members/${VISIT}/extend`, 409);
    const screen = await open(server);
    await tap(screen, '+ 1 dia');
    expect(words(screen.el.querySelector('[role="alert"]'))).toBe(
      'O prazo já está no máximo. Escolha outro prazo.',
    );
  });

  it('shows a guest only the holder and themselves, and lets them leave after a question', async () => {
    server.others = [
      {
        id: 'h1',
        name: 'Família de Edu',
        role: 'member',
        shares: null,
        members: [
          member(OLD, 'Edu', { isOwner: true, kind: null, paused: null, shares: null }),
          member(ME, 'Ana', { kind: 'guest', until: '2030-01-01T12:00:00Z', shares: null }),
        ],
      },
    ];
    const screen = await open(server);
    const mine = section(screen.el, 'Você também está em')!;
    expect(words(mine)).toContain('Família de Edu Com Edu');
    expect(section(screen.el, 'Pessoas')).toBeUndefined();
    await tap(screen, 'Sair');
    expect(words(mine)).toContain('Sair desta família? O que é seu continua com você.');
    expect(server.writes()).toEqual([]);
    await tap(screen, 'Sair');
    expect(server.writes()).toEqual(['POST family/h1/leave']);
  });

  it('offers to try again when the family cannot be read', async () => {
    server.answers.set('GET family', 0);
    const screen = await open(server);
    expect(words(screen.el)).toContain('Não deu para abrir a família.');
    server.answers.clear();
    await tap(screen, 'Tentar de Novo');
    expect(button(screen.el, 'Convidar')).toBeTruthy();
  });
});
