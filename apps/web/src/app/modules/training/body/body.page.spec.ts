import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { eventually, setupScreen } from '../shell/screen-test-kit';
import { setupTraining } from '../data/sync/training-test-kit';
import { BodyRepository } from '../data/body/body-repository';
import { ProfileRepository } from '../data/body/profile-repository';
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
    const labels = Array.from(panel.querySelectorAll('.weight-card, .signal')).map((element) =>
      element.textContent?.replace(/\s+/g, ' ').trim(),
    );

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

  it('puts the weighing button with the present weight, before the chart', async () => {
    const { el } = await open([['2025-10-09', 82.4]]);
    const card = el.querySelector('.weight-card')!;
    const button = card.querySelector('.ui-btn.primary');
    const chart = el.querySelector('.chart-card app-progress-line-chart')!;

    expect(button?.textContent).toContain('Registrar Peso');
    expect(button!.compareDocumentPosition(chart)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('counts a single day in the singular and lists the period from the newest weighing', async () => {
    const { el } = await open([
      ['2025-10-08', 83],
      ['2025-10-09', 82.4],
    ]);

    expect(el.querySelector('.weight-meta strong')?.textContent).toMatch(/· 1 dia$/);
    const days = Array.from(el.querySelectorAll('.training-fold .entry strong')).map((node) =>
      node.textContent?.replace(/\s/g, ' ').trim(),
    );
    expect(days).toEqual(['82,4 kg', '83,0 kg']);
  });

  it('deixa o texto visível como nome acessível dos linhas de sinal', async () => {
    const { el } = await open();
    const cards = Array.from(el.querySelectorAll<HTMLButtonElement>('button.signal'));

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

describe('BodyPage with a profile that could not be read', () => {
  const PROFILE = {
    heightCm: 180,
    birthDate: '1995-06-15',
    sex: 'female',
    activityFactor: 1.2,
  } as const;
  const READ_ERROR = 'Não foi possível ler seus dados do Corpo neste aparelho.';

  async function open(failFirstRead: boolean) {
    await setupScreen();
    const profiles = TestBed.inject(ProfileRepository);
    await profiles.save(PROFILE);
    const stored = await profiles.get();
    const read = vi.spyOn(profiles, 'get');
    if (failFirstRead) read.mockRejectedValueOnce(new Error('synthetic'));
    const fixture = TestBed.createComponent(BodyPage);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    await eventually(fixture, () => expect(el.querySelector('app-body-skeleton')).toBeNull());
    const button = (label: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
        (node) => node.textContent?.trim() === label,
      );
    button('Registros')!.click();
    fixture.detectChanges();
    const type = (selector: string, value: string) => {
      const input = el.querySelector<HTMLInputElement>(`app-body-profile-sheet ${selector}`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    return { fixture, el, profiles, stored, read, button, type };
  }

  it('keeps the stored profile when it could not be read', async () => {
    const { fixture, el, profiles, stored, button, type } = await open(true);

    // The person fills in whatever profile form the screen offers and saves it.
    if (button('Preencher Perfil')) {
      button('Preencher Perfil')!.click();
      fixture.detectChanges();
      type('input[inputmode="decimal"]', '165');
      type('input[type="date"]', '1990-01-01');
      button('Salvar Perfil')!.click();
      await eventually(fixture, () =>
        expect(el.querySelector('app-body-profile-sheet')).toBeNull(),
      );
    }

    expect(await profiles.get()).toEqual(stored);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(READ_ERROR);
  });

  it('shows the profile on a new try after the read failed', async () => {
    const { fixture, el, button } = await open(true);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(READ_ERROR);

    button('Tentar de Novo')!.click();

    await eventually(fixture, () => expect(el.textContent).toContain('180 cm'));
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('holds the save of an open profile sheet until a failed read works again', async () => {
    const { fixture, el, profiles, read, button, type } = await open(false);
    // The section of a filled profile starts closed.
    Array.from(el.querySelectorAll<HTMLButtonElement>('app-body-section .toggle'))
      .find((node) => node.textContent?.includes('Perfil'))!
      .click();
    fixture.detectChanges();
    button('Editar Perfil')!.click();
    fixture.detectChanges();
    type('input[inputmode="decimal"]', '181');

    // Another write makes the screen read again, and this read fails.
    read.mockRejectedValueOnce(new Error('synthetic'));
    await TestBed.inject(BodyRepository).saveEntry({ measuredOn: '2025-10-09', weightKg: 80 });
    const sheet = () => el.querySelector('app-body-profile-sheet')!;
    await eventually(fixture, () =>
      expect(sheet().querySelector('[role="alert"]')?.textContent).toContain(READ_ERROR),
    );
    expect(button('Salvar Perfil')).toBeUndefined();

    Array.from(sheet().querySelectorAll('button'))
      .find((node) => node.textContent?.trim() === 'Tentar de Novo')!
      .click();
    await eventually(fixture, () => expect(button('Salvar Perfil')).toBeDefined());
    button('Salvar Perfil')!.click();
    await eventually(fixture, () => expect(el.querySelector('app-body-profile-sheet')).toBeNull());

    expect(await profiles.get()).toMatchObject({ ...PROFILE, heightCm: 181 });
  });
});
