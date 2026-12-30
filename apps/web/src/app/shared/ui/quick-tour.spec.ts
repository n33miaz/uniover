import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AccountScope } from '../../core/session/account-scope';
import { QuickTour } from './quick-tour';

function setup(
  opts: {
    accountId?: string | null;
    steps?: readonly string[];
    days?: number;
  } = {},
) {
  const accountId = signal<string | null>(
    opts.accountId === undefined ? 'conta-a' : opts.accountId,
  );
  TestBed.configureTestingModule({
    providers: [{ provide: AccountScope, useValue: { id: accountId } }],
  });
  const fixture = TestBed.createComponent(QuickTour);
  fixture.componentRef.setInput('tourId', 'pc-screen');
  fixture.componentRef.setInput('heading', 'Como usar a tela do PC');
  fixture.componentRef.setInput(
    'steps',
    opts.steps ?? ['Primeiro passo', 'Segundo passo', 'Terceiro passo'],
  );
  if (opts.days !== undefined) fixture.componentRef.setInput('days', opts.days);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  return { fixture, root, accountId };
}

describe('QuickTour', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('abre sozinho na primeira visita da conta neste aparelho, avança os passos e reabre pelo botão', () => {
    const { fixture, root } = setup();
    const tour = () => root.querySelector<HTMLElement>('.tour');
    const info = () => root.querySelector<HTMLButtonElement>('.info')!;

    expect(localStorage.getItem('uniover.quick-tour.conta-a.pc-screen')).not.toBeNull();
    expect(tour()?.textContent).toContain('Primeiro passo');

    root.querySelector<HTMLButtonElement>('.actions .primary')!.click();
    fixture.detectChanges();
    expect(tour()?.textContent).toContain('Segundo passo');

    root.querySelector<HTMLButtonElement>('.actions .primary')!.click();
    fixture.detectChanges();
    expect(tour()?.textContent).toContain('Terceiro passo');
    expect(root.querySelector('.actions .primary')?.textContent).toContain('Entendi');

    root.querySelector<HTMLButtonElement>('.actions .primary')!.click();
    fixture.detectChanges();
    expect(tour()).toBeNull();
    expect(document.activeElement).toBe(info());

    info().click();
    fixture.detectChanges();
    expect(tour()?.textContent).toContain('Primeiro passo');
    fixture.destroy();

    const returning = TestBed.createComponent(QuickTour);
    returning.componentRef.setInput('tourId', 'pc-screen');
    returning.componentRef.setInput('heading', 'Como usar a tela do PC');
    returning.componentRef.setInput('steps', ['Primeiro passo']);
    returning.detectChanges();
    const returningRoot: HTMLElement = returning.nativeElement;
    expect(returningRoot.querySelector('.tour')).toBeNull();
    expect(returningRoot.querySelector('.info')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('mantém a marca separada por conta no mesmo aparelho', () => {
    const { fixture, root, accountId } = setup({ accountId: 'conta-a' });
    root.querySelector<HTMLButtonElement>('.actions .secondary')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.tour')).toBeNull();

    accountId.set('conta-b');
    fixture.detectChanges();
    expect(root.querySelector('.tour')?.textContent).toContain('Primeiro passo');
    expect(localStorage.getItem('uniover.quick-tour.conta-b.pc-screen')).not.toBeNull();

    accountId.set('conta-a');
    fixture.detectChanges();
    expect(root.querySelector('.tour')).toBeNull();
    expect(root.querySelector('.info')).not.toBeNull();
  });

  it('oculta o botão temporário após a janela configurada', () => {
    const expired = Date.now() - 31 * 24 * 60 * 60 * 1000;
    localStorage.setItem('uniover.quick-tour.conta-a.pc-screen', String(expired));
    const { root } = setup({ days: 30 });
    expect(root.querySelector('.info')).toBeNull();
    expect(root.querySelector('.tour')).toBeNull();
  });

  it('oculta o tour no limite exato da janela', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-31T12:00:00.000Z'));
    localStorage.setItem(
      'uniover.quick-tour.conta-a.pc-screen',
      String(Date.now() - 30 * 24 * 60 * 60 * 1000),
    );

    const { root } = setup({ days: 30 });

    expect(root.querySelector('.info')).toBeNull();
    expect(root.querySelector('.tour')).toBeNull();
  });

  it('ignora marcações inválidas e abre o tour novamente', () => {
    localStorage.setItem('uniover.quick-tour.conta-a.pc-screen', 'not-a-time');

    const { root } = setup();

    expect(root.querySelector('.tour')?.textContent).toContain('Primeiro passo');
  });

  it('fica indisponível sem conta', () => {
    const noAccount = setup({ accountId: null });
    expect(noAccount.root.querySelector('.info')).toBeNull();
  });

  it('fica indisponível sem passos', () => {
    const noSteps = setup({ steps: [] });
    expect(noSteps.root.querySelector('.info')).toBeNull();
  });

  it('fica indisponível com janela não positiva', () => {
    const noWindow = setup({ days: 0 });
    expect(noWindow.root.querySelector('.info')).toBeNull();
  });

  it('expõe o passo atual como status e associa o painel ao título', () => {
    const { root } = setup();

    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe('Primeiro passo');
    expect(root.querySelector('aside')?.getAttribute('aria-label')).toBe('Como usar a tela do PC');
  });

  it('segue disponível em memória quando o armazenamento local falha', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    const { fixture, root } = setup();
    expect(root.querySelector('.tour')?.textContent).toContain('Primeiro passo');
    root.querySelector<HTMLButtonElement>('.actions .secondary')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.tour')).toBeNull();
    expect(root.querySelector('.info')).not.toBeNull();
  });

  it('keeps the tour open and on the current step when step copy updates', () => {
    const { fixture, root } = setup({
      steps: ['Step 1 disconnected', 'Step 2 controls', 'Step 3 permissions'],
    });
    const tour = () => root.querySelector<HTMLElement>('.tour');

    expect(tour()?.textContent).toContain('Step 1 disconnected');

    fixture.componentRef.setInput('steps', [
      'Step 1 connected',
      'Step 2 controls',
      'Step 3 permissions',
    ]);
    fixture.detectChanges();
    expect(tour()?.textContent).toContain('Step 1 connected');

    root.querySelector<HTMLButtonElement>('.actions .primary')!.click();
    fixture.detectChanges();
    expect(tour()?.textContent).toContain('Step 2 controls');

    fixture.componentRef.setInput('steps', [
      'Step 1 disconnected',
      'Step 2 controls',
      'Step 3 permissions',
    ]);
    fixture.detectChanges();
    expect(tour()?.textContent).toContain('Step 2 controls');

    fixture.componentRef.setInput('steps', ['Only step']);
    fixture.detectChanges();
    expect(tour()?.textContent).toContain('Only step');
    expect(root.querySelector('.actions .primary')?.textContent).toContain('Entendi');
  });
});
