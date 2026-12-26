import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { eventually, setupScreen } from '../shell/screen-test-kit';
import { setupTraining } from '../data/sync/training-test-kit';
import { BodyRepository } from '../data/body/body-repository';
import { BodyPage } from './body.page';

describe('BodyPage painel de sinais', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function open(weights: readonly [day: string, kg: number][] = []) {
    const kit = await setupScreen();
    for (const [measuredOn, weightKg] of weights)
      await TestBed.inject(BodyRepository).saveEntry({ measuredOn, weightKg });
    const fixture = TestBed.createComponent(BodyPage);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    // Até a leitura do banco local terminar a aba é o esqueleto: o que o teste confere é a tela de verdade.
    await eventually(fixture, () => expect(el.querySelector('app-body-skeleton')).toBeNull());
    return { fixture, el, kit };
  }

  it('keeps the body skeleton after the empty local read until the first pull settles', async () => {
    setupTraining();
    TestBed.configureTestingModule({
      providers: [provideRouter([])],
    });
    const fixture = TestBed.createComponent(BodyPage);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const page = fixture.componentInstance as unknown as { store: { ready: () => boolean } };

    await eventually(fixture, () => {
      expect(page.store.ready()).toBe(true);
      expect(el.querySelector('app-body-skeleton')).not.toBeNull();
      expect(el.querySelector('.weight-card')).toBeNull();
    });
  });

  it('mostra os sinais na ordem de consulta e mantém o peso como ação principal', async () => {
    const { el } = await open();
    const panel = el.querySelector('.section-content')!;
    const labels = Array.from(
      panel.querySelectorAll('.weight-card, .signal-card, .signal-row'),
    ).map((element) => element.textContent?.replace(/\s+/g, ' ').trim());

    expect(labels).toEqual([
      expect.stringContaining('Peso'),
      expect.stringContaining('Medidas'),
      expect.stringContaining('Gordura Corporal'),
      expect.stringContaining('Avaliações Físicas'),
    ]);
    // O mapa fica dentro do Corpo; não há atalho para uma tela só do mapa.
    expect(panel.querySelector('app-body-map-panel h2')?.textContent).toContain('Mapa do Corpo');
    expect(panel.querySelector('a[href="/treino/exercicios/mapa"]')).toBeNull();
    expect(panel.querySelector('button.ui-btn.block')?.textContent).toContain('Registrar Peso');
  });

  it('puts the weighing button inside the weight card, before the chart', async () => {
    const { el } = await open([['2025-10-09', 82.4]]);
    const card = el.querySelector('.weight-card')!;
    const button = card.querySelector('.ui-btn.primary');
    const chart = card.querySelector('app-progress-line-chart')!;

    expect(button?.textContent).toContain('Registrar Peso');
    expect(button!.compareDocumentPosition(chart)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('counts a single day in the singular and lists the period from the newest weighing', async () => {
    const { el } = await open([
      ['2025-10-08', 83],
      ['2025-10-09', 82.4],
    ]);

    expect(el.querySelector('.weight-meta strong')?.textContent).toMatch(/· 1 dia$/);
    const days = Array.from(el.querySelectorAll('.fold .entry strong')).map((node) =>
      node.textContent?.replace(/\s/g, ' ').trim(),
    );
    expect(days).toEqual(['82,4 kg', '83,0 kg']);
  });

  it('deixa o texto visível como nome acessível dos cartões de sinal', async () => {
    const { el } = await open();
    const cards = Array.from(el.querySelectorAll<HTMLButtonElement>('.signal-card'));

    // Um aria-label que não contém o texto visível quebra o acesso por voz (regra label-content-name-mismatch do axe).
    expect(cards).toHaveLength(2);
    for (const card of cards) expect(card.hasAttribute('aria-label')).toBe(false);
  });

  it('abre registros e fotos pelo painel e anima apenas quando o movimento é permitido', async () => {
    const { fixture, el } = await open();
    const tabs = Array.from(el.querySelectorAll<HTMLButtonElement>('.tabs button'));
    const content = el.querySelector<HTMLElement>('.section-content')!;

    tabs[1].click();
    fixture.detectChanges();
    expect(tabs[1].getAttribute('aria-pressed')).toBe('true');
    expect(content.textContent).toContain('Perfil');
    expect(content.classList.contains('forward')).toBe(true);

    content.dispatchEvent(new Event('animationend'));
    fixture.detectChanges();
    expect(content.classList.contains('forward')).toBe(false);

    tabs[2].click();
    fixture.detectChanges();
    expect(tabs[2].getAttribute('aria-pressed')).toBe('true');
    expect(content.textContent).toContain('Fotos de Progresso');
  });

  it('dates a new weighing on the new day when the app is resumed after midnight', async () => {
    const { fixture, el, kit } = await open();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    try {
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      kit.runtime.advance(86_400_000);
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      fixture.detectChanges();

      Array.from(el.querySelectorAll<HTMLButtonElement>('button.ui-btn.block'))
        .find((button) => button.textContent?.trim() === 'Registrar Peso')!
        .click();
      fixture.detectChanges();
      await fixture.whenStable();

      const day = el.querySelector<HTMLInputElement>('app-weight-sheet input[type="date"]')!;
      expect(day.value).toBe('2025-10-10');
      expect(day.max).toBe('2025-10-10');
    } finally {
      visibility.mockRestore();
    }
  });

  it('troca de visão sem animação quando o movimento reduzido é solicitado', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { fixture, el } = await open();
    const tabs = el.querySelectorAll<HTMLButtonElement>('.tabs button');
    const content = el.querySelector<HTMLElement>('.section-content')!;

    tabs[1].click();
    fixture.detectChanges();

    expect(content.classList.contains('forward')).toBe(false);
    expect(content.classList.contains('backward')).toBe(false);
  });
});
