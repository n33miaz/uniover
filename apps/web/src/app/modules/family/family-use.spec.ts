import {
  DAUGHTER,
  FakeServer,
  button,
  household,
  member,
  open,
  settle,
  tap,
  words,
} from './family-test-kit';
import { familyModule, familyTime } from '../../shared/usage/usage-week-test-kit';

const PERSON = `/familia/pessoa/${DAUGHTER}`;
const USAGE = `GET family/members/${DAUGHTER}/usage`;
const ACTIVITY = `GET family/members/${DAUGHTER}/activity`;

const line = (n: number) => ({
  id: `a${n}`,
  module: 'tv',
  action: n % 2 ? 'tv.key' : 'tv.app.launch',
  outcome: 'success',
  occurredAt: '2026-12-09T15:00:00Z',
  actor: { id: DAUGHTER, displayName: 'Bia' },
  target: null,
  targetAccount: null,
  detail: null,
  ip: null,
  userAgent: null,
});
const lines = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, at) => line(from + at));

describe('the time and the activities of a person', () => {
  let server: FakeServer;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    server = new FakeServer();
    server.own = household([member(DAUGHTER, 'Bia')]);
    server.answers.set(
      USAGE,
      familyTime(
        familyModule('tv', { minutesUsedToday: 75 }),
        familyModule('pc', { measured: false }),
      ),
    );
    server.answers.set(ACTIVITY, (query: string) =>
      query.includes('cursor=c2')
        ? { items: lines(14, 15), nextCursor: null }
        : query.includes('cursor=c1')
          ? { items: lines(4, 13), nextCursor: 'c2' }
          : { items: lines(1, 3), nextCursor: 'c1' },
    );
  });
  afterEach(() => vi.restoreAllMocks());

  const titles = (el: HTMLElement) =>
    [...el.querySelectorAll(':is(header, section) h2')].map(words);
  const time = (el: HTMLElement) => el.querySelector('app-family-time')!;
  const activity = (el: HTMLElement) => el.querySelector('app-family-activity')!;
  const rows = (el: HTMLElement) => activity(el).querySelectorAll<HTMLElement>('li');
  const asked = (route: string) =>
    server.requests.filter((r) => `${r.method} ${r.path}` === route).map(({ query }) => query);

  it('the head sees the time and the last three activities', async () => {
    const { el } = await open(server, PERSON);
    expect(titles(el).slice(0, 5)).toEqual(['Bia', 'Tempo de Uso', 'Atividades', 'Quem', 'O quê']);
    expect(words(time(el).querySelector('.shown'))).toBe('Hoje 1 h 15 min');
    expect(rows(el)).toHaveLength(3);
    expect(words(rows(el)[0])).toContain('Controle da TV usado');
    expect(words(activity(el))).toMatch(/Aqui só aparece o que foi feito nas suas coisas\.$/);
    expect(asked(ACTIVITY)).toEqual(['limit=3']);
  });

  it('a module that is not measured is not shown', async () => {
    const { el } = await open(server, PERSON);
    expect([...time(el).querySelectorAll('.modules li')].map(words)).toEqual(['TV 1 h 15 min']);
  });

  it.each(['/familia/convidar', '/familia/mudar'])(
    'an invite and the change for everybody have neither: %s',
    async (path) => {
      const { el } = await open(server, path);
      expect(titles(el)).toContain('O quê');
      expect(titles(el)).not.toContain('Tempo de Uso');
      expect(titles(el)).not.toContain('Atividades');
      expect(server.requests.some((r) => /usage|activity/.test(r.path))).toBe(false);
    },
  );

  it('see more adds a page below and moves the focus; the last page has no see more', async () => {
    const screen = await open(server, PERSON);
    await tap(screen, 'Ver Mais');
    expect(rows(screen.el)).toHaveLength(13);
    expect(document.activeElement).toBe(rows(screen.el)[3]);
    await tap(screen, 'Ver Mais');
    expect(rows(screen.el)).toHaveLength(15);
    expect(document.activeElement).toBe(rows(screen.el)[13]);
    expect(asked(ACTIVITY)).toEqual(['limit=3', 'limit=10&cursor=c1', 'limit=10&cursor=c2']);
    expect(() => button(screen.el, 'Ver Mais')).toThrow();
  });

  it('tapped twice fast asks once', async () => {
    const screen = await open(server, PERSON);
    const more = button(screen.el, 'Ver Mais');
    more.click();
    more.click();
    await settle(screen.fixture);
    expect(rows(screen.el)).toHaveLength(13);
    expect(asked(ACTIVITY)).toHaveLength(2);
  });

  it('a page that fails keeps the lines, and the same place tries again', async () => {
    const screen = await open(server, PERSON);
    const pages = server.answers.get(ACTIVITY);
    server.answers.set(ACTIVITY, 500);
    await tap(screen, 'Ver Mais');
    expect(rows(screen.el)).toHaveLength(3);
    expect(words(activity(screen.el).querySelector('[role="alert"]'))).toBe(
      'Não deu para ver as atividades.',
    );
    server.answers.set(ACTIVITY, pages);
    button(activity(screen.el) as HTMLElement, 'Tentar de Novo').click();
    await settle(screen.fixture);
    expect(rows(screen.el)).toHaveLength(13);
    expect(activity(screen.el).querySelector('[role="alert"]')).toBeNull();
  });

  it('a server without the routes shows nothing of it', async () => {
    server.answers.delete(USAGE);
    server.answers.delete(ACTIVITY);
    const { el } = await open(server, PERSON);
    expect(titles(el)).toEqual(['Bia', 'Quem', 'O quê', 'Até quando']);
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('nothing is measured: only the activities appear', async () => {
    server.answers.set(USAGE, familyTime(familyModule('tv', { measured: false })));
    const { el } = await open(server, PERSON);
    expect(titles(el)).not.toContain('Tempo de Uso');
    expect(rows(el)).toHaveLength(3);
  });

  it('a failure of one block leaves the other and the page working', async () => {
    const usage = server.answers.get(USAGE);
    server.answers.set(USAGE, 500);
    const screen = await open(server, PERSON);
    expect(words(time(screen.el).querySelector('[role="alert"]'))).toBe(
      'Não deu para ver o tempo de uso.',
    );
    expect(rows(screen.el)).toHaveLength(3);
    await tap(screen, 'Pausar');
    expect(server.writes()).toEqual([`POST family/members/${DAUGHTER}/pause`]);

    server.answers.set(USAGE, usage);
    button(time(screen.el) as HTMLElement, 'Tentar de Novo').click();
    await settle(screen.fixture);
    expect(words(time(screen.el).querySelector('.total'))).toBe('1 h 15 min');
    expect(asked(ACTIVITY)).toHaveLength(1);
  });

  it('who did nothing yet reads that there is nothing', async () => {
    server.answers.set(ACTIVITY, { items: [], nextCursor: null });
    const { el } = await open(server, PERSON);
    expect(words(activity(el))).toContain('Nenhuma atividade ainda.');
    expect(rows(el)).toHaveLength(0);
  });
});
