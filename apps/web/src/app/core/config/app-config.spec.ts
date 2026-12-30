import { APP_CONFIG } from './app-config';

describe('APP_CONFIG', () => {
  it('uses the expected API and health paths', () => {
    expect(APP_CONFIG.apiBase).toBe('/api');
    expect(APP_CONFIG.healthPath).toBe('/health');
  });

  it('uses same-origin relative paths without trailing slashes', () => {
    const paths = [APP_CONFIG.apiBase, APP_CONFIG.healthPath] as const;

    paths.forEach((path) => {
      expect(path.startsWith('/')).toBe(true);
      expect(path.startsWith('//')).toBe(false);
      expect(path.endsWith('/')).toBe(false);
    });
  });
});
