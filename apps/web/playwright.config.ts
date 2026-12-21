import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env['E2E_PORT'] ?? 4300);

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results',
  // O catálogo de telas tem configuração própria (`playwright.catalog.config.ts`, `npm run catalog`): fica fora desta execução.
  testIgnore: '**/e2e/catalog/**',
  // O relatório JSON só sai quando a CI informa o arquivo (PLAYWRIGHT_JSON_OUTPUT_NAME); local continua como antes.
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    ...(process.env['PLAYWRIGHT_JSON_OUTPUT_NAME'] ? ([['json']] as const) : []),
  ],
  // Na CI uma segunda tentativa absorve o tropeço de tempo do executor (o teste que só passa na segunda vira "flaky" no
  // relatório, não some). Refazer a esteira inteira por um teste custava mais de 10 minutos.
  retries: process.env['CI'] ? 1 : 0,
  // Na CI cada teste é uma unidade do `--shard`: sem isso o Playwright reparte por arquivo e o spec da TV no WebKit
  // (4 min de testes) deixava uma parte com 9 minutos e as outras com 3. Os mocks são por teste (`context.route`), então
  // a ordem e o trabalhador não importam. Local continua como antes (um arquivo por vez dentro de cada trabalhador).
  fullyParallel: Boolean(process.env['CI']),
  use: { baseURL: `http://localhost:${PORT}`, trace: 'on-first-retry' },
  // Serve o build de produção (o mesmo que a imagem Docker copia para o wwwroot).
  webServer: {
    command: `npm run build && node e2e/server/static-server.mjs ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env['CI'],
    timeout: 180_000,
  },
  projects: [
    {
      name: 'iphone-12',
      use: {
        ...devices['iPhone 12'],
        viewport: { width: 390, height: 664 },
        browserName: 'webkit',
      },
    },
    {
      name: 's23-fe',
      use: {
        ...devices['Pixel 7'],
        viewport: { width: 411, height: 800 },
        browserName: 'chromium',
      },
    },
  ],
});
