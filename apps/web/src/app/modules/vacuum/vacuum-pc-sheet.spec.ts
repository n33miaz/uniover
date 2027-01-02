import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { VacuumPcAccess, type VacuumPc, type VacuumPcList } from './vacuum-pc-access';
import { VacuumPcSheet } from './vacuum-pc-sheet';

const UNIT = { id: 'n1', name: 'Smart 700' };
const pc = (values: Partial<VacuumPc> = {}): VacuumPc => ({
  slug: 'pc-sala',
  name: 'Sala',
  connected: true,
  state: 'none',
  since: null,
  ...values,
});
const SINCE = '2027-01-02T15:00:00Z';
const LOST = 'Se este PC foi perdido ou vendido, pareie o robô de novo no app do fabricante.';

describe('VacuumPcSheet', () => {
  let access: ReturnType<typeof fakeAccess>;
  let fixture: ReturnType<typeof TestBed.createComponent<VacuumPcSheet>>;
  let root: HTMLElement;
  const closed = vi.fn<() => void>();

  const fakeAccess = () => ({
    list: signal<VacuumPcList | null>(null),
    failure: signal<{ slug: string | null; code: string } | null>(null),
    task: signal<{ slug: string; step: string } | null>(null),
    open: vi.fn(),
    read: vi.fn(),
    give: vi.fn(),
    take: vi.fn(),
    leave: vi.fn(),
  });
  const render = () => {
    TestBed.tick();
    fixture.detectChanges();
  };
  const show = (list: Partial<VacuumPcList> | null) => {
    access.list.set(list && { give: 'here', forbidden: false, pcs: [pc()], ...list });
    render();
  };
  const text = () => root.textContent!.replace(/\s+/g, ' ');
  const rows = () => [...root.querySelectorAll<HTMLElement>('li')];
  const buttons = () =>
    [...root.querySelectorAll<HTMLButtonElement>('button.ui-btn')].map((one) =>
      one.textContent!.trim(),
    );
  const button = (label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button.ui-btn')].find(
      (one) => one.textContent!.trim() === label,
    )!;
  const alert = () => root.querySelector('[role=alert]')?.textContent?.trim() ?? null;

  beforeEach(() => {
    access = fakeAccess();
    closed.mockReset();
    TestBed.configureTestingModule({ providers: [{ provide: VacuumPcAccess, useValue: access }] });
    fixture = TestBed.createComponent(VacuumPcSheet);
    fixture.componentRef.setInput('unit', UNIT);
    fixture.componentInstance.closed.subscribe(closed);
    root = fixture.nativeElement;
    document.body.append(root);
    render();
  });
  afterEach(() => {
    root.remove();
  });

  it('opens with the robot and says that it is reading', () => {
    expect(root.querySelector('dialog')!.open).toBe(true);
    expect(root.querySelector('h2')!.textContent).toBe('Usar pelo PC');
    expect(access.open).toHaveBeenCalledExactlyOnceWith(UNIT);
    expect(root.querySelector('[role=status]')!.textContent).toContain('Lendo os PCs');
  });

  it('gives the key to the PC of the row', () => {
    show({ pcs: [pc(), pc({ slug: 'pc-quarto', name: 'Quarto' })] });
    expect(rows().map((row) => row.querySelector('strong')!.textContent!.trim())).toEqual([
      'Sala',
      'Quarto',
    ]);
    const give = rows()[1].querySelector('button')!;
    expect(give.textContent!.trim()).toBe('Entregar a Chave');
    expect(give.getAttribute('aria-label')).toBe('Entregar a Chave ao PC Quarto');
    give.click();
    expect(access.give).toHaveBeenCalledExactlyOnceWith('pc-quarto');
  });

  it('a PC with the key says since when, and may lose it', () => {
    show({ pcs: [pc({ state: 'ready', since: SINCE })] });
    expect(text()).toContain('Com a chave desde 2 de janeiro de 2027');
    expect(buttons()).toEqual(['Tirar do PC']);
    button('Tirar do PC').click();
    expect(access.take).toHaveBeenCalledExactlyOnceWith('pc-sala');
  });

  it('a key that changed may be given again or taken away', () => {
    show({ pcs: [pc({ state: 'key_changed', since: SINCE })] });
    expect(text()).toContain('A chave mudou. Entregue de novo.');
    expect(buttons()).toEqual(['Tirar do PC', 'Entregar a Chave']);
  });

  it('a key that leaves a PC that is off waits for it, with the way out for a lost PC', () => {
    show({ pcs: [pc({ state: 'removing', connected: false })] });
    expect(text()).toContain('Será apagada quando o PC ligar.');
    expect(text()).toContain(LOST);
    expect(buttons()).toEqual([]);
    show({ pcs: [pc({ state: 'removing' })] });
    expect(text()).toContain('Apagando a chave…');
    expect(text()).not.toContain(LOST);
  });

  it('a PC that is off says so', () => {
    show({ pcs: [pc({ connected: false })] });
    expect(text()).toContain('O PC está desligado.');
  });

  it.each([
    ['update', 'Atualize o app neste celular para entregar a chave.'],
    ['phone', 'Para entregar a chave, abra uma vez o app no celular que conectou o robô.'],
  ] as const)('says in one sentence why it does not give: %s', (give, sentence) => {
    show({ give, pcs: [pc(), pc({ slug: 'b', state: 'ready', since: SINCE })] });
    expect(text()).toContain(sentence);
    expect(buttons()).toEqual(['Tirar do PC']);
  });

  it('says why there is no PC', () => {
    show({ pcs: [] });
    expect(text()).toContain('Conecte um PC à sua conta em Computadores.');
    show({ pcs: [], forbidden: true });
    expect(text()).toContain('Sua conta não tem o controle do PC.');
  });

  it('tells each step of the delivery and takes no other press meanwhile', () => {
    show({ pcs: [pc(), pc({ slug: 'b', state: 'ready', since: SINCE })] });
    for (const [step, sentence] of [
      ['asking', 'Pedindo o código ao PC…'],
      ['typing', 'Digite o código que aparece no PC.'],
      ['sending', 'Enviando a chave ao PC…'],
      ['taking', 'Tirando a chave do PC…'],
    ]) {
      access.task.set({ slug: 'pc-sala', step });
      render();
      expect(rows()[0].textContent).toContain(sentence);
      expect(root.querySelector('[role=status]')!.textContent).toContain(sentence);
      for (const one of root.querySelectorAll('button.ui-btn'))
        expect(one.getAttribute('aria-disabled')).toBe('true');
    }
  });

  it.each([
    ['agent_offline', 'O PC está desligado.'],
    ['agent_outdated', 'Atualize o UniOver no PC.'],
    ['busy', 'O PC está com outro pedido. Feche a janela do código nele ou espere 5 minutos.'],
    ['expired', 'O código venceu. Entregue de novo para ver outro.'],
    ['no_screen', 'Desbloqueie o PC para ver o código na tela dele.'],
    ['sealed_invalid', 'O PC não conseguiu abrir a chave. Entregue de novo.'],
    ['unreachable', 'O robô não respondeu ao PC. Veja se ele está ligado, na mesma rede do PC.'],
    ['not_paired', 'O robô não aceitou a chave. Conecte-o de novo neste celular.'],
    ['not_known', 'O PC ainda não funciona com este modelo de robô.'],
    ['agent_stalled', 'O PC está lento e não respondeu. Tente de novo.'],
    ['agent_timeout', 'O PC não respondeu a tempo. Tente de novo.'],
    ['uncertain', 'O PC não confirmou se guardou a chave. Entregue de novo.'],
    ['cancelled', 'Você fechou a janela do código. Entregue de novo para digitar.'],
    ['code_refused', 'Foram 5 códigos errados. Em 5 minutos, peça outro.'],
    ['rate_limited', 'Foram muitos pedidos seguidos. Espere um minuto e tente de novo.'],
    ['something_new', 'Não deu certo. Tente de novo.'],
  ])('says in the row of the PC what %s means', (code, sentence) => {
    show({ pcs: [pc({ slug: 'b' }), pc()] });
    access.failure.set({ slug: 'pc-sala', code });
    render();
    expect(rows()[1].querySelector('[role=alert]')!.textContent!.trim()).toBe(sentence);
    expect(rows()[0].querySelector('[role=alert]')).toBeNull();
    expect(text()).not.toMatch(/agente/i);
  });

  it('asks again for lists that did not come', () => {
    access.failure.set({ slug: null, code: 'no_server' });
    render();
    expect(alert()).toBe('Sem resposta do UniOver. Veja a internet e tente de novo.');
    button('Tentar de Novo').click();
    expect(access.read).toHaveBeenCalledOnce();
  });

  it('keeps the focus in the row when the pressed button leaves', () => {
    show({});
    button('Entregar a Chave').focus();
    button('Entregar a Chave').click();
    show({ pcs: [pc({ state: 'ready', since: SINCE })] });
    expect(document.activeElement).toBe(button('Tirar do PC'));
  });

  it('closes by the button, and leaves the delivery', async () => {
    root.querySelector<HTMLButtonElement>('button[aria-label="Fechar"]')!.click();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(access.leave).not.toHaveBeenCalled();
    fixture.destroy();
    expect(access.leave).toHaveBeenCalledOnce();
  });
});
