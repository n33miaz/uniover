import { expect, test } from '../fixtures';
import { livreView } from './livre-mock';
import { livre, setupTvLivre, tab, button, applyBar, openLivre } from './tv-livre-helpers';

setupTvLivre();

test.describe('Instalação', () => {
  test('quando falta instalar, abre somente o passo de instalação', async ({ page }) => {
    livre.view = livreView({ installed: false });
    await openLivre(page);
    await expect(button(applyBar(page), 'Aplicar na TV')).toHaveCount(0);
    await expect(button(page, 'Instalar')).toBeVisible();
    expect(livre.to('POST', '/apply')).toHaveLength(0);
  });

  test('"Voltar ao Original" fica sempre à vista numa TV compatível, em qualquer estado', async ({
    page,
  }) => {
    for (const state of [
      { installed: false, isHome: false },
      { installed: true, isHome: false },
      { installed: true, isHome: true },
    ]) {
      livre.view = livreView(state);
      await openLivre(page, 'Instalação');
      await expect(button(page, 'Voltar ao Original')).toBeVisible();
      await expect(button(page, 'Voltar ao Original')).toBeEnabled();
    }
  });

  test('segue a ordem segura: instalar, depois usar como tela inicial (com a fábrica ligada por padrão)', async ({
    page,
  }) => {
    livre.view = livreView({ installed: false });
    await openLivre(page, 'Instalação');
    await expect(page.locator('.status')).toContainText('Não');
    await expect(button(page, 'Usar Como Tela Inicial')).toBeDisabled();

    await button(page, 'Instalar').click();
    await expect(page.getByRole('status').filter({ hasText: 'TV Livre instalado.' })).toBeVisible();
    await tab(page, 'Instalação').click();
    await expect(page.locator('.status')).toContainText('Versão 0.1.0');
    await expect(button(page, 'Usar Como Tela Inicial')).toBeEnabled();

    // A opção de desativar a tela inicial de fábrica começa desligada.
    const factory = page.getByRole('switch', { name: 'Desativar a Tela Inicial de Fábrica' });
    await expect(factory).not.toBeChecked();
    await button(page, 'Usar Como Tela Inicial').click();
    await expect(
      page.getByRole('status').filter({ hasText: 'TV Livre é a tela inicial.' }),
    ).toBeVisible();
    expect(livre.to('POST', '/set-home')[0].body).toEqual({ disableFactory: false });
    await expect(button(page, 'Usar Como Tela Inicial')).toBeDisabled();
  });

  test('desativar a tela inicial de fábrica só acontece quando a pessoa liga a opção', async ({
    page,
  }) => {
    livre.view = livreView({ installed: true, version: '0.1.0' });
    await openLivre(page, 'Instalação');
    await page.getByRole('switch', { name: 'Desativar a Tela Inicial de Fábrica' }).check();
    await button(page, 'Usar Como Tela Inicial').click();
    await expect(
      page.getByRole('status').filter({ hasText: 'TV Livre é a tela inicial.' }),
    ).toBeVisible();
    expect(livre.to('POST', '/set-home')[0].body).toEqual({ disableFactory: true });
  });

  test('pede confirmação antes de voltar ao original, e só então manda', async ({ page }) => {
    livre.view = livreView({ installed: true, isHome: true, version: '0.1.0' });
    await openLivre(page, 'Instalação');
    await button(page, 'Voltar ao Original').click();
    await expect(
      page.getByText('Voltar à tela de fábrica e desinstalar o TV Livre?'),
    ).toBeVisible();
    // O foco vai para o lado seguro.
    await expect(button(page, 'Cancelar')).toBeFocused();
    expect(livre.to('POST', '/restore')).toHaveLength(0);

    await button(page, 'Cancelar').click();
    expect(livre.to('POST', '/restore')).toHaveLength(0);
    await expect(button(page, 'Voltar ao Original')).toBeFocused();

    await button(page, 'Voltar ao Original').click();
    await button(page, 'Voltar ao Original').click();
    await expect(
      page.getByRole('status').filter({ hasText: 'A TV voltou ao original.' }),
    ).toBeVisible();
    expect(livre.to('POST', '/restore')).toHaveLength(1);
    expect(livre.to('POST', '/restore')[0].body).toEqual({ uninstall: true });
    await expect(page.locator('.status')).toContainText('Não');
    await expect(button(page, 'Voltar ao Original')).toBeVisible();
  });

  test('Atualizar, e não Instalar, com uma versão já na TV', async ({ page }) => {
    await openLivre(page, 'Instalação');
    await expect(button(page, 'Instalar')).toHaveCount(0);
    await expect(button(page, 'Atualizar')).toBeVisible();
    await button(page, 'Atualizar').click();
    expect(livre.to('POST', '/install')).toHaveLength(1);
  });

  test('Verificar pede o estado de agora ao agente', async ({ page }) => {
    await openLivre(page, 'Instalação');
    livre.view = livreView({ installed: true, isHome: true, version: '0.2.0' });
    await button(page, 'Verificar').click();
    await expect(page.locator('.status')).toContainText('Versão 0.2.0');
    expect(livre.to('POST', '/refresh')).toHaveLength(1);
  });
});
