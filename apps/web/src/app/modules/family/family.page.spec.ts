import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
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
  settle,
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

  it('a person shows only the name, and the row says no more than that', async () => {
    server.own = household([
      member(DAUGHTER, 'Bia'),
      member(VISIT, 'Caio', {
        kind: 'guest',
        shares: [{ module: 'module:tv', itemId: ROOM_TV, scopes: ALL_TVS.scopes }],
      }),
    ]);
    const { el } = await open(server);
    const rows = [...section(el, 'Pessoas')!.querySelectorAll('li a')];
    expect(rows.map((row) => words(row.querySelector('.ui-row-title')))).toEqual(['Bia', 'Caio']);
    // The round initial is a drawing: who hears the row hears the name once.
    const initials = rows.map((row) => row.querySelector('.face')!);
    expect(initials.map(words)).toEqual(['B', 'C']);
    expect(initials.every((face) => face.getAttribute('aria-hidden') === 'true')).toBe(true);
    expect(rows.every((row) => !row.hasAttribute('aria-label'))).toBe(true);
    expect(section(el, 'Pessoas')!.querySelector('.ui-row-sub, .ui-chip, .end')).toBeNull();
  });

  it('and the chip when paused', async () => {
    server.own = household([member(DAUGHTER, 'Bia', { paused: true })]);
    const { el } = await open(server);
    expect(words(section(el, 'Pessoas')!.querySelector('li .ui-chip'))).toBe('Pausado');
  });

  it('and the end with its button', async () => {
    const until = new Date(Date.now() + 200 * 24 * 3_600_000);
    until.setHours(18, 0, 0, 0);
    server.own = household([
      member(VISIT, 'Caio', { kind: 'guest', length: 'day', until: until.toISOString() }),
    ]);
    const { el } = await open(server);
    const end = section(el, 'Pessoas')!.querySelector('li .end')!;
    expect(words(end)).toMatch(/^Até .*, 18h \+ 1 dia$/);
    expect(end.querySelector('button')!.getAttribute('aria-describedby')).toBe(
      end.querySelector('span')!.id,
    );
  });

  it('says what the family uses in the name of one row, with an icon for each module', async () => {
    server.own = household([member(DAUGHTER, 'Bia')]);
    const { el } = await open(server);
    const row = button(el, 'A Família Usa: TVs, Ar e Compras');
    expect(words(row)).toBe('A Família Usa');
    expect(row.querySelectorAll('app-module-icon')).toHaveLength(3);
  });

  it('inviting is the first control of the page, and the only main action', async () => {
    server.own = household([member(DAUGHTER, 'Bia')]);
    const { el } = await open(server);
    expect(words(el.querySelector('a, button, input, select'))).toBe('Convidar');
    expect(el.querySelectorAll('app-family-page > :not(app-family-confirm) .primary')).toHaveLength(
      1,
    );
  });

  it('with nobody in the family it says what it is for', async () => {
    const text = 'Quem você convida usa o que é seu, pelo tempo que você escolher.';
    const { el } = await open(server);
    expect(words(el)).toContain(text);
    expect(el.querySelectorAll('section')).toHaveLength(0);
  });

  it('with somebody in the family it does not say what it is for', async () => {
    server.own = household([member(DAUGHTER, 'Bia')]);
    const { el } = await open(server);
    expect(words(el)).not.toContain('Quem você convida');
  });

  it('brings the groups in only at the first opening', async () => {
    server.own = household([member(DAUGHTER, 'Bia')]);
    const screen = await open(server);
    expect(screen.el.querySelectorAll('.ui-rise').length).toBeGreaterThan(1);
    await tap(screen, 'Convidar');
    await TestBed.inject(Router).navigateByUrl('/familia');
    await settle(screen.fixture);
    expect(words(section(screen.el, 'Pessoas'))).toContain('Bia');
    expect(screen.el.querySelectorAll('.ui-rise')).toHaveLength(0);
  });

  it('the focus goes to the next row when one leaves', async () => {
    const other = (id: string, name: string) => ({
      id,
      name,
      role: 'member',
      shares: null,
      members: [member(ME, 'Ana', { kind: 'guest', shares: null })],
    });
    server.others = [other('h1', 'Família de Edu'), other('h2', 'Família de Gil')];
    const screen = await open(server);
    await tap(screen, 'Sair');
    server.others = server.others.slice(1);
    await tap(screen, 'Sair');
    await settle(screen.fixture);
    expect(server.writes()).toEqual(['POST family/h1/leave']);
    expect(document.activeElement?.closest('li')?.dataset['row']).toBe('h2');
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
    expect(words(mine)).toContain('Família de Edu');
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
