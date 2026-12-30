import { REINSTALL_PARAM, REINSTALL_PATH } from './reinstall-link';

describe('reinstall link constants', () => {
  it('uses the expected query parameter name', () => {
    expect(REINSTALL_PARAM).toBe('trocar');
  });

  it('points to the install route with the replacement parameter present', () => {
    const url = new URL(REINSTALL_PATH, 'https://app.example');

    expect(REINSTALL_PATH).toBe('/instalar?trocar');
    expect(url.pathname).toBe('/instalar');
    expect(url.searchParams.has(REINSTALL_PARAM)).toBe(true);
  });

  it('keeps the parameter value empty when the link is parsed', () => {
    const url = new URL(REINSTALL_PATH, 'https://app.example');

    expect(url.searchParams.get(REINSTALL_PARAM)).toBe('');
  });
});
