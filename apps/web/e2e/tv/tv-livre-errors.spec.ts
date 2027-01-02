import { expect, test } from '../fixtures';
import { livreView } from './livre-mock';
import { livre, setupTvLivre, tabs, button, applyBar, openLivre } from './tv-livre-helpers';

setupTvLivre();

test.describe('erros', () => {
  test('o código do agente vira uma frase curta, e a saída continua à vista', async ({ page }) => {
    livre.failures['/install'] = {
      status: 502,
      kind: 'command-failed',
      agentError: 'signature_mismatch',
    };
    await openLivre(page, 'Instalação');
    await button(page, 'Atualizar').click();
    const alert = page.getByRole('alert');
    await expect(alert).toContainText(
      'A versão instalada tem outra assinatura. Volte ao original e instale de novo.',
    );
    await expect(alert).not.toContainText('signature_mismatch');
    await expect(button(page, 'Voltar ao Original')).toBeEnabled();
  });

  test('Atualizar que não abre na TV diz a causa real', async ({ page }) => {
    livre.failures['/install'] = {
      status: 502,
      kind: 'command-failed',
      agentError: 'launcher_not_running',
    };
    await openLivre(page, 'Instalação');
    await button(page, 'Atualizar').click();
    await expect(page.getByRole('alert')).toHaveText('O TV Livre não abriu na TV.');
  });

  test('guardou mas a TV não aplicou: diz que ficou salvo', async ({ page }) => {
    livre.failures['/apply'] = { status: 502, kind: 'command-failed', agentError: 'push_failed' };
    await openLivre(page);
    await page.getByRole('switch', { name: 'Mostrar Música na Home' }).check();
    await button(applyBar(page), 'Aplicar na TV').click();
    await expect(applyBar(page).getByRole('alert')).toHaveText(
      'Salvo, mas a TV não aplicou. Não deu para enviar os arquivos à TV.',
    );
    expect(livre.to('PUT', '/config')).toHaveLength(1);
    await expect(button(applyBar(page), 'Aplicar na TV')).toBeEnabled();
    // Guardado e sem aplicar: sobra tentar de novo, não descartar.
    await expect(button(applyBar(page), 'Descartar')).toHaveCount(0);
  });

  test('a recusa sem a palavra do PC pede a atualização do computador', async ({ page }) => {
    livre.failures['/install'] = { status: 409, kind: 'tv-livre-unsupported' };
    await openLivre(page, 'Instalação');
    await button(page, 'Atualizar').click();
    await expect(page.getByRole('alert')).toHaveText(
      'O computador que controla a TV precisa de uma atualização para fazer isso.',
    );
  });

  test('a TV que o PC diz não suportar vira "não é compatível"', async ({ page }) => {
    livre.failures['/install'] = {
      status: 409,
      kind: 'tv-livre-unsupported',
      agentError: 'unsupported',
    };
    await openLivre(page, 'Instalação');
    await button(page, 'Atualizar').click();
    await expect(page.getByRole('alert')).toHaveText('Esta TV não é compatível com o TV Livre.');
  });

  test('uma TV incompatível mostra só o motivo, sem nada para mexer', async ({ page }) => {
    livre.view = livreView({ supported: false });
    await openLivre(page);
    await expect(page.getByText('Esta TV não é compatível com o TV Livre.')).toBeVisible();
    await expect(button(page, 'Aplicar na TV')).toHaveCount(0);
    await expect(button(page, 'Voltar ao Original')).toHaveCount(0);
    await expect(button(page, 'Instalar')).toHaveCount(0);
  });

  test('reconfere sozinha uma incompatibilidade temporária e libera a instalação', async ({
    page,
  }) => {
    await page.clock.install();
    livre.view = livreView({ supported: false, installed: false });
    await openLivre(page);
    await expect(page.getByText('Esta TV não é compatível com o TV Livre.')).toBeVisible();
    livre.view = livreView({ supported: true, installed: false });
    await page.clock.fastForward(15_000);
    await expect(page.getByText('Esta TV não é compatível com o TV Livre.')).toHaveCount(0);
    await expect(button(page, 'Instalar')).toBeVisible();
    expect(livre.to('POST', '/refresh')).toHaveLength(1);
  });

  test('o agente fora do ar desliga as ações, mas "Voltar ao Original" segue à vista', async ({
    page,
  }) => {
    livre.view = livreView({ available: false });
    await openLivre(page);
    await expect(page.getByText('O computador que controla a TV está desligado.')).toBeVisible();
    await expect(button(applyBar(page), 'Aplicar na TV')).toHaveCount(0);
    await expect(button(page, 'Voltar ao Original')).toBeVisible();
    await expect(button(page, 'Voltar ao Original')).toBeDisabled();
    await expect(button(page, 'Instalar')).toBeDisabled();
    livre.view = livreView({ available: true });
    await button(page, 'Tentar de Novo').click();
    await expect(button(page, 'Instalar')).toBeEnabled();
  });

  test('a primeira leitura que falha mostra uma frase e "Tentar de Novo"', async ({ page }) => {
    livre.failures['/'] = { status: 503, kind: 'agent-offline' };
    await page.goto('/tv/livre');
    await expect(page.getByRole('alert')).toContainText('O PC está desligado ou sem internet');
    delete livre.failures['/'];
    await button(page, 'Tentar de Novo').click();
    await expect(tabs(page)).toBeVisible();
  });
});
