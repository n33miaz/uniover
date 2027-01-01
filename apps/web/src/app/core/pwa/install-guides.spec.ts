import app from '../../../../public/instalar/app.json';
import { ANDROID_GUIDE, GUIDES, Guide } from './install-guides';
import { INSTALLER_FILE_PATH } from './installer-file';

const guide = (name: Guide['name']): Guide => GUIDES.find((item) => item.name === name)!;
const stepTexts = (name: Guide['name']) => guide(name).steps?.map((step) => step.text);

/** Every string a guide can put on screen, the optional ones only when present. */
const texts = (item: Guide): string[] =>
  [
    item.lead,
    item.main,
    item.download?.label,
    ...(item.steps ?? []).map((step) => step.text),
    item.note,
    item.action,
    item.shortcut,
  ].filter((text) => text !== undefined);

describe('install guides', () => {
  it('puts phones before computers', () => {
    expect(GUIDES.map((item) => item.name)).toEqual(['Android', 'iPhone', 'Windows', 'Mac']);
  });

  it('introduces the Android app as the one of the phone, not of the computer', () => {
    expect(guide('Android').lead).toContain('celular');
    expect(guide('Android').lead).not.toContain('computador');
  });

  it('hands the invite the same Android guide the page shows', () => {
    expect(guide('Android')).toBe(ANDROID_GUIDE);
  });

  it.each(GUIDES)('$name has an icon and no blank text', (item) => {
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

  it('names the system in the one button of the page, after the label of the invite', () => {
    expect(ANDROID_GUIDE.main).toBe('Baixar o App para Android');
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
    expect(stepTexts('Mac')).toEqual([mac.action, 'No Safari: Arquivo > Adicionar ao Dock']);
    expect(mac.action).toBe('Instalar pelo Chrome ou Edge');
  });
});
