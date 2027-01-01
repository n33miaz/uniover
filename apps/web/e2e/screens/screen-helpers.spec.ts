import { expect, test } from '../fixtures';
import { afterFrames, settle } from './screen-helpers';

// As esperas têm fim próprio: sem ele, o que não anda só aparece como o tempo do teste acabando num `page.evaluate`.

test('a página que não desenha quadros falha dizendo o que esperava', async ({ page }) => {
  await page.setContent('<p>parada</p>');
  await page.evaluate(() => {
    window.requestAnimationFrame = () => 0;
  });
  await expect(afterFrames(page, 2, 1000)).rejects.toThrow('a página não desenhou 2 quadros em 1 s');
});

test('a animação com fim que nunca termina falha com o nome dela', async ({ page }) => {
  await page.setContent(
    '<style>@keyframes presa { to { opacity: 0 } } p { animation: presa 1s paused }</style><p>x</p>',
  );
  await expect(settle(page, 1000)).rejects.toThrow('não terminaram em 1 s: presa (paused)');
});
