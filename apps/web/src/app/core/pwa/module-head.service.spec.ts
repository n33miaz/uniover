import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, Routes, provideRouter } from '@angular/router';
import identity from '../../../../public/app-identity.json';
import { ModuleHeadService, moduleScopeOf, tabIconOf } from './module-head.service';

@Component({ template: '' })
class Blank {}

const ROUTES: Routes = [
  { path: '', component: Blank },
  { path: 'tv', component: Blank },
  { path: 'treino', component: Blank },
  { path: 'pc', component: Blank },
  { path: 'pcx', component: Blank },
  { path: 'compras', component: Blank },
  { path: 'convite', component: Blank },
  { path: 'entrar', component: Blank },
  { path: 'atalho-da-tv', redirectTo: 'tv' },
  { path: '**', redirectTo: '' },
];

/** O que o `<head>` tem, em listas: uma duplicata aparece como um segundo item. */
function head() {
  const attrs = (selector: string, attr: string) =>
    Array.from(document.head.querySelectorAll(selector)).map((element) =>
      element.getAttribute(attr),
    );
  return {
    manifest: attrs('link[rel="manifest"]', 'href'),
    touchIcon: attrs('link[rel="apple-touch-icon"]', 'href'),
    title: document.title,
    appTitle: attrs('meta[name="apple-mobile-web-app-title"]', 'content'),
  };
}

/** Metas theme-color do head. */
function themeColorHead() {
  const metas = document.head.querySelectorAll('meta[name="theme-color"]');
  return {
    content: Array.from(metas).map((m) => m.getAttribute('content')),
    media: Array.from(metas).map((m) => m.getAttribute('media')),
  };
}

/** Os dois ícones da aba, como o index.html os declara (o servidor não os troca). */
function seedTabIcons() {
  for (const [type, href] of [
    ['image/svg+xml', 'favicon.svg'],
    ['image/png', 'favicon-32.png'],
  ]) {
    const link = document.createElement('link');
    link.setAttribute('rel', 'icon');
    link.setAttribute('type', type);
    link.setAttribute('href', href);
    document.head.appendChild(link);
  }
}

function tabIcons() {
  return Array.from(document.head.querySelectorAll('link[rel="icon"]')).map((link) =>
    link.getAttribute('href'),
  );
}

// O ícone da tela de início leva a versão do conteúdo (scripts/app-icons.mjs): é a URL que o iOS grava ao adicionar.
function expected(prefix: string, title: string, installedName = title) {
  const key = (prefix.slice(1) || 'root') as keyof typeof identity;
  expect(identity[key].appleTouchIcon).toMatch(/^\/(\w+\/)?apple-touch-icon\.png\?v=[0-9a-f]{10}$/);
  return {
    manifest: [`${prefix}/manifest.webmanifest`],
    touchIcon: [identity[key].appleTouchIcon],
    title,
    appTitle: [installedName],
  };
}

// O app instalado da raiz tem nome próprio; o título da página segue a marca.
const ROOT = expected('', 'UniOver', 'uniover');
const TV = expected('/tv', 'UniOver TV');
const TRAINING = expected('/treino', 'UniOver Treino');
const PC = expected('/pc', 'UniOver PC');

/** O que o servidor entrega no lugar do marcador do index.html (e o título fixo do arquivo). */
function seedServerHead(prefix: string) {
  document.title = 'UniOver';
  for (const [rel, href] of [
    ['manifest', `${prefix}/manifest.webmanifest`],
    ['apple-touch-icon', `${prefix}/apple-touch-icon.png`],
  ]) {
    const link = document.createElement('link');
    link.setAttribute('rel', rel);
    link.setAttribute('href', href);
    document.head.appendChild(link);
  }
  // O servidor também entrega as metas theme-color do index.html.
  for (const [media, content] of [
    ['(prefers-color-scheme: light)', '#f2f5f1'],
    ['(prefers-color-scheme: dark)', '#101512'],
  ] as const) {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    meta.setAttribute('media', media);
    meta.setAttribute('content', content);
    document.head.appendChild(meta);
  }
}

/** Abre o app no endereço dado (o servidor já teria entregue o head dele) e liga o serviço. */
function setup(path: string) {
  window.history.replaceState(null, '', path);
  TestBed.configureTestingModule({ providers: [provideRouter(ROUTES)] });
  const service = TestBed.inject(ModuleHeadService);
  service.start();
  return { service, router: TestBed.inject(Router) };
}

describe('moduleScopeOf', () => {
  it.each([
    ['/', null],
    ['', null],
    ['/tv', 'tv'],
    ['/tv/', 'tv'],
    ['/tv/qualquer/coisa', 'tv'],
    ['/treino', 'treino'],
    ['/treino/hoje', 'treino'],
    ['/pc', 'pc'],
    ['/pc/', 'pc'],
    ['/PC?aba=1', 'pc'],
    ['/pcx', null],
    ['/pc-antigo', null],
    ['/ajustes/pc', null],
    // A regra é por segmento: nome que apenas começa igual não é do módulo.
    ['/tvx', null],
    ['/tv-box', null],
    ['/treinos', null],
    ['/ajustes/tv', null],
    ['//tv', null],
    // Sem diferenciar maiúsculas, como o servidor.
    ['/TV', 'tv'],
    ['/Treino/Hoje', 'treino'],
    // Consulta e fragmento não fazem parte do caminho.
    ['/tv?aba=1', 'tv'],
    ['/tv#x', 'tv'],
    ['/convite#tv', null],
    ['/entrar?next=%2Ftv', null],
    ['/?tv', null],
    // O servidor lê o caminho já decodificado.
    ['/%74v', 'tv'],
    ['/%E0%A4%A', null],
  ])('%s belongs to %s', (path, slug) => {
    expect(moduleScopeOf(path)).toBe(slug);
  });
});

describe('tabIconOf', () => {
  it.each([
    ['/compras', 'compras'],
    ['/compras/mercado', 'compras'],
    ['/Compras?x=1', 'compras'],
    ['/comprass', null],
    ['/', null],
    ['/tv', null],
  ])('%s has the tab icon of %s', (path, folder) => {
    expect(tabIconOf(path)).toBe(folder);
  });
});

describe('ModuleHeadService', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    document.head
      .querySelectorAll(
        'link[rel="manifest"], link[rel="apple-touch-icon"], link[rel="icon"], meta[name="apple-mobile-web-app-title"], meta[name="theme-color"]',
      )
      .forEach((element) => element.remove());
    document.title = '';
  });

  it('the root installs as uniover while the page title keeps the brand', async () => {
    seedServerHead('');
    const { router } = setup('/');
    expect(head().appTitle).toEqual(['uniover']);
    expect(head().title).toBe('UniOver');
    await router.navigateByUrl('/tv');
    await router.navigateByUrl('/entrar');
    expect(head().appTitle).toEqual(['uniover']);
    expect(head().title).toBe('UniOver');
  });

  it('the tab icon follows the module, each link keeping its own format', async () => {
    seedTabIcons();
    const { router } = setup('/');
    // Na raiz o que o index.html trouxe já está certo: nada é reescrito.
    expect(tabIcons()).toEqual(['favicon.svg', 'favicon-32.png']);
    await router.navigateByUrl('/tv');
    expect(tabIcons()).toEqual(['/tv/favicon.svg', '/tv/favicon-32.png']);
    await router.navigateByUrl('/treino');
    expect(tabIcons()).toEqual(['/treino/favicon.svg', '/treino/favicon-32.png']);
    await router.navigateByUrl('/pc');
    expect(tabIcons()).toEqual(['/pc/favicon.svg', '/pc/favicon-32.png']);
    await router.navigateByUrl('/pcx');
    expect(tabIcons()).toEqual(['/favicon.svg', '/favicon-32.png']);
    await router.navigateByUrl('/entrar');
    expect(tabIcons()).toEqual(['/favicon.svg', '/favicon-32.png']);
  });

  it('the PC is an app of its own: manifest, home screen icon, tab icon and name', async () => {
    seedServerHead('');
    seedTabIcons();
    const { router } = setup('/');
    await router.navigateByUrl('/pc');
    expect(head()).toEqual(PC);
    expect(tabIcons()).toEqual(['/pc/favicon.svg', '/pc/favicon-32.png']);
    // Um caminho que só começa igual continua sendo da raiz.
    await router.navigateByUrl('/pcx');
    expect(head()).toEqual(ROOT);
    expect(tabIcons()).toEqual(['/favicon.svg', '/favicon-32.png']);
  });

  it('a module without scope keeps the root head but shows its own tab icon', async () => {
    seedTabIcons();
    const { router } = setup('/');
    await router.navigateByUrl('/compras');
    expect(tabIcons()).toEqual(['/compras/favicon.svg', '/compras/favicon-32.png']);
    expect(head()).toEqual(ROOT);
  });

  it('without tab icon links in the page none is created', () => {
    setup('/tv');
    expect(tabIcons()).toEqual([]);
  });

  it('fixes the title and the app name on a cold load of a module, keeping the server links', () => {
    seedServerHead('/tv');
    const manifest = document.head.querySelector('link[rel="manifest"]');
    const { service } = setup('/tv/');
    expect(head()).toEqual(TV);
    // Reaproveita o elemento que o servidor entregou em vez de criar outro.
    expect(document.head.querySelector('link[rel="manifest"]')).toBe(manifest);
    service.start();
    expect(head()).toEqual(TV);
  });

  it('creates what is missing when nothing injected the links (dev server)', () => {
    setup('/');
    expect(head()).toEqual(ROOT);
    expect(document.head.querySelector('link[rel="manifest"]')?.getAttribute('rel')).toBe(
      'manifest',
    );
  });

  it('follows root, tv, root, training without ever duplicating an element', async () => {
    seedServerHead('');
    const { router } = setup('/');
    expect(head()).toEqual(ROOT);

    await router.navigateByUrl('/tv');
    expect(head()).toEqual(TV);
    await router.navigateByUrl('/');
    expect(head()).toEqual(ROOT);
    await router.navigateByUrl('/treino');
    expect(head()).toEqual(TRAINING);
    await router.navigateByUrl('/tv');
    expect(head()).toEqual(TV);
  });

  it('puts the TV head on the invite flow: sign-up page on the root, then the TV on the same document', async () => {
    seedServerHead('');
    const { router } = setup('/convite');
    await router.navigateByUrl('/convite#segredo-do-convite');
    expect(head()).toEqual(ROOT);
    await router.navigateByUrl('/tv');
    expect(head()).toEqual(TV);
  });

  it('reads the address after redirects', async () => {
    const { router } = setup('/');
    await router.navigateByUrl('/atalho-da-tv');
    expect(router.url).toBe('/tv');
    expect(head()).toEqual(TV);
  });

  it('matches by segment: /tvx is the root, on a cold load and in the router', async () => {
    seedServerHead('');
    const { router } = setup('/tvx');
    expect(head()).toEqual(ROOT);
    await router.navigateByUrl('/tv');
    expect(head()).toEqual(TV);
    await router.navigateByUrl('/tvx');
    expect(router.url).toBe('/');
    expect(head()).toEqual(ROOT);
  });

  it('puts the root head on the sign-in page, as the server does for /entrar', async () => {
    const { router } = setup('/tv/');
    expect(head()).toEqual(TV);
    await router.navigateByUrl('/entrar?next=%2Ftv');
    expect(head()).toEqual(ROOT);
  });

  it('does not touch the head again while the scope stays the same', async () => {
    seedServerHead('');
    const { router } = setup('/');
    await router.navigateByUrl('/tv');
    const observer = new MutationObserver(() => undefined);
    observer.observe(document.head, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });
    // Outro endereço do mesmo escopo: o roteador navega de novo, o head fica como está.
    await router.navigateByUrl('/tv?aba=1');
    expect(router.url).toBe('/tv?aba=1');
    expect(observer.takeRecords()).toEqual([]);
    observer.disconnect();
    expect(head()).toEqual(TV);
  });

  it('listens to the router only once, however many times it is started', () => {
    TestBed.configureTestingModule({ providers: [provideRouter(ROUTES)] });
    const router = TestBed.inject(Router);
    const subscribe = vi.spyOn(router.events, 'subscribe');
    const service = TestBed.inject(ModuleHeadService);
    service.start();
    service.start();
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('never throws when there is no usable head', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter(ROUTES)] });
    const service = TestBed.inject(ModuleHeadService);
    const router = TestBed.inject(Router);
    Object.defineProperty(document, 'head', { value: null, configurable: true });
    try {
      expect(() => service.start()).not.toThrow();
      await expect(router.navigateByUrl('/treino')).resolves.toBe(true);
    } finally {
      Reflect.deleteProperty(document, 'head');
    }
  });

  it('preserva as metas theme-color do servidor ao navegar para um módulo instalado', async () => {
    seedServerHead('');
    const { router } = setup('/');
    // Na raiz, o servidor já entregou as metas theme-color.
    expect(themeColorHead().content).toEqual(['#f2f5f1', '#101512']);
    expect(themeColorHead().media).toEqual([
      '(prefers-color-scheme: light)',
      '(prefers-color-scheme: dark)',
    ]);

    await router.navigateByUrl('/tv');
    // Ao navegar para /tv/, o serviço mantém as metas theme-color (não as remove nem duplica).
    expect(themeColorHead().content).toEqual(['#f2f5f1', '#101512']);
    expect(themeColorHead().media).toEqual([
      '(prefers-color-scheme: light)',
      '(prefers-color-scheme: dark)',
    ]);

    await router.navigateByUrl('/treino');
    expect(themeColorHead().content).toEqual(['#f2f5f1', '#101512']);
    expect(themeColorHead().media).toEqual([
      '(prefers-color-scheme: light)',
      '(prefers-color-scheme: dark)',
    ]);

    await router.navigateByUrl('/pc');
    expect(themeColorHead().content).toEqual(['#f2f5f1', '#101512']);
    expect(themeColorHead().media).toEqual([
      '(prefers-color-scheme: light)',
      '(prefers-color-scheme: dark)',
    ]);

    await router.navigateByUrl('/');
    expect(themeColorHead().content).toEqual(['#f2f5f1', '#101512']);
    expect(themeColorHead().media).toEqual([
      '(prefers-color-scheme: light)',
      '(prefers-color-scheme: dark)',
    ]);
  });

  it('não duplica metas theme-color em recargas do mesmo escopo', async () => {
    seedServerHead('');
    const { router } = setup('/tv');
    const initialCount = document.head.querySelectorAll('meta[name="theme-color"]').length;
    expect(initialCount).toBe(2);

    await router.navigateByUrl('/tv?aba=1');
    expect(document.head.querySelectorAll('meta[name="theme-color"]').length).toBe(initialCount);

    await router.navigateByUrl('/tv/');
    expect(document.head.querySelectorAll('meta[name="theme-color"]').length).toBe(initialCount);
  });
});
