import { appendFileSync, mkdirSync } from 'node:fs';
import { Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { QrServerMock, mockIdentityApi, newQrServer } from './identity-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

/** Pasta das capturas e das medidas (fora do repositório); sem a variável, só mede. */
const OUT = process.env['QR_SIZE_OUT'];

const SCREENS = [
  { name: '360x740', width: 360, height: 740 },
  { name: '390x844', width: 390, height: 844 },
  { name: '820x1180', width: 820, height: 1180 },
  { name: '1366x768', width: 1366, height: 768 },
] as const;

type State = 'loading' | 'ready' | 'confirm' | 'refused' | 'error';

interface Measure {
  /** Lado do QR (ou do quadrado que o reserva enquanto carrega), em px. */
  qr: number;
  /** Largura útil do bloco do QR, em px. */
  room: number;
  /** Do fim do texto do link "Esqueci minha senha" até o fio do "ou", em px. */
  above: number;
  /** Do fio do "ou" até a borda de cima do primeiro botão, em px. */
  below: number;
  scrollsY: boolean;
}

async function measure(page: Page): Promise<Measure> {
  return page.evaluate(() => {
    const rect = (el: Element) => el.getBoundingClientRect();
    const forgot = document.querySelector('a.forgot')!;
    const range = document.createRange();
    range.selectNodeContents(forgot);
    const text = range.getBoundingClientRect();
    // Linha inteira do link (altura de linha), não só o desenho das letras.
    const lineHeight = parseFloat(getComputedStyle(forgot).lineHeight) || text.height;
    const textBottom = text.top + text.height / 2 + lineHeight / 2;
    const or = document.querySelector('p.or')!;
    const line = rect(or).top + rect(or).height / 2;
    const first = document.querySelector('.others .ui-btn')!;
    const code =
      document.querySelector('app-qr-code') ?? document.querySelector('app-qr-login .square');
    const stage = document.querySelector('app-qr-login .stage')!;
    const style = getComputedStyle(stage);
    const room = rect(stage).width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return {
      qr: code ? rect(code).width : 0,
      room,
      above: line - textBottom,
      below: rect(first).top - line,
      scrollsY: document.documentElement.scrollHeight > window.innerHeight + 1,
    };
  });
}

async function drive(page: Page, qr: QrServerMock, state: State): Promise<void> {
  const code = page.getByRole('img', { name: 'QR para entrar pelo celular' });
  if (state === 'loading') {
    await page.route('**/auth/qr/start', () => undefined); // nunca responde
    await page.goto('/entrar');
    await expect(page.getByText('Entre com o QR', { exact: true })).toBeVisible();
    return;
  }
  if (state === 'error') {
    await page.route('**/auth/qr/start', (route) => route.fulfill({ status: 500, body: '{}' }));
    await page.goto('/entrar');
    await expect(page.getByText('Não foi possível gerar o QR.')).toBeVisible({ timeout: 30_000 });
    return;
  }
  await page.goto('/entrar');
  await expect(code).toBeVisible();
  if (state === 'confirm') {
    qr.requests[0].status = 'approved';
    qr.requests[0].approver = { role: 'owner' };
    await expect(page.getByRole('button', { name: 'Confirmar Entrada' })).toBeVisible({
      timeout: 15_000,
    });
  }
  if (state === 'refused') {
    qr.requests[0].status = 'denied';
    await expect(page.getByText('Recusado no celular.')).toBeVisible({ timeout: 15_000 });
    await expect(code).toBeVisible();
  }
}

for (const screen of SCREENS) {
  test.describe(`entrar com QR em ${screen.name}`, () => {
    test.use({
      userAgent: WINDOWS_UA,
      viewport: { width: screen.width, height: screen.height },
      isMobile: false,
      hasTouch: false,
    });

    for (const state of ['loading', 'ready', 'confirm', 'refused', 'error'] as State[]) {
      test(`QR grande e o mesmo espaço dos dois lados do "ou" (${state})`, async ({
        page,
        context,
      }) => {
        const qr = newQrServer();
        await mockIdentityApi(context, { qr });
        await drive(page, qr, state);

        const m = await measure(page);
        if (OUT) {
          mkdirSync(OUT, { recursive: true });
        }
        const line = JSON.stringify({ screen: screen.name, state, ...m });
        console.log(`MEASURE ${line}`);
        if (process.env['QR_SIZE_LOG']) appendFileSync(process.env['QR_SIZE_LOG'], `${line}\n`);

        // O QR é grande: cerca de 30% a mais que os 208 px de antes, ou a largura toda do bloco quando ela é menor.
        if (state === 'ready' || state === 'refused' || state === 'loading') {
          expect(m.qr).toBeGreaterThanOrEqual(Math.min(262, m.room) - 1);
          expect(m.qr).toBeLessThanOrEqual(m.room + 1);
        }
        // Mesmo espaço em cima e embaixo do "ou", em todo estado do bloco.
        expect(Math.abs(m.above - m.below)).toBeLessThanOrEqual(1);

        await expectNoHorizontalScroll(page);
        if (screen.name === '1366x768') expect(m.scrollsY).toBe(false);

        if (OUT && state !== 'error' && state !== 'loading') {
          for (const scheme of ['light', 'dark'] as const) {
            await page.emulateMedia({ colorScheme: scheme });
            await screenshot(page, `${OUT}/${screen.name}-${state}-${scheme}.png`, {
              fullPage: true,
            });
          }
        }
      });
    }
  });
}
