import { BrowserContext, Locator, Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { openTraining, startTraining } from '../training/support/training-pages';

test.use({ serviceWorkers: 'block' });

/** Abre a tela Corpo com a conta ainda sem peso, perfil e medidas. */
async function openBody(context: BrowserContext, page: Page): Promise<void> {
  await startTraining(context, page);
  await openTraining(page, '/treino/corpo');
  await page.getByRole('button', { name: 'Entendi' }).click();
}

async function registerWeight(page: Page, kg: string, day: string): Promise<void> {
  await page.getByRole('button', { name: 'Registrar Peso' }).click();
  const dialog = page.getByRole('dialog', { name: 'Registrar Peso' });
  await dialog.getByLabel('Peso (kg)').fill(kg);
  await dialog.getByLabel('Dia').fill(day);
  await dialog.getByRole('button', { name: 'Salvar' }).click();
}

const openRecords = (page: Page) =>
  page.getByRole('button', { name: 'Registros', exact: true }).click();
const profileSection = (page: Page) => page.locator('app-body-section').nth(1);
const measuresSection = (page: Page) => page.locator('app-body-section').nth(2);

/** Toca num botão de dentro da seção, abrindo a seção antes quando ela está fechada. */
async function clickInSection(section: Locator, name: string): Promise<void> {
  const toggle = section.locator('.toggle');
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await section.getByRole('button', { name }).click();
}

/** Preenche o perfil de um adulto na aba Registros e espera ele aparecer na seção. */
async function fillProfile(page: Page): Promise<void> {
  // Sem perfil a seção já nasce aberta.
  await profileSection(page).getByRole('button', { name: 'Preencher Perfil' }).click();
  const profile = page.getByRole('dialog', { name: 'Seu Perfil' });
  await profile.getByLabel('Altura (cm)').fill('180');
  await profile.getByLabel('Data de nascimento').fill('1995-06-15');
  await profile.getByRole('radio', { name: 'Feminino' }).check();
  await profile.getByRole('radio', { name: 'Masculino' }).check();
  await profile.getByRole('button', { name: /^Fator de Atividade/ }).click();
  await page
    .getByRole('dialog', { name: 'Fator de Atividade' })
    .getByRole('button', { name: '1,90' })
    .click();
  await expect(profile.getByRole('button', { name: /^Fator de Atividade/ })).toContainText('1,90');
  await profile.getByRole('button', { name: 'Salvar Perfil' }).click();
  await expect(profileSection(page).getByRole('button', { name: /Perfil 180 cm/ })).toBeVisible();
}

test('registra o peso e mostra a tendência na segunda pesagem', async ({ page, context }) => {
  await openBody(context, page);
  await expect(page.getByText('Registre seu primeiro peso.')).toBeVisible();

  await registerWeight(page, '82,4', '2026-10-20');
  await expect(page.locator('.weight-card .weight-value')).toHaveText('82,4 kg');

  await registerWeight(page, '81,4', '2026-10-21');
  await expect(page.locator('.weight-card .weight-meta strong')).toContainText('−0,1');
});

test('corrige uma pesagem nos registros', async ({ page, context }) => {
  await openBody(context, page);
  await registerWeight(page, '81,4', '2026-10-21');

  await openRecords(page);
  await page.getByRole('button', { name: /^Editar pesagem de 21\/10\/2026\s*81,4\s+kg/ }).click();
  const edit = page.getByRole('dialog', { name: 'Pesagem de 21/10' });
  await edit.getByLabel('Peso (kg)').fill('81,8');
  await edit.getByRole('button', { name: 'Salvar' }).click();
  await expect(
    page
      .locator('app-body-section')
      .first()
      .getByRole('button', { name: /Peso\s+81,8\s+kg/ }),
  ).toBeVisible();
});

test('com o perfil preenchido, calcula a gordura pela Marinha e guarda as medidas', async ({
  page,
  context,
}) => {
  await openBody(context, page);
  await openRecords(page);
  await fillProfile(page);

  await clickInSection(measuresSection(page), 'Registrar Medidas');
  const measures = page.getByRole('dialog', { name: 'Registrar Medidas e Gordura' });
  await measures.getByLabel('Cintura', { exact: true }).fill('86');
  await measures.getByLabel('Pescoço', { exact: true }).fill('38');
  await measures.getByRole('radio', { name: 'Bioimpedância' }).check();
  await measures.getByRole('radio', { name: 'Informado por você' }).check();
  await measures.getByRole('button', { name: 'Calcular pela Marinha' }).click();
  await expect(measures.getByRole('status')).toContainText('16,9 %');
  await measures.getByRole('button', { name: 'Salvar Medidas' }).click();
  await expect(
    measuresSection(page).getByRole('button', { name: 'Medidas e Gordura Corporal 16,9 %' }),
  ).toBeVisible();
});

test('o perfil de um menor de 18 anos avisa e tira o cálculo pela Marinha', async ({
  page,
  context,
}) => {
  await openBody(context, page);
  await openRecords(page);
  await fillProfile(page);

  await clickInSection(profileSection(page), 'Editar Perfil');
  const editProfile = page.getByRole('dialog', { name: 'Seu Perfil' });
  await editProfile.getByLabel('Data de nascimento').fill('2014-06-15');
  await expect(editProfile.getByRole('status')).toContainText('menores de 18 anos');
  await editProfile.getByRole('button', { name: 'Salvar Perfil' }).click();
  await expect(profileSection(page).getByRole('status')).toContainText('menores de 18 anos');

  await clickInSection(measuresSection(page), 'Registrar Medidas');
  const measures = page.getByRole('dialog', { name: 'Registrar Medidas e Gordura' });
  // A folha precisa estar aberta: sem isso a ausência do botão passaria com a folha fechada.
  await expect(measures).toBeVisible();
  await expect(measures.getByRole('button', { name: 'Calcular pela Marinha' })).toHaveCount(0);
});
