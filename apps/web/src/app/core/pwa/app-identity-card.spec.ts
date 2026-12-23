import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AppIdentityCard } from './app-identity-card';
import { AppIdentityNotice, IdentityNoticePlatform } from './app-identity-notice';

describe('AppIdentityCard', () => {
  let fixture: ComponentFixture<AppIdentityCard>;
  let notice: AppIdentityNotice;

  beforeEach(() => {
    fixture = TestBed.createComponent(AppIdentityCard);
    notice = TestBed.inject(AppIdentityNotice);
  });

  async function show(platform: IdentityNoticePlatform | null): Promise<void> {
    notice.pending.set(platform);
    await fixture.whenStable();
  }

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const card = (): HTMLElement | null => host().querySelector('section');
  const text = (selector: string): string =>
    (host().querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();

  it('renders nothing while there is no pending notice', async () => {
    await show(null);

    expect(card()).toBeNull();
    expect(host().textContent?.trim()).toBe('');
  });

  it('shows the Chrome menu steps on Android', async () => {
    await show('android');

    expect(text('h2')).toBe('O app tem nome e ícone novos');
    expect(text('p')).toContain('menu de três pontos (⋮) do Chrome');
    expect(text('p')).toContain('"Revisar atualização do app"');
    expect(text('p')).not.toContain('iPhone');
    expect(text('button')).toBe('Entendi');
  });

  it('shows the remove and add again steps on iOS', async () => {
    await show('ios');

    expect(text('h2')).toBe('O app tem nome e ícone novos');
    expect(text('p')).toContain('escolha "Remover App"');
    expect(text('p')).toContain('"Adicionar à Tela de Início"');
    expect(text('p')).not.toContain('Chrome');
    expect(text('button')).toBe('Entendi');
  });

  it('names the region after its title', async () => {
    await show('android');

    const labelledBy = card()?.getAttribute('aria-labelledby');
    expect(card()?.getAttribute('role')).toBe('region');
    expect(labelledBy).toBeTruthy();
    expect(host().querySelector('h2')?.id).toBe(labelledBy);
  });

  for (const platform of ['android', 'ios'] as const) {
    it(`dismisses the ${platform} notice and removes the card`, async () => {
      const dismiss = vi.spyOn(notice, 'dismiss');
      await show(platform);

      host().querySelector('button')!.click();
      await fixture.whenStable();

      expect(dismiss).toHaveBeenCalledOnce();
      expect(notice.pending()).toBeNull();
      expect(card()).toBeNull();
    });
  }
});
