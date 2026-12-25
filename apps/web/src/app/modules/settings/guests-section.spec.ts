import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi, GuestInviteSummary, GuestSummary } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { StepUpService } from '../../core/auth/step-up/step-up.service';
import { UnsavedWork } from '../../core/pwa/unsaved-work';
import { GuestsSection } from './guests-section';
import { AccountTv, PeopleApi } from './people-api';
import { COMPLETE_ACCESS, TV_CONTROL_ONLY } from './people-permissions';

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

const SECRET = 'SegredoDoConvite0123456789abcdefghijklmnopq';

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
    createInvite: vi.fn(),
    setPermissions: vi.fn(),
    usage: vi.fn(),
    tvs: vi.fn(),
  };
  const stepUp = { confirm: vi.fn() };

  const created = (name = 'Dani', permissions: string[] = [...TV_CONTROL_ONLY]) => ({
    id: 'i3',
    displayName: name,
    token: SECRET,
    expiresAt: '2026-10-22T12:00:00Z',
    permissions,
  });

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
    people.createInvite.mockResolvedValue(created());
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

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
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
  const type = (el: HTMLElement, selector: string, value: string) => {
    const input = el.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const submit = (el: HTMLElement) =>
    el.querySelector('form.invite')!.dispatchEvent(new Event('submit', { cancelable: true }));

  /** Abre o cartão de convite e digita o nome. */
  async function startInvite(fixture: Fixture, el: HTMLElement, name = 'Dani') {
    button(el, 'Convidar Alguém')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    type(el, '#guest-name', name);
    await fixture.whenStable();
    fixture.detectChanges();
  }
  async function openPermissions(fixture: Fixture, el: HTMLElement) {
    el.querySelector<HTMLButtonElement>('.perms-toggle')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
  }
  const flip = async (fixture: Fixture, el: HTMLElement, text: string) => {
    Array.from(el.querySelectorAll<HTMLElement>('label.option'))
      .find((row) => row.querySelector('.option-title')?.textContent?.trim() === text)!
      .querySelector('input')!
      .click();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  describe('the list', () => {
    it('separates people and pending invitations into accessible tabs', async () => {
      const { fixture, el } = await render();
      const tabs = Array.from(el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(['Pessoas', 'Convites']);
      expect(tabs[0].getAttribute('aria-selected')).toBe('true');
      expect(el.querySelector<HTMLElement>('[aria-labelledby="invites-tab"]')?.hidden).toBe(true);
      tabs[1].click();
      fixture.detectChanges();
      expect(tabs[1].getAttribute('aria-selected')).toBe('true');
      expect(el.querySelector<HTMLElement>('[aria-labelledby="people-tab"]')?.hidden).toBe(true);
      expect(el.querySelector('#pending-title')?.textContent).toContain('Convites Pendentes');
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

    it('invites only with what the own account has, and says why the rest is off', async () => {
      asManager(['module:tv', 'tv:control', 'module:training']);
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      expect(el.querySelector('app-people-tv-share')).toBeNull();
      await openPermissions(fixture, el);
      const box = (text: string) =>
        Array.from(el.querySelectorAll<HTMLElement>('label.option'))
          .find((row) => row.querySelector('.option-title')?.textContent?.trim() === text)!
          .querySelector('input')!;
      expect(box('Controlar o PC').disabled).toBe(true);
      expect(box('Usar o Treino').disabled).toBe(false);
      const reason = el.querySelector(`#${box('Controlar o PC').getAttribute('aria-describedby')}`);
      expect(reason?.textContent).toContain('a sua conta também não tem');
      submit(el);
      await vi.waitFor(() =>
        expect(people.createInvite).toHaveBeenCalledWith(
          'Dani',
          ['module:tv', 'tv:control', 'module:training'],
          [],
        ),
      );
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

  describe('inviting someone', () => {
    it('starts as a single primary button; the form only opens after it is pressed', async () => {
      const { fixture, el } = await render();
      expect(el.querySelector('form.invite')).toBeNull();
      expect(button(el, 'Convidar Alguém')!.classList.contains('primary')).toBe(true);
      button(el, 'Convidar Alguém')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelector('form.invite')).not.toBeNull();
      expect(button(el, 'Convidar Alguém')).toBeUndefined();
      expect(el.querySelector('#guest-name')).not.toBeNull();
    });

    it('keeps the permissions folded behind "O que essa pessoa poderá fazer", with the summary in view', async () => {
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      const toggle = el.querySelector<HTMLButtonElement>('.perms-toggle')!;
      expect(toggle.textContent).toContain('O que essa pessoa poderá fazer');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      // O convite abre completo: a conta nova usa as próprias coisas sem o administrador editar nada depois.
      expect(toggle.textContent).toContain(
        'Controlar a TV · Desligar a TV · Abrir apps · Editar atalhos · Usar o Treino · Usar as Compras · Controlar o PC · Ver a tela do PC · Trocar arquivos com o PC',
      );
      expect(el.querySelector('app-people-permission-picker')).toBeNull();

      await openPermissions(fixture, el);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(el.querySelector('app-people-permission-picker')).not.toBeNull();
    });

    it('does not submit without a name', async () => {
      const { fixture, el } = await render();
      button(el, 'Convidar Alguém')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(button(el, 'Gerar Convite')!.disabled).toBe(true);
      submit(el);
      expect(people.createInvite).not.toHaveBeenCalled();
    });

    it('sends the complete access by default, shares no TV, and shows the link once, with the secret in the fragment', async () => {
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      submit(el);

      await vi.waitFor(() =>
        expect(people.createInvite).toHaveBeenCalledWith('Dani', [...COMPLETE_ACCESS], []),
      );
      await fixture.whenStable();
      fixture.detectChanges();
      const link = el.querySelector<HTMLInputElement>('input.link')!;
      expect(link.value).toBe(`${window.location.origin}/convite?m=tv#${SECRET}`);
      expect(el.textContent).toContain('serve uma vez só');
      // O formulário se recolhe e o botão de convidar espera o link ser fechado.
      expect(el.querySelector('form.invite')).toBeNull();
      expect(button(el, 'Convidar Alguém')).toBeUndefined();
      expect(el.querySelector('.link-box .hint')?.textContent).toContain('Controlar a TV');
    });

    it('leaves the module hint out of a link that opens more than one module', async () => {
      people.createInvite.mockResolvedValue(created('Dani', ['module:tv', 'module:training']));
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      submit(el);
      await vi.waitFor(() => expect(el.querySelector('input.link')).not.toBeNull());
      fixture.detectChanges();
      const link = el.querySelector<HTMLInputElement>('input.link')!;
      expect(link.value).toBe(`${window.location.origin}/convite#${SECRET}`);
    });

    it('sends the model "only the Training" when it is chosen', async () => {
      people.createInvite.mockResolvedValue(created('Raphael', ['module:training']));
      const { fixture, el } = await render();
      await startInvite(fixture, el, 'Raphael');
      await openPermissions(fixture, el);
      Array.from(el.querySelectorAll<HTMLLabelElement>('label.model'))
        .find((label) => label.textContent?.trim() === 'Só o Treino')!
        .querySelector('input')!
        .click();
      await fixture.whenStable();
      fixture.detectChanges();
      submit(el);
      await vi.waitFor(() =>
        expect(people.createInvite).toHaveBeenCalledWith('Raphael', ['module:training'], []),
      );
    });

    it('sends a custom list, with "see the TV" brought along by the TV action', async () => {
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      await openPermissions(fixture, el);
      Array.from(el.querySelectorAll<HTMLLabelElement>('label.model'))
        .find((label) => label.textContent?.trim() === 'Só o Treino')!
        .querySelector('input')!
        .click();
      await fixture.whenStable();
      await flip(fixture, el, 'Editar e reordenar atalhos');
      await flip(fixture, el, 'Usar o Treino');
      submit(el);
      await vi.waitFor(() =>
        expect(people.createInvite).toHaveBeenCalledWith(
          'Dani',
          ['module:tv', 'tv:edit-shortcuts'],
          [],
        ),
      );
    });

    it('will not create an invite that gives access to nothing, and says what to do', async () => {
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      await openPermissions(fixture, el);
      Array.from(el.querySelectorAll<HTMLLabelElement>('label.model'))
        .find((label) => label.textContent?.trim() === 'Só controlar a TV')!
        .querySelector('input')!
        .click();
      await fixture.whenStable();
      fixture.detectChanges();
      await flip(fixture, el, 'Ver a TV');
      expect(button(el, 'Gerar Convite')!.disabled).toBe(true);
      expect(el.querySelector('.summary')?.textContent).toContain('Ligue ao menos um módulo');
      submit(el);
      expect(people.createInvite).not.toHaveBeenCalled();

      // Recolhido, o aviso continua à vista.
      await openPermissions(fixture, el);
      expect(el.querySelector('.perms-toggle')?.textContent).toContain('Ligue ao menos um módulo');
    });

    it('cancelling closes the form and forgets the name and the choices', async () => {
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      await openPermissions(fixture, el);
      await flip(fixture, el, 'Desligar a TV');
      button(el, 'Cancelar')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelector('form.invite')).toBeNull();

      await startInvite(fixture, el, '');
      expect((el.querySelector('#guest-name') as HTMLInputElement).value).toBe('');
      expect(el.querySelector('.perms-toggle')?.textContent).toContain('Desligar a TV');
    });

    it('a 403 means the passkey was not confirmed: says the invite was not created, and keeps the form', async () => {
      people.createInvite.mockRejectedValue(
        new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', 'identity.guest-invite'),
      );
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      submit(el);
      await vi.waitFor(() => expect(el.querySelector('.message.error')).not.toBeNull());
      expect(el.querySelector('.message.error')?.textContent).toContain('O convite não foi criado');
      expect(el.querySelector('input.link')).toBeNull();
      expect(el.querySelector('form.invite')).not.toBeNull();
      expect((el.querySelector('#guest-name') as HTMLInputElement).value).toBe('Dani');
    });

    it.each([
      [new ApiProblem(409, 'too-many-invites', 'x'), 'convites pendentes demais'],
      [
        new ApiProblem(400, 'validation-failed', 'x'),
        'confira o nome e o que a pessoa poderá fazer',
      ],
      [new ApiProblem(429, 'rate-limited', 'x'), 'Muitas tentativas seguidas'],
      [new ApiProblem(0, 'network', 'x'), 'Sem conexão'],
      [new ApiProblem(500, 'boom', 'x'), 'Não foi possível criar o convite agora'],
      [
        new HttpErrorResponse({
          status: 409,
          headers: new HttpHeaders(),
          error: { type: PROBLEM + 'too-many-invites', title: 'x' },
        }),
        'convites pendentes demais',
      ],
    ])('explains the error from the API (%#)', async (rejection, text) => {
      people.createInvite.mockRejectedValue(rejection);
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      submit(el);
      await vi.waitFor(() => expect(el.querySelector('.message.error')).not.toBeNull());
      expect(el.querySelector('.message.error')?.textContent).toContain(text);
    });

    it('copies the link and closing it forgets the secret', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      submit(el);
      await vi.waitFor(() => expect(button(el, 'Copiar Link')).toBeDefined());
      await fixture.whenStable();
      fixture.detectChanges();

      button(el, 'Copiar Link')!.click();
      await vi.waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/convite?m=tv#${SECRET}`),
      );
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelector('.link-box .message')?.textContent).toContain('Link copiado');

      button(el, 'Fechar')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelector('input.link')).toBeNull();
      expect(el.textContent).not.toContain(SECRET);
      expect(button(el, 'Convidar Alguém')).toBeDefined();
    });

    it('holds automatic reloads while the new link is on screen, and lets go once it is closed', async () => {
      const unsaved = TestBed.inject(UnsavedWork);
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      submit(el);
      await vi.waitFor(() => expect(button(el, 'Copiar Link')).toBeDefined());
      await fixture.whenStable();
      fixture.detectChanges();
      expect(unsaved.reasons()).toContain('secret');
      expect(unsaved.needsConfirmation()).toBe(false);

      button(el, 'Fechar')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(unsaved.reasons()).not.toContain('secret');
    });

    it('says so when the browser cannot copy', async () => {
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      submit(el);
      await vi.waitFor(() => expect(button(el, 'Copiar Link')).toBeDefined());
      button(el, 'Copiar Link')!.click();
      await vi.waitFor(() => expect(el.querySelector('.link-box .message.error')).not.toBeNull());
      expect(el.querySelector('.link-box .message.error')?.textContent).toContain(
        'Não deu para copiar sozinho',
      );
    });

    it('offers to share only where the browser can', async () => {
      const share = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'share', { value: share, configurable: true });
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      submit(el);
      await vi.waitFor(() => expect(button(el, 'Compartilhar')).toBeDefined());
      button(el, 'Compartilhar')!.click();
      await vi.waitFor(() => expect(share).toHaveBeenCalled());
      expect(share.mock.calls[0][0].url).toContain('/convite?m=tv#');
    });

    it('does not offer to share where the browser cannot', async () => {
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      submit(el);
      await vi.waitFor(() => expect(button(el, 'Copiar Link')).toBeDefined());
      expect(button(el, 'Compartilhar')).toBeUndefined();
    });
  });

  describe('sharing a TV with who is invited', () => {
    const tv = (id: string, name: string, extra: Partial<AccountTv> = {}): AccountTv => ({
      id,
      name,
      isDefault: false,
      own: true,
      ...extra,
    });
    const SALA = tv('t1', 'Sala');
    const QUARTO = tv('t2', 'Quarto', { isDefault: true });
    const share = (el: HTMLElement) => el.querySelector('app-people-tv-share');
    const switches = (el: HTMLElement) =>
      Array.from(el.querySelectorAll<HTMLInputElement>('app-people-tv-share input'));
    const marked = (el: HTMLElement) => switches(el).map((input) => input.checked);
    const settle = async (fixture: Fixture) => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const press = async (fixture: Fixture, target: HTMLElement) => {
      target.click();
      await settle(fixture);
    };

    async function open(tvs: readonly AccountTv[]) {
      people.tvs.mockResolvedValue(tvs);
      const view = await render();
      await startInvite(view.fixture, view.el);
      return view;
    }

    it('offers one switch with one TV, off until the person marks it', async () => {
      const { fixture, el } = await open([SALA]);
      expect(share(el)?.textContent).toContain('Compartilhar a minha TV');
      expect(share(el)?.textContent).toContain('Sala');
      expect(share(el)?.querySelector('fieldset')).toBeNull();
      expect(marked(el)).toEqual([false]);

      await press(fixture, switches(el)[0]);
      submit(el);
      await vi.waitFor(() =>
        expect(people.createInvite).toHaveBeenCalledWith('Dani', [...COMPLETE_ACCESS], ['t1']),
      );
    });

    it('offers a list with several, only the ones of the account', async () => {
      const { fixture, el } = await open([QUARTO, SALA, tv('t3', 'Casa da Bia', { own: false })]);
      expect(share(el)?.querySelector('legend')?.textContent).toBe('Compartilhar a minha TV');
      expect(
        Array.from(share(el)!.querySelectorAll('li')).map((row) => row.textContent?.trim()),
      ).toEqual(['Quarto', 'Sala']);
      expect(marked(el)).toEqual([false, false]);

      await press(fixture, switches(el)[1]);
      submit(el);
      await vi.waitFor(() => expect(people.createInvite).toHaveBeenCalled());
      expect(people.createInvite.mock.calls[0][2]).toEqual(['t1']);
    });

    it('offers nothing to an account without a TV of its own', async () => {
      const { el } = await open([tv('t3', 'Casa da Bia', { own: false })]);
      expect(switches(el)).toHaveLength(0);
      expect(share(el)?.textContent?.trim()).toBe('');
      expect(button(el, 'Gerar Convite')!.disabled).toBe(false);
    });

    it('hides the choice, and shares nothing, when the invite does not grant the TV', async () => {
      const { fixture, el } = await open([SALA]);
      await press(fixture, switches(el)[0]);
      await openPermissions(fixture, el);
      await flip(fixture, el, 'Ver a TV');
      expect(share(el)).toBeNull();
      submit(el);
      await vi.waitFor(() => expect(people.createInvite).toHaveBeenCalled());
      expect(people.createInvite.mock.calls[0][2]).toEqual([]);
    });

    it('"only control the TV" is a tap away and comes with the default TV marked, and leaving it unmarks', async () => {
      const { fixture, el } = await open([SALA, QUARTO]);
      const quick = button(el, 'Só controlar a TV')!;
      expect(quick.getAttribute('aria-pressed')).toBe('false');
      await press(fixture, quick);
      expect(quick.getAttribute('aria-pressed')).toBe('true');
      expect(marked(el)).toEqual([false, true]);

      await press(fixture, button(el, 'Acesso completo')!);
      expect(marked(el)).toEqual([false, false]);

      await press(fixture, quick);
      submit(el);
      await vi.waitFor(() =>
        expect(people.createInvite).toHaveBeenCalledWith('Dani', [...TV_CONTROL_ONLY], ['t2']),
      );
    });

    it('keeps what the person marked over what the ready choice would mark', async () => {
      const { fixture, el } = await open([SALA, QUARTO]);
      await press(fixture, switches(el)[0]);
      await press(fixture, button(el, 'Só controlar a TV')!);
      expect(marked(el)).toEqual([true, false]);
      await press(fixture, switches(el)[0]);
      expect(marked(el)).toEqual([false, false]);
    });

    it('waits for the TVs before creating an invite that grants the TV', async () => {
      let finish: (tvs: AccountTv[]) => void = () => undefined;
      people.tvs.mockReturnValue(new Promise<AccountTv[]>((resolve) => (finish = resolve)));
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      expect(button(el, 'Gerar Convite')!.disabled).toBe(true);
      finish([SALA]);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(button(el, 'Gerar Convite')!.disabled).toBe(false);
      });
    });

    it('says when the TVs cannot be read, still invites, and tries again', async () => {
      people.tvs.mockRejectedValue(new ApiProblem(500, '', 'x'));
      const { fixture, el } = await render();
      await startInvite(fixture, el);
      expect(share(el)?.textContent).toContain('Não foi possível carregar as suas TVs');
      expect(button(el, 'Gerar Convite')!.disabled).toBe(false);

      people.tvs.mockResolvedValue([SALA]);
      await press(fixture, button(el, 'Tentar de Novo')!);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(switches(el)).toHaveLength(1);
      });
    });

    it.each([
      ['invite-tv-unavailable', 'uma das TVs escolhidas não pode ser compartilhada'],
      ['invite-tvs-need-module', 'ligue "Ver a TV"'],
    ])('a refusal (%s) is explained and keeps what was typed', async (kind, text) => {
      const { fixture, el } = await open([SALA, QUARTO]);
      await press(fixture, switches(el)[0]);
      people.createInvite.mockRejectedValue(new ApiProblem(400, kind, 'x'));
      submit(el);
      await vi.waitFor(() => expect(el.querySelector('.message.error')).not.toBeNull());
      await settle(fixture);
      expect(el.querySelector('.message.error')?.textContent).toContain(text);
      expect((el.querySelector('#guest-name') as HTMLInputElement).value).toBe('Dani');
      expect(marked(el)).toEqual([true, false]);
    });

    it('reads the TVs again after a refused one, without marking another in its place', async () => {
      const { fixture, el } = await open([SALA, QUARTO]);
      await press(fixture, button(el, 'Só controlar a TV')!);
      people.createInvite.mockRejectedValue(new ApiProblem(400, 'invite-tv-unavailable', 'x'));
      people.tvs.mockResolvedValue([SALA]);
      submit(el);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(marked(el)).toEqual([false]);
      });
    });

    it('names the TVs of each pending invite and leaves out one that is gone', async () => {
      people.tvs.mockResolvedValue([SALA, QUARTO]);
      api.guestInvites.mockResolvedValue([
        { ...invite('i1', 'Alice'), tvIds: ['t1'] },
        { ...invite('i2', 'Dani'), tvIds: ['t2', 'gone', 't1'] },
        { ...invite('i3', 'Raphael'), tvIds: ['gone'] },
        invite('i4', 'Bruno'),
      ]);
      const { el } = await render();
      const line = (name: string) =>
        Array.from(el.querySelectorAll('.person'))
          .find((row) => row.querySelector('.name')?.textContent === name)!
          .querySelector('.shared-tvs')?.textContent;
      expect(line('Alice')).toBe('TV compartilhada: Sala');
      expect(line('Dani')).toBe('TVs compartilhadas: Sala, Quarto');
      expect(line('Raphael')).toBeUndefined();
      expect(line('Bruno')).toBeUndefined();
    });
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
        expect(homeText(el)).toEqual(['Treino, Compras, Vídeos', 'Vídeos']);
      });

      it('shows a guest only what the permissions of that guest allow', async () => {
        api.guests.mockResolvedValue([guest('g1', 'Bia', null, ['module:training'])]);
        people.usage.mockResolvedValue([
          usage('g1', 'guest', {
            home: { state: 'custom', entries: entries(['tv', true], ['training', true]) },
          }),
        ]);
        const { el } = await render();
        expect(homeText(el)).toEqual(['Treino, Vídeos']);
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
    // As abas já são as de verdade: a tela não troca de forma quando o dado chega.
    expect(el.querySelector('[role="tablist"]')).not.toBeNull();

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

  it('moves between the tabs with the arrow keys, taking the focus along', async () => {
    const { fixture, el } = await render();
    document.body.append(el);
    const [people_, invites] = Array.from(el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    people_.focus();
    people_.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(invites.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(invites);

    invites.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    fixture.detectChanges();
    expect(people_.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(people_);
  });

  it('keeps every action of a person in one group', async () => {
    const { el } = await render();
    const actions = el.querySelector('.person .actions')!;
    expect(
      Array.from(actions.querySelectorAll('button')).map((b) => b.textContent?.trim()),
    ).toEqual(['Permissões', 'Acessos', 'Pausar', 'Tirar o Acesso']);
  });
});
