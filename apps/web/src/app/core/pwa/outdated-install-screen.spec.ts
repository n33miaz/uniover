import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { OutdatedInstall, type OutdatedLock } from './outdated-install';
import { OutdatedInstallScreen } from './outdated-install-screen';

const APK = 'https://example.com/instalar/uniover.apk';

describe('OutdatedInstallScreen', () => {
  const shown = signal<OutdatedLock | null>(null);
  const prototype = HTMLDialogElement.prototype;
  let missing: ('showModal' | 'close')[];
  let calls: string[];
  let fixture: ComponentFixture<OutdatedInstallScreen>;

  beforeEach(() => {
    shown.set(null);
    calls = [];
    // jsdom may not have the modal methods: what is added here is removed after each test.
    missing = (['showModal', 'close'] as const).filter((name) => !(name in prototype));
    for (const name of missing) {
      Object.defineProperty(prototype, name, {
        value: () => undefined,
        configurable: true,
        writable: true,
      });
    }
    vi.spyOn(prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) {
      if (this.id !== 'other') calls.push('showModal');
      this.setAttribute('open', '');
    });
    vi.spyOn(prototype, 'close').mockImplementation(function (this: HTMLDialogElement) {
      calls.push('close');
      this.removeAttribute('open');
    });
    TestBed.configureTestingModule({
      providers: [{ provide: OutdatedInstall, useValue: { shown: shown.asReadonly() } }],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    document.querySelectorAll('[data-test]').forEach((el) => el.remove());
    vi.restoreAllMocks();
    for (const name of missing) Reflect.deleteProperty(prototype, name);
  });

  /** Lets the effects, the rendering and the observer of the document run. */
  async function settle() {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
  }

  async function open(lock: OutdatedLock | null) {
    shown.set(lock);
    fixture = TestBed.createComponent(OutdatedInstallScreen);
    await settle();
  }

  const host = () => fixture.nativeElement as HTMLElement;
  const dialog = () => host().querySelector('dialog');
  const links = () => [...host().querySelectorAll('a')];
  const text = () => (host().textContent ?? '').replace(/\s+/g, ' ').trim();

  function add<K extends keyof HTMLElementTagNameMap>(tag: K) {
    const el = document.createElement(tag);
    el.id = 'other';
    el.dataset['test'] = '';
    return document.body.appendChild(el);
  }

  it('renders nothing and opens no dialog without a lock', async () => {
    await open(null);
    expect(dialog()).toBeNull();
    expect(text()).toBe('');
    expect(calls).toEqual([]);
  });

  it('opens as a labelled modal that does not count as work in progress', async () => {
    await open({ kind: 'android' });
    const el = dialog()!;
    expect(calls).toEqual(['showModal']);
    expect(el.open).toBe(true);
    expect(el.getAttribute('data-live-work')).toBe('off');
    const named = (attribute: string) =>
      el.querySelector(`#${el.getAttribute(attribute)}`)?.textContent?.trim();
    expect(named('aria-labelledby')).toBe('O UniOver tem nome e ícone novos');
    expect(named('aria-describedby')).toContain('desinstale o UniOver antigo');
  });

  it('appears when the lock arrives, leaves with it and opens again when it returns', async () => {
    await open(null);
    shown.set({ kind: 'android' });
    await settle();
    expect(dialog()?.open).toBe(true);

    shown.set(null);
    await settle();
    expect(dialog()).toBeNull();

    shown.set({ kind: 'computer' });
    await settle();
    expect(dialog()?.open).toBe(true);
    expect(calls).toEqual(['showModal', 'showModal']);
  });

  it('follows a change of kind in the same dialog', async () => {
    await open({ kind: 'app', url: null });
    const first = dialog();
    expect(links()).toHaveLength(0);

    shown.set({ kind: 'app', url: APK });
    await settle();
    expect(dialog()).toBe(first);
    expect(links().map((a) => a.getAttribute('href'))).toEqual([APK]);
    expect(calls).toEqual(['showModal']);
  });

  it('opens the installation page outside the installed app on Android, and never the app file', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Linux; Android 14; SM-S711B) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36',
    );
    await open({ kind: 'android' });
    const [link, ...rest] = links();
    expect(rest).toEqual([]);
    expect(link.textContent?.trim()).toBe('Instalar a Versão Nova');
    expect(link.getAttribute('href')).toMatch(/^intent:\/\/[^/]+\/instalar\?trocar#Intent;/);
    expect(link.hasAttribute('download')).toBe(false);
    expect(host().innerHTML).not.toContain('.apk');
  });

  it('opens the installation page in a new tab where the Android browser is not known', async () => {
    await open({ kind: 'android' });
    const [link] = links();
    expect(link.getAttribute('href')).toBe('/instalar?trocar');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.hasAttribute('download')).toBe(false);
  });

  it.each(['android', 'ios', 'computer'] as const)(
    'has the button before the removal, which closes this window (%s)',
    async (kind) => {
      await open({ kind });
      const said = text();
      expect(said).toMatch(/(Toque|Clique) no botão/);
      expect(said.search(/no botão/)).toBeLessThan(said.search(/desinstale|remova/));
      expect(said.search(/desinstale|remova/)).toBeLessThan(said.search(/instale o novo|adicione/));
    },
  );

  it('opens the installation page in Safari from an iPhone and tells the address', async () => {
    await open({ kind: 'ios' });
    const address = `${location.host}/instalar`;
    const [link, ...rest] = links();
    expect(rest).toEqual([]);
    expect(link.getAttribute('href')).toBe(`x-safari-${location.protocol}//${address}`);
    expect(link.hasAttribute('target')).toBe(false);
    expect(text()).toContain(`abra nele ${address}.`);
  });

  it('opens the installation page in a new window without an opener on a computer', async () => {
    await open({ kind: 'computer' });
    const [link, ...rest] = links();
    expect(rest).toEqual([]);
    expect(link.getAttribute('href')).toBe('/instalar?trocar');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener');
    expect(text()).toContain('menu de três pontos');
  });

  it('hands the download of an old Android app to the browser', async () => {
    await open({ kind: 'app', url: APK });
    const [link, ...rest] = links();
    expect(rest).toEqual([]);
    expect(link.textContent?.trim()).toBe('Baixar e Atualizar');
    expect(link.getAttribute('href')).toBe(APK);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(text()).toContain('abra o arquivo e toque em Atualizar');
  });

  it('gives only the address when the Android app cannot hand over a download', async () => {
    await open({ kind: 'app', url: null });
    expect(links()).toEqual([]);
    expect(text()).toContain(`abra ${location.host}/instalar no navegador do celular`);
    expect(text()).not.toContain('Quando o download terminar');
  });

  it('refuses to be cancelled', async () => {
    await open({ kind: 'android' });
    const cancel = new Event('cancel', { cancelable: true });
    dialog()!.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
  });

  it('opens again after being closed, and only then', async () => {
    await open({ kind: 'android' });
    const el = dialog()!;
    el.dispatchEvent(new Event('close'));
    expect(calls).toEqual(['showModal']);

    el.removeAttribute('open');
    el.dispatchEvent(new Event('close'));
    expect(calls).toEqual(['showModal', 'showModal']);
    expect(el.open).toBe(true);
  });

  it('goes back on top of a dialog that opens later', async () => {
    await open({ kind: 'android' });
    add('dialog').showModal();
    await settle();
    expect(calls).toEqual(['showModal', 'close', 'showModal']);
    expect(dialog()?.open).toBe(true);
  });

  it('stays where it is when a dialog closes or something else opens', async () => {
    const other = add('dialog');
    other.setAttribute('open', '');
    await open({ kind: 'android' });

    other.removeAttribute('open');
    add('details').setAttribute('open', '');
    await settle();
    expect(calls).toEqual(['showModal']);
  });

  it('does nothing about other dialogs while hidden', async () => {
    await open(null);
    add('dialog').showModal();
    await settle();
    expect(calls).toEqual([]);
  });

  it('stops watching the document when destroyed', async () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    await open({ kind: 'android' });
    const index = observe.mock.calls.findIndex(([, options]) =>
      options?.attributeFilter?.includes('open'),
    );
    const observer = observe.mock.contexts[index];
    expect(observer).toBeDefined();
    expect(disconnect.mock.contexts).not.toContain(observer);

    fixture.destroy();
    expect(disconnect.mock.contexts).toContain(observer);
  });
});
