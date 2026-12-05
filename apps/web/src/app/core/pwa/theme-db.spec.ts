import 'fake-indexeddb/auto';
import { getStoredTheme, setStoredTheme } from './theme-db';

describe('theme-db', () => {
  it('retorna null quando nenhum tema foi guardado', async () => {
    expect(await getStoredTheme()).toBeNull();
  });

  it('persiste e lê o tema resolvido', async () => {
    await setStoredTheme('dark');
    expect(await getStoredTheme()).toBe('dark');

    await setStoredTheme('light');
    expect(await getStoredTheme()).toBe('light');
  });
});
