import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { openTraining, startTraining } from './support/training-pages';

test.use({ serviceWorkers: 'block', timezoneId: 'America/Sao_Paulo', locale: 'pt-BR' });

test('leva à tela Corpo as medidas novas com lado, sem inventar e sem promover o que não vale', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  // A avaliação entra por arquivo: digitar sete medidas no editor gastava quase todo o prazo do teste no WebKit.
  await openTraining(page, '/treino/corpo/avaliacoes/importar');
  // "00" é preenchimento do relatório, e a dobra sem unidade em milímetros não é inequívoca: nenhuma das duas vira medida.
  const measurements = [
    ['chest', '98', 'cm'],
    ['arm-contracted', '35', 'cm', 'right'],
    ['arm-contracted', '33,5', 'cm', 'left'],
    ['forearm', '28', 'cm', 'right'],
    ['calf', '00', 'cm', 'left'],
    ['skinfold-chest', '8', 'cm'],
    ['skinfold-abdominal', '15', 'mm'],
  ].map(([type, reportedValue, unit, side]) => ({
    type,
    reportedValue,
    unit,
    side,
    kind: 'measured',
    method: 'fita',
  }));
  await page.locator('#assessment-file').setInputFiles({
    name: 'avaliacao-exportada.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        exportType: 'physical-assessment',
        assessment: { assessedOn: '2026-04-05', origin: 'Clínica sintética', measurements },
      }),
    ),
  });
  await page.getByRole('button', { name: 'Selecionar Tudo' }).click();
  await page.getByRole('button', { name: 'Confirmar Campos Selecionados' }).click();
  await expect(page).toHaveURL(/\/treino\/corpo\/avaliacoes\/[0-9a-f-]{36}$/);

  await page.getByRole('button', { name: /Levar Medidas ao Corpo/ }).click();
  const choices = page.locator('.transfer-option input[type="checkbox"]');
  // Tórax, braço D, braço E, antebraço D e a dobra abdominal em mm; a panturrilha "00" e a dobra em cm ficam de fora.
  await expect(choices).toHaveCount(5);
  for (const choice of await choices.all()) {
    await expect(choice).not.toBeChecked();
    await choice.check();
  }
  await page.getByRole('button', { name: 'Registrar Campos Selecionados' }).click();
  await expect(
    page.getByText('Os campos selecionados foram registrados no Corpo', { exact: false }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);

  await openTraining(page, '/treino/corpo');
  await page.getByRole('button', { name: 'Entendi' }).click();
  const map = page.locator('app-body-map-panel');
  await expect(map.locator('.region', { hasText: /^\s*Braços/ })).toHaveAccessibleName(
    /direito 35,0\s+cm, esquerdo 33,5\s+cm, direito maior em 1,5\s+cm/,
  );
  // Antebraço só do lado direito: a linha pede o outro lado em vez de inventar uma diferença.
  await expect(map.locator('.region', { hasText: /^\s*Antebraços/ })).toHaveAccessibleName(
    /Registre os dois lados/,
  );
  // A panturrilha rejeitada não criou medida nenhuma.
  await expect(map.locator('.region', { hasText: /^\s*Panturrilhas/ })).toContainText('Sem medida');

  await page.getByRole('button', { name: 'Registros', exact: true }).click();
  await page.locator('app-body-section').nth(2).getByRole('button').first().click();
  const list = page.locator('.measure-list');
  await expect(list.getByText('Tórax', { exact: true })).toBeVisible();
  await expect(list.getByText('Braço D', { exact: true })).toBeVisible();
  await expect(list.getByText('Dobra Abdominal', { exact: true })).toBeVisible();
  await expect(list.getByText('Panturrilha E', { exact: true })).toHaveCount(0);
  await expect(list.getByText('Dobra Peitoral', { exact: true })).toHaveCount(0);
});

test('mostra a prévia e a contagem antes de importar uma avaliação', async ({ page, context }) => {
  await startTraining(context, page);
  await openTraining(page, '/treino/corpo/avaliacoes/importar');
  const exported = {
    exportType: 'physical-assessment',
    assessment: {
      assessedOn: '2026-04-05',
      origin: 'Clínica sintética',
      measurements: [
        {
          type: 'chest',
          reportedValue: 98,
          unit: 'cm',
          kind: 'measured',
        },
        {
          type: 'calf',
          reportedValue: 39,
          unit: 'cm',
          kind: 'measured',
          side: 'right',
        },
      ],
    },
  };
  await page.locator('#assessment-file').setInputFiles({
    name: 'avaliacao-exportada.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(exported)),
  });

  await expect(page.getByText('Prévia carregada', { exact: false })).toBeVisible();
  await expect(page.locator('.preview-count')).toContainText('4 dados reconhecidos');
  await expect(page.locator('.preview-count')).toContainText('3 para revisar');
  await expect(page.locator('.candidate')).toHaveCount(4);
});
