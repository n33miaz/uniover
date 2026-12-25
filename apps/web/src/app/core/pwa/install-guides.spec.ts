import app from '../../../../public/instalar/app.json';
import { ANDROID_GUIDE, GROUPS, Guide } from './install-guides';
import { INSTALLER_FILE_PATH } from './installer-file';

const guides: readonly Guide[] = GROUPS.flatMap((group) => group.guides);
const guide = (name: Guide['name']): Guide => guides.find((item) => item.name === name)!;
const stepTexts = (name: Guide['name']) => guide(name).steps?.map((step) => step.text);

/** Every string a guide can put on screen, the optional ones only when present. */
const texts = (item: Guide): string[] =>
  [
    item.lead,
    item.download?.label,
    ...(item.steps ?? []).map((step) => step.text),
    item.note,
    item.action,
    ...(item.ways ?? []),
    item.shortcut,
  ].filter((text) => text !== undefined);

describe('install guides', () => {
  it('keeps phones apart from computers, in page order', () => {
    expect(GROUPS.map((group) => [group.label, group.guides.map((item) => item.name)])).toEqual([
      ['Celular', ['Android', 'iPhone']],
      ['Computador', ['Windows', 'Mac']],
    ]);
  });

  it('hands the invite the same Android guide the page shows', () => {
    expect(guide('Android')).toBe(ANDROID_GUIDE);
  });

  it.each(guides)('$name has an icon and no blank text', (item) => {
    expect(item.icon.trim()).not.toBe('');
    expect(texts(item).length).toBeGreaterThan(0);
    for (const text of texts(item)) expect(text.trim()).not.toBe('');
    for (const step of item.steps ?? []) expect(step.icon.trim()).not.toBe('');
  });

  it('downloads the published Android file from the site itself', () => {
    expect(ANDROID_GUIDE.download).toEqual({ label: 'Baixar o app', ...app.android });
    expect(ANDROID_GUIDE.download.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ANDROID_GUIDE.download.url.endsWith(`/${ANDROID_GUIDE.download.file}`)).toBe(true);
    expect(INSTALLER_FILE_PATH.test(ANDROID_GUIDE.download.url)).toBe(true);
  });

  it('orders the Android steps: open, allow, install', () => {
    expect(stepTexts('Android')).toEqual([
      'Abra o arquivo baixado',
      'O Android pede para liberar instalações por este navegador: permita para ele',
      'Toque em Instalar',
    ]);
  });

  it('offers a shortcut on Android to whoever will not download', () => {
    expect(ANDROID_GUIDE.action).toBe('Criar um atalho');
    expect(ANDROID_GUIDE.shortcut).toContain('Crie um atalho');
  });

  it('orders the iPhone steps and offers neither a file nor an install button', () => {
    expect(stepTexts('iPhone')).toEqual([
      'Toque em Compartilhar',
      'Escolha Adicionar à Tela de Início',
      'Toque em Adicionar',
    ]);
    expect(guide('iPhone').download).toBeUndefined();
    expect(guide('iPhone').action).toBeUndefined();
  });

  it('sends Windows to the connect page for its program', () => {
    expect(guide('Windows').download).toEqual({
      label: 'Baixar para Windows',
      route: '/conectar',
    });
    expect(guide('Windows').steps).toBeUndefined();
  });

  it('installs on the Mac through the browser, Chrome or Edge first', () => {
    const mac = guide('Mac');

    expect(mac.download).toBeUndefined();
    expect(mac.ways).toEqual([mac.action, 'No Safari: Arquivo > Adicionar ao Dock.']);
    expect(mac.action).toBe('Instalar pelo Chrome ou Edge');
  });
});
