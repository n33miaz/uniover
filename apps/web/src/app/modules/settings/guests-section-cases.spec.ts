import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthApi, GuestInviteSummary, GuestSummary } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { StepUpService } from '../../core/auth/step-up/step-up.service';
import { GuestsSection } from './guests-section';
import { PeopleApi } from './people-api';
import { TV_CONTROL_ONLY } from './people-permissions';

const invite = (
  id: string,
  name: string,
  status = 'pending',
  permissions: string[] = [...TV_CONTROL_ONLY],
): GuestInviteSummary => ({
  id,
  displayName: name,
  status,
  createdAt: '2026-10-19T12:00:00Z',
  expiresAt: '2026-10-21T12:00:00Z',
  usedAt: null,
  revokedAt: null,
  permissions,
});
const guest = (
  id: string,
  name: string,
  disabledAt: string | null = null,
  permissions: string[] = [...TV_CONTROL_ONLY],
): GuestSummary => ({
  id,
  displayName: name,
  email: `${name.toLowerCase()}@exemplo.com`,
  createdAt: '2026-10-19T15:00:00Z',
  disabledAt,
  pausedAt: null,
  permissions,
});

describe('GuestsSection', () => {
  const api = {
    refresh: vi.fn(),
    me: vi.fn(),
    guestInvites: vi.fn(),
    guests: vi.fn(),
    revokeGuestInvite: vi.fn(),
    revokeGuest: vi.fn(),
    pauseGuest: vi.fn(),
    resumeGuest: vi.fn(),
    sessions: vi.fn(),
  };
  const people = {
    setPermissions: vi.fn(),
    usage: vi.fn(),
    tvs: vi.fn(),
  };
  const stepUp = { confirm: vi.fn() };

  beforeEach(() => {
    for (const fn of [...Object.values(api), ...Object.values(people), stepUp.confirm]) {
      fn.mockReset();
    }
    api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    api.me.mockResolvedValue({
      id: '1',
      email: 'dono@exemplo.com',
      displayName: 'Dono',
      role: 'owner',
    });
    api.guestInvites.mockResolvedValue([
      invite('i1', 'Alice'),
      invite('i2', 'Velha', 'expired'),
      invite('i4', 'Raphael', 'pending', ['module:training']),
    ]);
    api.guests.mockResolvedValue([guest('g1', 'Bia'), guest('g2', 'Caio', '2026-10-20T10:00:00Z')]);
    people.usage.mockResolvedValue([]);
    people.tvs.mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthApi, useValue: api },
        { provide: PeopleApi, useValue: people },
        { provide: StepUpService, useValue: stepUp },
      ],
    });
  });

  async function render() {
    await TestBed.inject(AuthService).init();
    const fixture = TestBed.createComponent(GuestsSection);
    await fixture.whenStable();
    fixture.detectChanges();
    await vi.waitFor(() => expect(api.guests).toHaveBeenCalled());
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  describe('usage by person', () => {
    const usage = (id: string, role: string, extra: object = {}) => ({
      id,
      displayName: role === 'owner' ? 'Dono' : 'Bia',
      role,
      disabledAt: null,
      lastAccessAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      activeSessions: 2,
      tvCommands: { last7Days: 12, last30Days: 40 },
      workouts: { last7Days: 3, last30Days: 9 },
      home: { state: 'unknown', entries: [] },
      ...extra,
    });

    it('shows only the last access for each person and for the owner, never the counters', async () => {
      people.usage.mockResolvedValue([usage('1', 'owner'), usage('g1', 'guest')]);
      const { el } = await render();
      // Duas linhas por pessoa: o último acesso e a Início.
      const cards = Array.from(el.querySelectorAll('.usage'));
      expect(cards).toHaveLength(4);
      const text = cards.map((card) => card.textContent ?? '');
      expect(text[2]).toContain('Último Acesso');
      expect(text[2]).toContain('há 3 h');
      expect(text[2]).not.toContain('12 / 40');
      expect(text[2]).not.toContain('3 / 9');
      expect(el.textContent).not.toContain('Sessões Ativas');
      expect(el.textContent).not.toContain('TV (7 / 30 Dias)');
      expect(el.textContent).not.toContain('Treinos (7 / 30 Dias)');
      expect(el.querySelector('.owner-usage')?.textContent).toContain('Você');
    });

    describe('the Início line', () => {
      const homeText = (el: HTMLElement) =>
        Array.from(el.querySelectorAll('.home-line')).map((node) => node.textContent?.trim());
      const entries = (...list: [string, boolean][]) =>
        list.map(([id, enabled]) => ({ id, enabled }));

      it('says "Sem dados ainda" for who never opened the app that syncs, and "Padrão" for who never customized', async () => {
        people.usage.mockResolvedValue([
          usage('1', 'owner', { home: { state: 'default', entries: [] } }),
          usage('g1', 'guest', { home: { state: 'unknown', entries: [] } }),
        ]);
        const { el } = await render();
        expect(homeText(el)).toEqual(['Padrão', 'Sem dados ainda']);
        expect(el.querySelector('.owner-usage')?.textContent).toContain('Início');
      });

      it('lists the visible modules in the order the person chose, with the available ones only', async () => {
        people.usage.mockResolvedValue([
          usage('1', 'owner', {
            home: {
              state: 'custom',
              entries: entries(['training', true], ['health', true], ['tv', true]),
            },
          }),
        ]);
        const { el } = await render();
        // 'Vídeos' é um módulo funcional habilitado por padrão.
        expect(homeText(el)).toEqual(['Treino, TV, Compras, Vídeos']);
      });

      it('leaves out what the person turned off and says so when nothing is left', async () => {
        people.usage.mockResolvedValue([
          usage('1', 'owner', {
            home: { state: 'custom', entries: entries(['tv', false], ['training', true]) },
          }),
          usage('g1', 'guest', {
            home: { state: 'custom', entries: entries(['tv', false], ['training', false]) },
          }),
        ]);
        api.guests.mockResolvedValue([
          guest('g1', 'Bia', null, ['module:tv', 'module:training', 'tv:control']),
        ]);
        const { el } = await render();
        // 'Vídeos' é um módulo funcional habilitado por padrão.
        expect(homeText(el)).toEqual(['Treino, Compras, Vídeos', 'Nenhum módulo']);
      });

      it('shows a guest only what the permissions of that guest allow', async () => {
        api.guests.mockResolvedValue([guest('g1', 'Bia', null, ['module:training'])]);
        people.usage.mockResolvedValue([
          usage('g1', 'guest', {
            home: { state: 'custom', entries: entries(['tv', true], ['training', true]) },
          }),
        ]);
        const { el } = await render();
        expect(homeText(el)).toEqual(['Treino']);
      });
    });

    it('says "Nunca entrou" for an account without access yet', async () => {
      people.usage.mockResolvedValue([
        usage('g1', 'guest', { lastAccessAt: null, activeSessions: 0 }),
      ]);
      const { el } = await render();
      expect(el.querySelector('.usage')?.textContent).toContain('Nunca entrou');
    });

    it('keeps the list when the usage cannot be read', async () => {
      people.usage.mockRejectedValue(new Error('x'));
      const { el } = await render();
      expect(el.querySelector('.usage')).toBeNull();
      expect(el.textContent).toContain('Bia');
    });

    it('does not show usage for revoked access', async () => {
      people.usage.mockResolvedValue([usage('g2', 'guest', { displayName: 'Caio' })]);
      const { el } = await render();
      expect(el.querySelector('.usage')).toBeNull();
    });
  });
});
