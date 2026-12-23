import { expect, test } from '../fixtures';

// Android reads this file to open the site's links in the app and to share passkeys with it.
test('the built site serves the Android asset links as JSON', async ({ request }) => {
  const response = await request.get('/.well-known/assetlinks.json', { maxRedirects: 0 });

  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('application/json');
  const statements = (await response.json()) as {
    target: { package_name: string; sha256_cert_fingerprints: string[] };
  }[];
  expect(statements).toHaveLength(1);
  expect(statements[0].target.package_name).toBe('br.uniover.app');
  expect(statements[0].target.sha256_cert_fingerprints).toHaveLength(1);
  expect(statements[0].target.sha256_cert_fingerprints[0]).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});

for (const path of ['/.well-known/unknown.json', '/.well-known/unknown']) {
  test(`${path} is 404, not the app page`, async ({ request }) => {
    const response = await request.get(path, { maxRedirects: 0 });

    expect(response.status()).toBe(404);
    expect(response.headers()['content-type'] ?? '').not.toContain('text/html');
  });
}
