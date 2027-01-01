import { expect, test } from '../fixtures';
import { jpegSize, livreView } from './livre-mock';
import { livre, setupTvLivre, button, preview, applyBar, openLivre } from './tv-livre-helpers';

setupTvLivre();

test.describe('Fundo', () => {
  test('troca as cores do degradê pela combinação pronta e pelo seletor de cor, e aplica', async ({
    page,
  }) => {
    await openLivre(page, 'Fundo');
    const stage = preview(page).locator('.stage');
    const background = () => stage.evaluate((el) => getComputedStyle(el).backgroundImage);
    expect(await background()).toContain('rgb(27, 36, 64)');

    await page.getByRole('button', { name: 'Cores Oceano' }).click();
    await expect(page.getByRole('button', { name: 'Cores Oceano' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(await background()).toContain('rgb(15, 43, 70)');
    expect(await background()).toContain('rgb(31, 111, 139)');

    await page.getByLabel('Cor Final').fill('#aa0000');
    await expect.poll(background).toContain('rgb(170, 0, 0)');
    // A cor escolhida à mão não é mais nenhuma das combinações prontas.
    await expect(page.locator('.preset[aria-pressed="true"]')).toHaveCount(0);

    await button(applyBar(page), 'Aplicar na TV').click();
    await expect(applyBar(page).getByRole('status')).toHaveText('Aplicado na TV.');
    expect(livre.to('PUT', '/config')[0].body).toMatchObject({
      wallpaper: { type: 'gradient', colors: ['#0f2b46', '#aa0000'], angle: 315 },
    });
  });

  test('reduz a foto no navegador para caber em 1920x1080 e 400 KB, envia e permite remover', async ({
    page,
  }) => {
    // Guarda o que a página envia: o WebKit não mostra ao Playwright o corpo binário de um Blob.
    await page.addInitScript(() => {
      const real = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (init?.method === 'PUT' && String(input).includes('/tv/livre/photo')) {
          const body = init.body as Blob;
          const bytes = new Uint8Array(await body.arrayBuffer());
          let binary = '';
          for (const byte of bytes) binary += String.fromCharCode(byte);
          (window as unknown as Record<string, unknown>)['__sentPhoto'] = btoa(binary);
        }
        return real(input, init);
      };
    });
    await openLivre(page, 'Fundo');
    await page.locator('label.kind', { hasText: 'Foto' }).click();
    await expect(page.getByText('Sem foto, o fundo fica em degradê.')).toBeVisible();

    // Uma foto grande de verdade (3000x2000, com ruído para o JPEG não sair pequeno), feita no próprio navegador.
    const jpeg = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 3000;
      canvas.height = 2000;
      const context = canvas.getContext('2d')!;
      const image = context.createImageData(3000, 2000);
      for (let i = 0; i < image.data.length; i += 4) {
        const noise = ((i * 2654435761) >>> 24) & 63;
        image.data[i] = ((i >> 12) & 255) ^ noise;
        image.data[i + 1] = (noise * 4) & 255;
        image.data[i + 2] = (i >> 14) & 255;
        image.data[i + 3] = 255;
      }
      context.putImageData(image, 0, 0);
      return canvas.toDataURL('image/jpeg', 0.95).split(',')[1];
    });
    await page.locator('input[type="file"]').setInputFiles({
      name: 'foto.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(jpeg, 'base64'),
    });

    await expect(applyBar(page).getByRole('status')).toHaveText('Foto salva.');
    const sent = livre.to('PUT', '/photo');
    expect(sent).toHaveLength(1);
    expect(sent[0].contentType).toBe('image/jpeg');
    const bytes = Buffer.from(
      await page.evaluate(() => (window as unknown as Record<string, string>)['__sentPhoto']),
      'base64',
    );
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xff, 0xd8, 0xff]);
    expect(bytes.length).toBeLessThanOrEqual(400_000);
    const size = jpegSize(bytes)!;
    expect(size.width).toBeLessThanOrEqual(1920);
    expect(size.height).toBeLessThanOrEqual(1080);
    // A proporção 3:2 se mantém.
    expect(size.width / size.height).toBeCloseTo(1.5, 1);

    // A foto vira o fundo da pré-visualização, e o escurecimento aparece.
    await expect(preview(page).locator('img.photo')).toBeVisible();
    const dim = page.getByRole('slider');
    await dim.fill('40');
    await expect(preview(page).locator('.dim')).toHaveCSS('opacity', '0.4');

    await button(applyBar(page), 'Aplicar na TV').click();
    await expect(applyBar(page).getByRole('status')).toHaveText('Aplicado na TV.');
    expect(livre.to('PUT', '/config')[0].body).toMatchObject({
      wallpaper: { type: 'photo', dim: 0.4 },
    });

    await button(page, 'Remover Foto').click();
    await expect(applyBar(page).getByRole('status')).toHaveText('Foto removida.');
    expect(livre.to('DELETE', '/photo')).toHaveLength(1);
    await expect(preview(page).locator('img.photo')).toHaveCount(0);
  });

  test('mostra a foto guardada ao abrir, vinda do servidor', async ({ page }) => {
    // Um JPEG mínimo e válido: o navegador só precisa aceitá-lo como imagem.
    livre.photo = Buffer.from(
      '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
      'base64',
    );
    livre.view = livreView({
      installed: true,
      hasPhoto: true,
      config: {
        ...(livreView()['config'] as object),
        wallpaper: { type: 'photo', colors: ['#1b2440', '#3a2d5c'], angle: 315, dim: 0.25 },
      },
    });
    await openLivre(page, 'Fundo');
    await expect(preview(page).locator('img.photo')).toBeAttached();
    await expect(button(page, 'Remover Foto')).toBeVisible();
    expect(livre.to('GET', '/photo')).toHaveLength(1);
  });
});
