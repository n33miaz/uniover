import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi, GuestInviteSummary } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { StepUpService } from '../../core/auth/step-up/step-up.service';
import { GuestsSection } from './guests-section';
import { AccountTv, PeopleApi } from './people-api';
import { COMPLETE_ACCESS, TV_CONTROL_ONLY } from './people-permissions';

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

type Fixture = ComponentFixture<GuestsSection>;

describe('GuestsSection: sharing a TV with who is invited', () => {
  const api = { refresh: vi.fn(), me: vi.fn(), guestInvites: vi.fn(), guests: vi.fn() };
  const people = { createInvite: vi.fn(), usage: vi.fn(), tvs: vi.fn() };

  beforeEach(() => {
    for (const fn of [...Object.values(api), ...Object.values(people)]) {
      fn.mockReset();
    }
    api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    api.me.mockResolvedValue({
      id: '1',
      email: 'dono@exemplo.com',
      displayName: 'Dono',
      role: 'owner',
    });
    api.guestInvites.mockResolvedValue([]);
    api.guests.mockResolvedValue([]);
    people.createInvite.mockResolvedValue({
      id: 'i3',
      displayName: 'Dani',
      token: 'SegredoDoConvite0123456789abcdefghijklmnopq',
      expiresAt: '2026-10-22T12:00:00Z',
      permissions: [...TV_CONTROL_ONLY],
    });
    people.usage.mockResolvedValue([]);
    people.tvs.mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthApi, useValue: api },
        { provide: PeopleApi, useValue: people },
        { provide: StepUpService, useValue: {} },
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
