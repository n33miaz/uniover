import { mockIdentityApi } from './auth/identity-mock';
import { expect, test } from './fixtures';
import { mockAuditApi } from './settings/audit-mock';
import { installFakeEventSource, mockTvApi } from './tv/tv-mock';

test.use({
  serviceWorkers: 'block',
  userAgent:
    'Mozilla/5.0 (Linux; Android 14; SM-S711B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 UniOverApp/1.0.0',
});

interface SavedFile {
  name: string;
  mimeType: string;
  base64: string;
}

test('the audit export goes to the app inside the shell', async ({ context, page }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app shell is an Android WebView');
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await mockTvApi(context, identity);
  const audit = await mockAuditApi(context, identity);
  audit.items = [
    {
      id: '00000000-0000-4000-8000-0000000000e1',
      module: 'identity',
      action: 'login_succeeded',
      outcome: 'success',
      occurredAt: new Date().toISOString(),
      actor: { id: 'u1', displayName: 'Dono da Casa' },
      target: null,
      targetAccount: null,
      detail: null,
      ip: null,
      userAgent: null,
    },
  ];
  await installFakeEventSource(page);
  const saved: SavedFile[] = [];
  await page.exposeFunction('recordSave', (file: SavedFile) => void saved.push(file));
  await page.addInitScript(() => {
    const host = window as unknown as {
      Capacitor: unknown;
      recordSave: (file: unknown) => Promise<void>;
    };
    host.Capacitor = { Plugins: { UniOverFiles: { save: (file: unknown) => host.recordSave(file) } } };
  });
  let browserDownloads = 0;
  page.on('download', () => browserDownloads++);

  await page.goto('/ajustes/auditoria');
  await page.getByRole('button', { name: 'Exportar CSV' }).click();

  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0].name).toMatch(/\.csv$/);
  expect(saved[0].mimeType).toContain('text/csv');
  expect(Buffer.from(saved[0].base64, 'base64').length).toBeGreaterThan(0);
  expect(browserDownloads).toBe(0);
});
