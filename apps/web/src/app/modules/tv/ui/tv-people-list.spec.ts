import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiProblem } from '../../../core/auth/api-problem';
import type { TvPerson } from '../../../core/tv-people/tv-people';
import { TvShareApi } from '../data/tv-share-api';
import { TvPeopleList } from './tv-people-list';

const person = (id: string, name: string, over: Partial<TvPerson> = {}): TvPerson => ({
  id,
  name,
  uses: false,
  paused: false,
  opensTv: true,
  ...over,
});

describe('TvPeopleList', () => {
  const api = { people: vi.fn(), changeMembers: vi.fn() };
  let fixture: ReturnType<typeof TestBed.createComponent<TvPeopleList>>;
  let saved: number;

  const root = () => fixture.nativeElement as HTMLElement;
  const text = () => root().textContent?.replace(/\s+/g, ' ') ?? '';
  const row = (name: string) =>
    [...root().querySelectorAll<HTMLElement>('li')].find((li) => li.textContent?.includes(name))!;
  const toggle = (name: string) => row(name).querySelector<HTMLInputElement>('[role="switch"]')!;
  const button = (label: string) =>
    [...root().querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  };
  const press = async (target: HTMLElement) => {
    target.click();
    await settle();
  };
  const mount = async () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: TvShareApi, useValue: api }],
    });
    fixture = TestBed.createComponent(TvPeopleList);
    fixture.componentRef.setInput('tvId', 't1');
    saved = 0;
    fixture.componentInstance.saved.subscribe(() => saved++);
    document.body.append(root());
    fixture.detectChanges();
    await settle();
  };

  beforeEach(() => {
    vi.resetAllMocks();
    api.people.mockResolvedValue([
      person('b', 'Bruno', { uses: true }),
      person('c', 'Cris'),
      person('d', 'Duda'),
    ]);
    api.changeMembers.mockImplementation(async (_: string, changes: Map<string, boolean>) => [
      ...['b'].filter((id) => changes.get(id) !== false),
      ...[...changes].filter(([, uses]) => uses).map(([id]) => id),
    ]);
  });

  afterEach(() => root().remove());

  it('sends nothing at each touch: several changes go in one request', async () => {
    await mount();
    expect(toggle('Bruno').checked).toBe(true);
    expect(button('Salvar')!.getAttribute('aria-disabled')).toBe('true');
    await press(toggle('Cris'));
    await press(toggle('Duda'));
    expect(api.changeMembers).not.toHaveBeenCalled();

    await press(button('Salvar')!);
    expect(api.changeMembers).toHaveBeenCalledExactlyOnceWith(
      't1',
      new Map([
        ['c', true],
        ['d', true],
      ]),
    );
    expect(saved).toBe(1);
    expect(text().match(/Pronto/g)).toHaveLength(1);
    expect(toggle('Cris').checked).toBe(true);
    await press(button('Salvar')!);
    expect(api.changeMembers).toHaveBeenCalledTimes(1);
  });

  it('a switch put back as it was is no change', async () => {
    await mount();
    await press(toggle('Cris'));
    await press(toggle('Cris'));
    await press(button('Salvar')!);
    expect(api.changeMembers).not.toHaveBeenCalled();
  });

  it('asks before it takes somebody out, and the way back keeps what was marked', async () => {
    await mount();
    await press(toggle('Bruno'));
    await press(button('Salvar')!);
    expect(text()).toContain('Tirar Bruno desta TV?');
    expect(document.activeElement).toBe(root().querySelector('.ask'));
    expect(api.changeMembers).not.toHaveBeenCalled();

    await press(button('Voltar')!);
    expect(toggle('Bruno').checked).toBe(false);
    expect(document.activeElement).toBe(button('Salvar'));

    // Um toque num interruptor desfaz a pergunta: ela só volta com outro "Salvar".
    await press(button('Salvar')!);
    await press(toggle('Bruno'));
    expect(button('Tirar')).toBeUndefined();
    await press(toggle('Bruno'));
    expect(button('Tirar')).toBeUndefined();

    await press(button('Salvar')!);
    await press(button('Tirar')!);
    expect(api.changeMembers).toHaveBeenCalledExactlyOnceWith('t1', new Map([['b', false]]));
    expect(document.activeElement).toBe(button('Salvar'));
  });

  it('asks also when Salvar comes right after the switch, before the page is drawn again', async () => {
    await mount();
    await press(toggle('Cris'));
    toggle('Bruno').click();
    await press(button('Salvar')!);
    expect(api.changeMembers).not.toHaveBeenCalled();
    expect(text()).toContain('Tirar Bruno desta TV?');
  });

  it('two touches on Salvar before the page is drawn again send one request', async () => {
    await mount();
    await press(toggle('Cris'));
    button('Salvar')!.click();
    await press(button('Salvar')!);
    expect(api.changeMembers).toHaveBeenCalledTimes(1);
  });

  it('keeps what was marked when it could not save', async () => {
    api.changeMembers.mockRejectedValueOnce(
      new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', 'tv.bind-agent'),
    );
    await mount();
    await press(toggle('Cris'));
    await press(button('Salvar')!);
    expect(root().querySelector('[role="alert"]')?.textContent).toContain('Faltou a confirmação');
    expect(toggle('Cris').checked).toBe(true);
    expect(saved).toBe(0);

    await press(button('Salvar')!);
    expect(root().querySelector('[role="alert"]')).toBeNull();
    expect(saved).toBe(1);
  });

  it('says that a person without the TV module does not see it, and leads to the permissions', async () => {
    api.people.mockResolvedValue([person('c', 'Cris', { opensTv: false }), person('d', 'Duda')]);
    await mount();
    expect(row('Cris').textContent).toContain('Ainda não vê a TV');
    expect(row('Cris').querySelector('a')?.getAttribute('href')).toBe('/ajustes/pessoas?pessoa=c');
    const about = toggle('Cris').getAttribute('aria-describedby')!;
    expect(root().querySelector(`#${about}`)?.textContent).toContain('Ainda não vê a TV');
    expect(row('Duda').querySelector('a')).toBeNull();
  });

  it('shows who is paused, and an account without a name', async () => {
    api.people.mockResolvedValue([
      person('c', 'Cris', { paused: true }),
      person('x', '', { uses: true }),
    ]);
    await mount();
    expect(row('Cris').textContent).toContain('Pausado');
    expect(toggle('Conta sem nome').checked).toBe(true);
  });

  it('leads to the invite when there is nobody else', async () => {
    api.people.mockResolvedValue([]);
    await mount();
    expect(text()).toContain('Nenhuma outra pessoa ainda.');
    expect(root().querySelector('a')?.getAttribute('href')).toBe('/ajustes/pessoas');
    expect(button('Salvar')).toBeUndefined();
  });

  it('waits with the shape of the list, says when the reading failed and tries again', async () => {
    api.people.mockRejectedValueOnce(new Error('x'));
    await mount();
    expect(root().querySelector('[role="alert"]')).not.toBeNull();
    let answer!: (people: TvPerson[]) => void;
    api.people.mockReturnValue(new Promise((done) => (answer = done)));
    await press(button('Tentar de Novo')!);
    expect(root().querySelectorAll('.bone').length).toBeGreaterThan(1);
    answer([person('c', 'Cris')]);
    await settle();
    expect(root().querySelector('.bone')).toBeNull();
    expect(toggle('Cris').checked).toBe(false);
  });
});
