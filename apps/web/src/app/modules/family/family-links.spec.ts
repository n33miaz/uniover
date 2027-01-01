import type { Invite } from './family-api';
import {
  FakeServer,
  VISIT,
  button,
  household,
  member,
  open,
  settle,
  tap,
  url,
  words,
} from './family-test-kit';

const HOUR = 3_600_000;
const link = (id: string, more: Partial<Invite> = {}): Invite => ({
  id,
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 200 * 24 * HOUR).toISOString(),
  kind: 'guest',
  length: 'day',
  ...more,
});

describe('FamilyLinks', () => {
  let server: FakeServer;
  const group = (el: HTMLElement) =>
    [...el.querySelectorAll('section')].find(
      (s) => words(s.querySelector('h2')) === 'Links esperando',
    );
  const rows = (el: HTMLElement) => [...(group(el)?.querySelectorAll('li') ?? [])].map(words);
  const start = async (address = '/familia') => {
    const screen = await open(server, address);
    await settle(screen.fixture);
    return screen;
  };

  beforeEach(() => {
    localStorage.clear();
    server = new FakeServer();
    server.own = household([]);
  });

  it.each([
    ['guest', 'hours:3', 'Convidado 3 horas'],
    ['guest', 'hours:1', 'Convidado 1 hora'],
    ['guest', 'day', 'Convidado 1 dia'],
    ['guest', 'weekend', 'Convidado Fim de semana'],
    ['guest', 'week', 'Convidado 1 semana'],
    ['guest', 'month', 'Convidado 1 mês'],
    ['guest', 'date:2027-01-31', 'Convidado Até 31/01/2027'],
    ['family', null, 'Família Para sempre'],
  ])('shows a link of %s for %s, and until when it can be used', async (kind, length, text) => {
    const end = new Date(Date.now() + 200 * 24 * HOUR);
    end.setHours(18, 0, 0, 0);
    server.answers.set('GET family/invites', [
      link('i1', { kind, length, expiresAt: end.toISOString() }),
    ]);
    const { el } = await start();
    const day = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(end);
    expect(rows(el)).toEqual([`${text} Vale até ${day}, 18h Cancelar`]);
  });

  it('does not appear without a link, nor when the links cannot be read', async () => {
    server.answers.set('GET family/invites', []);
    const { el } = await start();
    expect(group(el)).toBeUndefined();
  });

  it('leaves the rest of the screen when the links cannot be read', async () => {
    server.own = household([member(VISIT, 'Caio')]);
    server.answers.set('GET family/invites', 500);
    const { el } = await start();
    expect(group(el)).toBeUndefined();
    expect(words(el)).toContain('Caio');
  });

  it('asks for no link while the account holds no family', async () => {
    server.own = null;
    await start();
    expect(server.requests.map(({ path }) => path)).not.toContain('family/invites');
  });

  it('leaves out a link whose time is over', async () => {
    server.answers.set('GET family/invites', [
      link('i1', { expiresAt: new Date(Date.now() - HOUR).toISOString() }),
    ]);
    const { el } = await start();
    expect(group(el)).toBeUndefined();
  });

  it('cancels one link and keeps the others', async () => {
    server.answers.set('GET family/invites', [link('i1'), link('i2', { kind: 'family' })]);
    const screen = await start();
    await tap(screen, 'Cancelar');
    expect(server.writes()).toEqual(['POST family/invites/i1/revoke']);
    expect(rows(screen.el)).toHaveLength(1);
    expect(rows(screen.el)[0]).toContain('Família');
    // The focus goes to the next row, not to the top of the page.
    expect(document.activeElement?.closest('li')?.dataset['row']).toBe('i2');
  });

  it('gives the focus to the first control of the page when the last link leaves', async () => {
    server.answers.set('GET family/invites', [link('i1')]);
    const screen = await start();
    await tap(screen, 'Cancelar');
    expect(words(document.activeElement)).toBe('Convidar');
  });

  it.each([404, 410])('takes away without an error a link that answers %s', async (status) => {
    server.answers.set('GET family/invites', [link('i1')]);
    server.answers.set('POST family/invites/i1/revoke', status);
    const screen = await start();
    server.own = household([member(VISIT, 'Caio')]);
    await tap(screen, 'Cancelar');
    await settle(screen.fixture);
    expect(group(screen.el)).toBeUndefined();
    expect(screen.el.querySelector('[role="alert"]')).toBeNull();
    // Who used it is already among the people.
    expect(words(screen.el)).toContain('Caio');
  });

  it('keeps the link and says so when it could not be cancelled', async () => {
    server.answers.set('GET family/invites', [link('i1')]);
    server.answers.set('POST family/invites/i1/revoke', 0);
    const screen = await start();
    await tap(screen, 'Cancelar');
    expect(rows(screen.el)).toHaveLength(1);
    expect(words(screen.el.querySelector('[role="alert"]'))).toBe(
      'Sem sinal. Tente de novo quando voltar.',
    );
  });

  it('is where "Convidar" leads when too many links wait', async () => {
    server.answers.set('GET family/invites', [link('i1')]);
    server.answers.set('POST family/invites', 409);
    const screen = await start('/familia/convidar');
    await tap(screen, 'Criar Link');
    expect(words(screen.el.querySelector('[role="alert"]'))).toBe(
      'Há links demais esperando. Cancele um.',
    );
    expect(button(screen.el, 'Ver Links')).toBeTruthy();
    await tap(screen, 'Ver Links');
    await settle(screen.fixture);
    expect(url()).toBe('/familia#links');
    expect(words(document.activeElement)).toBe('Links esperando');
  });
});
