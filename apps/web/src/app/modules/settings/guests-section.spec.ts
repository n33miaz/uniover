import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi, GuestInviteSummary, GuestSummary } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { StepUpService } from '../../core/auth/step-up/step-up.service';
import { GuestsSection } from './guests-section';
import { PeopleApi } from './people-api';
import { TV_CONTROL_ONLY } from './people-permissions';

const PROBLEM = 'https://uniover.app/problems/';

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

type Fixture = ComponentFixture<GuestsSection>;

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
  const button = (el: HTMLElement, label: string | RegExp) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      typeof label === 'string' ? b.textContent?.trim() === label : label.test(b.textContent ?? ''),
    );
  const flip = async (fixture: Fixture, el: HTMLElement, text: string) => {
    Array.from(el.querySelectorAll<HTMLElement>('label.option'))
      .find((row) => row.querySelector('.option-title')?.textContent?.trim() === text)!
      .querySelector('input')!
      .click();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const words = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim();

  describe('the list', () => {
    it('has the people and the open invites in one screen, with no tab and no form', async () => {
      const { el } = await render();
      expect(el.querySelector('[role="tab"], form, input')).toBeNull();
      expect(words(el.querySelector('#pending-title'))).toBe('Convites Pendentes');
      expect(el.querySelectorAll('.person')).toHaveLength(4);
    });

    it('invites in the family', async () => {
      const { el } = await render();
      const links = Array.from(el.querySelectorAll('a')).filter(
        (link) => words(link) === 'Convidar Alguém',
      );
      expect(links.map((link) => link.getAttribute('href'))).toEqual(['/familia/convidar']);
      expect(links[0].classList).toContain('primary');
    });

    it('invites in the family also when there is nobody yet', async () => {
      api.guests.mockResolvedValue([]);
      api.guestInvites.mockResolvedValue([]);
      const { el } = await render();
      expect(el.querySelectorAll('a[href="/familia/convidar"]')).toHaveLength(1);
    });

    it('names the TVs of each open invite and leaves out one that is gone', async () => {
      const tv = (id: string, name: string) => ({ id, name, isDefault: false, own: true });
      people.tvs.mockResolvedValue([tv('t1', 'Sala'), tv('t2', 'Quarto')]);
      api.guestInvites.mockResolvedValue([
        { ...invite('i1', 'Alice'), tvIds: ['t1'] },
        { ...invite('i2', 'Dani'), tvIds: ['t2', 'gone', 't1'] },
        { ...invite('i3', 'Raphael'), tvIds: ['gone'] },
        invite('i4', 'Bruno'),
      ]);
      const { el } = await render();
      const lines = Array.from(el.querySelectorAll('[aria-labelledby="pending-title"] .person'));
      expect(lines.map((row) => row.querySelector('.shared-tvs')?.textContent)).toEqual([
        'TV compartilhada: Sala',
        'TVs compartilhadas: Sala, Quarto',
        undefined,
        undefined,
      ]);
    });

    it('shows who has access first, then the pending invites, and drops invites that are not pending', async () => {
      const { el } = await render();
      const names = Array.from(el.querySelectorAll('.name')).map((n) => n.textContent);
      expect(names).toEqual(['Bia', 'Caio', 'Alice', 'Raphael']);
      expect(el.textContent).toContain('Vale até');
      expect(el.textContent).toContain('bia@exemplo.com');
      expect(el.querySelector('#pending-title')?.textContent).toContain('Convites Pendentes');
    });

    it('summarizes what each person and each pending invite can do, in plain words', async () => {
      const { el } = await render();
      const summaries = Array.from(el.querySelectorAll('.abilities')).map((n) => n.textContent);
      // Bia (a TV de sempre), Alice (a TV de sempre) e Raphael (só o Treino); quem foi revogado não tem resumo.
      expect(summaries).toEqual([
        'Controlar a TV · Desligar a TV · Abrir apps',
        'Controlar a TV · Desligar a TV · Abrir apps',
        'Usar o Treino',
      ]);
      expect(el.textContent).not.toMatch(/module:|tv:/);
    });

    it('marks a revoked person and offers nothing to edit on them', async () => {
      const { el } = await render();
      const rows = Array.from(el.querySelectorAll('.person'));
      const caio = rows.find((row) => row.textContent?.includes('Caio'))!;
      expect(caio.querySelector('.revoked')?.textContent).toContain('Acesso removido');
      expect(caio.querySelectorAll('button')).toHaveLength(0);
      expect(caio.querySelector('.abilities')).toBeNull();
    });

    it('offers Permissões and revoking for someone who still has access', async () => {
      const { el } = await render();
      const bia = Array.from(el.querySelectorAll('.person')).find((row) =>
        row.textContent?.includes('Bia'),
      )!;
      expect(Array.from(bia.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
        'Permissões',
        'Acessos',
        'Pausar',
        'Tirar o Acesso',
      ]);
      const permissions = Array.from(bia.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Permissões',
      );
      expect(permissions?.getAttribute('aria-label')).toBe('Permissões de Bia');
    });

    it('opens the sessions of the person only on demand, through the administrator route', async () => {
      api.sessions.mockResolvedValue([]);
      const { fixture, el } = await render();
      expect(api.sessions).not.toHaveBeenCalled();
      const bia = Array.from(el.querySelectorAll('.person')).find((row) =>
        row.textContent?.includes('Bia'),
      )!;
      const toggle = Array.from(bia.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Acessos',
      )!;
      toggle.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(api.sessions).toHaveBeenCalledWith('t', 'g1');
      expect(bia.textContent).toContain('Acessos de Bia');
    });

    it('draws no empty block: with no pending invite there is no pending heading and no empty line', async () => {
      api.guestInvites.mockResolvedValue([]);
      const { el } = await render();
      expect(el.querySelector('#pending-title')).toBeNull();
      expect(el.querySelector('.empty')).toBeNull();
      expect(el.textContent).not.toContain('Nenhum convite pendente');
    });

    it('draws no empty line for the guests when only invites exist', async () => {
      api.guests.mockResolvedValue([]);
      const { el } = await render();
      expect(el.querySelector('.empty')).toBeNull();
      expect(Array.from(el.querySelectorAll('.name')).map((n) => n.textContent)).toEqual([
        'Alice',
        'Raphael',
      ]);
    });

    it('says once that nobody was invited, when there is nobody at all', async () => {
      api.guests.mockResolvedValue([]);
      api.guestInvites.mockResolvedValue([]);
      const { el } = await render();
      expect(el.querySelectorAll('.empty')).toHaveLength(1);
      expect(el.querySelector('.empty')?.textContent).toContain('Ninguém foi convidado ainda.');
    });

    it('says so when the lists cannot be loaded', async () => {
      api.guests.mockRejectedValue(new ApiProblem(500, '', 'x'));
      const { el } = await render();
      expect(el.textContent).toContain('Não foi possível carregar os convidados');
    });
  });

  describe('for who administers people without being the owner', () => {
    const asManager = (permissions: string[]) =>
      api.me.mockResolvedValue({
        id: '9',
        email: 'ana@exemplo.com',
        displayName: 'Ana',
        role: 'guest',
        manages: ['people'],
        permissions,
      });
    const rowOf = (el: HTMLElement, name: string) =>
      Array.from(el.querySelectorAll('.person')).find((row) => row.textContent?.includes(name))!;

    it('loads the people, without the TVs nor the sessions, which are of the owner', async () => {
      asManager(['module:tv', 'tv:control']);
      const { el } = await render();
      expect(people.tvs).not.toHaveBeenCalled();
      const labels = Array.from(rowOf(el, 'Bia').querySelectorAll('button')).map((b) =>
        b.textContent?.trim(),
      );
      expect(labels).toEqual(['Permissões', 'Pausar', 'Tirar o Acesso']);
    });

    it('offers no action on another administrator nor on themselves', async () => {
      asManager(['module:tv']);
      api.guests.mockResolvedValue([
        { ...guest('g1', 'Bia'), managesPeople: true },
        guest('9', 'Ana'),
      ]);
      const { el } = await render();
      for (const name of ['Bia', 'Ana']) {
        const row = rowOf(el, name);
        expect(row.querySelectorAll('button, a')).toHaveLength(0);
        expect(row.textContent).toContain('Só o dono muda esta conta.');
      }
    });
  });

  it('never asks for the people of an account that administers nobody', async () => {
    api.me.mockResolvedValue({
      id: '9',
      email: 'ana@exemplo.com',
      displayName: 'Ana',
      role: 'guest',
      permissions: ['module:tv'],
    });
    await TestBed.inject(AuthService).init();
    const fixture = TestBed.createComponent(GuestsSection);
    await fixture.whenStable();
    expect(api.guests).not.toHaveBeenCalled();
  });

  it('marks who administers people, and leads to the time and the use of each person', async () => {
    api.guests.mockResolvedValue([
      { ...guest('g1', 'Bia'), managesPeople: true },
      guest('g3', 'Duda'),
    ]);
    const { el } = await render();
    const [bia, duda] = Array.from(el.querySelectorAll('.person'));
    expect(bia.querySelector('.manager')?.textContent?.trim()).toBe('Admin');
    expect(duda.querySelector('.manager')).toBeNull();
    const link = duda.querySelector('a')!;
    expect(link.getAttribute('aria-label')).toBe('Tempo e uso de Duda');
    expect(link.getAttribute('href')).toBe('/?pessoa=g3');
  });

  describe('pausing', () => {
    it('pauses a guest with one click, with no confirmation, and reloads', async () => {
      api.pauseGuest.mockResolvedValue(undefined);
      const { el } = await render();
      api.guests.mockResolvedValue([{ ...guest('g1', 'Bia'), pausedAt: '2026-10-28T10:00:00Z' }]);
      button(el, 'Pausar')!.click();
      await vi.waitFor(() => expect(api.pauseGuest).toHaveBeenCalledWith('t', 'g1'));
      await vi.waitFor(() => expect(el.textContent).toContain('Acesso pausado.'));
      expect(el.querySelector('.paused')?.textContent).toContain('Pausado');
    });

    it('offers Retomar for a paused guest and resumes it', async () => {
      api.guests.mockResolvedValue([{ ...guest('g1', 'Bia'), pausedAt: '2026-10-28T10:00:00Z' }]);
      api.resumeGuest.mockResolvedValue(undefined);
      const { el } = await render();
      expect(button(el, 'Pausar')).toBeUndefined();
      api.guests.mockResolvedValue([guest('g1', 'Bia')]);
      button(el, 'Retomar')!.click();
      await vi.waitFor(() => expect(api.resumeGuest).toHaveBeenCalledWith('t', 'g1'));
      await vi.waitFor(() => expect(el.textContent).toContain('Acesso retomado.'));
      expect(el.querySelector('.paused')).toBeNull();
    });

    it('says so when the pause fails', async () => {
      api.pauseGuest.mockRejectedValue(new Error('x'));
      const { el } = await render();
      button(el, 'Pausar')!.click();
      await vi.waitFor(() => expect(el.textContent).toContain('Não foi possível mudar agora.'));
    });
  });

  describe('revoking', () => {
    it('revokes a pending invite after a confirming click, then reloads', async () => {
      api.revokeGuestInvite.mockResolvedValue(undefined);
      const { fixture, el } = await render();
      button(el, 'Remover Convite')!.click();
      fixture.detectChanges();
      api.guestInvites.mockResolvedValue([]);
      button(el, 'Remover Convite')!.click();
      await vi.waitFor(() => expect(api.revokeGuestInvite).toHaveBeenCalledWith('t', 'i1'));
      await vi.waitFor(() => expect(el.textContent).toContain('Convite removido.'));
    });

    it('revokes a guest only after the question, which does not talk about the TV only', async () => {
      api.revokeGuest.mockResolvedValue(undefined);
      const { fixture, el } = await render();
      button(el, 'Tirar o Acesso')!.click();
      fixture.detectChanges();
      expect(el.querySelector('.question')?.textContent).toContain('poucos minutos');
      expect(el.querySelector('.question')?.textContent).not.toContain('TV');
      expect(api.revokeGuest).not.toHaveBeenCalled();
      button(el, 'Tirar o Acesso')!.click();
      await vi.waitFor(() => expect(api.revokeGuest).toHaveBeenCalledWith('t', 'g1'));
    });

    it('only offers to revoke a guest who still has access', async () => {
      const { el } = await render();
      expect(
        Array.from(el.querySelectorAll('button')).filter(
          (b) => b.textContent?.trim() === 'Tirar o Acesso',
        ),
      ).toHaveLength(1);
    });
  });

  describe('changing the permissions of someone who already joined', () => {
    const permissionsButton = (el: HTMLElement, name: string) =>
      el.querySelector<HTMLButtonElement>(`button[aria-label="Permissões de ${name}"]`)!;

    async function openSheet(fixture: Fixture, el: HTMLElement) {
      permissionsButton(el, 'Bia').click();
      await fixture.whenStable();
      fixture.detectChanges();
    }

    it('opens the sheet for that person with what they have today', async () => {
      const { fixture, el } = await render();
      await openSheet(fixture, el);
      const sheet = el.querySelector('app-people-permissions-sheet')!;
      expect(sheet.querySelector('h2')?.textContent).toBe('Permissões de Bia');
      expect(sheet.querySelector('dialog')?.hasAttribute('open')).toBe(true);
      const on = Array.from(sheet.querySelectorAll<HTMLInputElement>('label.option input'))
        .map((input, index) => (input.checked ? index : -1))
        .filter((index) => index >= 0);
      expect(on).toEqual([0, 1, 2, 3]);
    });

    it('saves the whole list, updates the row at once and says when it takes effect', async () => {
      people.setPermissions.mockImplementation(async (id: string, permissions: string[]) => ({
        ...guest(id, 'Bia'),
        permissions,
      }));
      const { fixture, el } = await render();
      await openSheet(fixture, el);
      await flip(fixture, el, 'Usar o Treino');
      el.querySelector('app-people-permissions-sheet form')!.dispatchEvent(
        new Event('submit', { cancelable: true }),
      );

      await vi.waitFor(() =>
        expect(people.setPermissions).toHaveBeenCalledWith('g1', [
          ...TV_CONTROL_ONLY,
          'module:training',
        ]),
      );
      await vi.waitFor(() => expect(el.querySelector('app-people-permissions-sheet')).toBeNull());
      fixture.detectChanges();
      const bia = Array.from(el.querySelectorAll('.person')).find((row) =>
        row.textContent?.includes('Bia'),
      )!;
      expect(bia.querySelector('.abilities')?.textContent).toContain('Usar o Treino');
      expect(el.querySelector('.messages .message')?.textContent).toContain(
        'Permissões de Bia salvas',
      );
      expect(el.querySelector('.messages .message')?.textContent).toContain('até 30 segundos');
      // Nenhuma leitura extra da lista: a linha já mostra o que a API devolveu.
      expect(api.guests).toHaveBeenCalledTimes(1);
    });

    it('closes without asking anything when cancelled, and gives the focus back to the button that opened it', async () => {
      const { fixture, el } = await render();
      await openSheet(fixture, el);
      button(el, 'Cancelar')!.click();
      await vi.waitFor(() => expect(el.querySelector('app-people-permissions-sheet')).toBeNull());
      expect(people.setPermissions).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(document.activeElement).toBe(permissionsButton(el, 'Bia')));
    });

    it('reads the list again when the API says the person is gone', async () => {
      people.setPermissions.mockRejectedValue(
        new HttpErrorResponse({
          status: 409,
          error: { type: PROBLEM + 'guest-revoked', title: 'x' },
        }),
      );
      const { fixture, el } = await render();
      await openSheet(fixture, el);
      await flip(fixture, el, 'Usar o Treino');
      el.querySelector('app-people-permissions-sheet form')!.dispatchEvent(
        new Event('submit', { cancelable: true }),
      );
      await vi.waitFor(() => expect(api.guests).toHaveBeenCalledTimes(2));
      expect(el.querySelector('app-people-permissions-sheet .error')?.textContent).toContain(
        'já foi removido',
      );
    });
  });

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

  describe('who may load it', () => {
    async function mount() {
      await TestBed.inject(AuthService).init();
      const fixture = TestBed.createComponent(GuestsSection);
      await fixture.whenStable();
      fixture.detectChanges();
      // Dá tempo de qualquer carregamento (indevido) acontecer antes de conferir.
      await new Promise((resolve) => setTimeout(resolve, 20));
      return fixture;
    }

    it('never calls the administrator route for a guest', async () => {
      api.me.mockResolvedValue({ id: '2', email: 'a@b.c', displayName: 'Alice', role: 'guest' });
      await mount();
      expect(api.guests).not.toHaveBeenCalled();
    });

    it('waits for the role while it is unknown (session to confirm) and loads when it arrives', async () => {
      api.refresh.mockRejectedValueOnce(new ApiProblem(0, 'network', 'x'));
      const fixture = await mount();
      expect(api.guests).not.toHaveBeenCalled();
      // A sessão é confirmada depois: o papel chega e só então a lista é pedida.
      api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
      await TestBed.inject(AuthService).renew();
      await fixture.whenStable();
      await vi.waitFor(() => expect(api.guests).toHaveBeenCalled());
    });
  });

  it('holds the shape of the people list as a busy skeleton until it arrives', async () => {
    let finish: (list: GuestSummary[]) => void = () => undefined;
    api.guests.mockReturnValue(new Promise<GuestSummary[]>((resolve) => (finish = resolve)));
    const { fixture, el } = await render();

    expect(
      el.querySelector('app-loading-skeleton app-loading-frame[aria-busy="true"]'),
    ).not.toBeNull();
    expect(el.querySelectorAll('app-loading-skeleton .ui-skeleton').length).toBeGreaterThan(2);

    finish([guest('g1', 'Bia')]);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('app-loading-skeleton')).toBeNull();
    });
    expect(el.textContent).toContain('Bia');
  });

  it('says the list could not be read in one notice, with the way to read it again', async () => {
    api.guests.mockRejectedValueOnce(new ApiProblem(500, '', 'x'));
    const { fixture, el } = await render();
    const notice = el.querySelector<HTMLElement>('.ui-notice.bad')!;
    expect(notice.textContent).toContain('Não foi possível carregar os convidados agora.');

    button(notice, 'Tentar de Novo')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.person')).not.toBeNull();
    });
    expect(el.querySelector('.ui-notice.bad')).toBeNull();
  });

  it('keeps every action of a person in one group', async () => {
    const { el } = await render();
    const actions = el.querySelector('.person .actions')!;
    expect(
      Array.from(actions.querySelectorAll('button')).map((b) => b.textContent?.trim()),
    ).toEqual(['Permissões', 'Acessos', 'Pausar', 'Tirar o Acesso']);
  });
});
