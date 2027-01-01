import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import {
  APP_HANDOVER_ENV,
  APP_HANDOVER_NAVIGATE,
} from '../../../core/native/app-handover/app-handover.service';
import { INSTALL_ENV } from '../../../core/pwa/install-hint.service';
import { SessionState } from '../../../core/session/session-state';
import { AddFoundTv, PHONE_PC } from '../data/tv-add-api';
import { TvAddFlowState } from '../data/tv-add-flow';
import {
  SAMSUNG,
  OTHER,
  api,
  fixture,
  root,
  finished,
  settle,
  text,
  button,
  title,
  cards,
  who,
  ways,
  way,
  openWays,
  resetTvAddFlow,
  mount,
  toAccept,
} from './tv-add-flow-test-kit';

describe('TvAddFlow', () => {
  beforeEach(resetTvAddFlow);

  describe('the way in use', () => {
    it('shows who searches and opens the others, each with why it cannot be used', async () => {
      await mount();
      expect(who()?.textContent).toContain('pc-de-casa-2');
      expect(who()?.getAttribute('aria-expanded')).toBe('false');
      expect(ways()).toHaveLength(0);
      await openWays();
      expect(who()?.getAttribute('aria-expanded')).toBe('true');
      expect(ways().map((item) => item.getAttribute('aria-checked'))).toEqual([
        'false',
        'true',
        'false',
      ]);
      expect(ways().map((item) => item.getAttribute('aria-disabled'))).toEqual([
        'true',
        'false',
        'false',
      ]);
      expect(way('pc-do-escritorio').textContent).toContain('desligado');
      expect(root.querySelector('[role="menu"] a')?.getAttribute('href')).toBe('/conectar');
    });

    it('searches with the PC the person picks, and not with one that is off', async () => {
      await mount();
      await openWays();
      way('pc-do-escritorio').click();
      await settle();
      expect(api.scan).toHaveBeenCalledTimes(1);
      way('pc-da-sala').click();
      await settle();
      expect(api.scan).toHaveBeenLastCalledWith('agente-casa');
      expect(ways()).toHaveLength(0);
      expect(who()?.textContent).toContain('pc-da-sala');
    });

    it('searches again by the same one', async () => {
      await mount();
      await openWays();
      root.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click();
      await settle();
      expect(api.scan.mock.calls).toEqual([['pc-casa'], ['pc-casa']]);
    });

    describe('by the keyboard', () => {
      const focused = () => document.activeElement?.textContent?.replace(/\s+/g, ' ').trim();
      const press = (key: string) => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        document.activeElement!.dispatchEvent(event);
        fixture.detectChanges();
        return event;
      };
      afterEach(() => root.remove());

      it('moves through the ways without searching, and closes back to the control', async () => {
        await mount();
        document.body.appendChild(root);
        await openWays();
        expect(focused()).toBe('pc-de-casa-2');
        press('ArrowDown');
        expect(focused()).toBe('pc-da-sala');
        press('End');
        expect(focused()).toBe('Usar um PC novo');
        press('ArrowDown');
        expect(focused()).toContain('pc-do-escritorio');
        press('ArrowUp');
        expect(focused()).toBe('Usar um PC novo');
        press('Home');
        expect(focused()).toContain('pc-do-escritorio');
        expect(press('Tab').defaultPrevented).toBe(false);
        // The sheet around it does not get the Escape.
        expect(press('Escape').defaultPrevented).toBe(true);
        expect(ways()).toHaveLength(0);
        expect(document.activeElement).toBe(who());
        expect(api.scan).toHaveBeenCalledTimes(1);
      });

      it('keeps the menu and its focus when the search ends behind it', async () => {
        let answer!: (value: unknown) => void;
        api.scan.mockReturnValue(new Promise((done) => (answer = done)));
        await mount();
        document.body.appendChild(root);
        await openWays();
        answer({ status: 'ok', items: [OTHER] });
        await settle();
        await fixture.whenStable();
        expect(title()).toBe('Toque na sua TV');
        expect(focused()).toBe('pc-de-casa-2');
      });
    });

    it('closes with a tap outside', async () => {
      await mount();
      document.body.appendChild(root);
      try {
        await openWays();
        root.querySelector<HTMLElement>('.step-title')!.click();
        fixture.detectChanges();
        expect(ways()).toHaveLength(0);
      } finally {
        root.remove();
      }
    });
  });

  describe('for an account that is not the administrator', () => {
    const OWN = { slug: 'pc-ana', name: 'pc-da-ana', online: true, tvId: 'tv-ana' };
    const EMPTY = { slug: 'pc-novo', name: 'pc-novo', online: true, tvId: null };
    const FREE = { ...EMPTY, slug: 'pc-bia', name: 'pc-da-bia', shared: true, inUse: false };
    const USED = { ...FREE, slug: 'pc-caio', name: 'pc-do-caio', inUse: true };
    const NO_TV = 'Este PC não tem uma TV no UniOver.';
    const TAKEN = 'Este PC já controla uma TV.';
    const SHARED = 'Compartilhado com você';

    const signIn = (permissions: string[]) =>
      TestBed.inject(SessionState).setUser({
        id: 'ana',
        email: 'ana@example.com',
        displayName: 'Ana',
        role: 'guest',
        permissions,
      });
    const mountOwn = async (
      pcs: unknown[],
      found: AddFoundTv[],
      permissions = ['module:tv', 'tv:control'],
    ) => {
      api.pcs.mockResolvedValue(pcs);
      const opening = mount(found);
      signIn(permissions);
      await opening;
    };

    it('says in the row that an own PC has no TV, and keeps it out of the choice', async () => {
      await mountOwn([EMPTY, OWN], [SAMSUNG]);
      expect(api.scan).toHaveBeenCalledExactlyOnceWith('pc-ana');
      await openWays();
      expect(way('pc-novo').getAttribute('aria-disabled')).toBe('true');
      expect(way('pc-novo').textContent).toContain(NO_TV);
      expect(way('pc-da-ana').getAttribute('aria-disabled')).toBe('false');
      expect(way('pc-da-ana').textContent).not.toContain(NO_TV);
    });

    it('offers no search when no own PC has a TV', async () => {
      await mountOwn([EMPTY], [SAMSUNG]);
      expect(api.scan).not.toHaveBeenCalled();
      expect(title()).toBe('Ligue um PC da casa');
      await openWays();
      expect(way('pc-novo').textContent).toContain(NO_TV);
    });

    it('explains the missing permission before the TV changes, with a way out', async () => {
      await mountOwn([OWN], [{ ...SAMSUNG, controlled: false }], ['module:tv', 'tv:launch']);
      let dismissed = 0;
      fixture.componentInstance.dismissed.subscribe(() => dismissed++);
      cards()[0].click();
      await settle();
      expect(title()).toBe('Sua conta não conecta TVs');
      expect(button('Trocar')).toBeUndefined();
      expect(api.select).not.toHaveBeenCalled();
      button('Entendi')!.click();
      expect(dismissed).toBe(1);
      expect(finished).toBe(0);
    });

    it('says the nickname is only for the account', async () => {
      const roku: AddFoundTv = { ...SAMSUNG, kind: 'roku' };
      await mountOwn([OWN], [{ ...roku, controlled: false }]);
      api.scan.mockResolvedValue({ status: 'ok', items: [roku] });
      await toAccept();
      const field = root.querySelector('#tv-add-nick')!;
      const hint = root.querySelector(`#${field.getAttribute('aria-describedby')}`);
      expect(hint?.textContent?.trim()).toBe('Só você vê.');
    });

    it('shows the PCs shared with it, and does not use one that controls a TV', async () => {
      await mountOwn([USED, FREE], [OTHER]);
      expect(api.scan).toHaveBeenCalledExactlyOnceWith('pc-bia');
      await openWays();
      expect(way('pc-da-bia').textContent).toContain(SHARED);
      expect(way('pc-da-bia').textContent).not.toContain(TAKEN);
      expect(way('pc-do-caio').textContent).toContain(SHARED);
      expect(way('pc-do-caio').textContent).toContain(TAKEN);
      expect(way('pc-do-caio').getAttribute('aria-disabled')).toBe('true');
      way('pc-do-caio').click();
      await settle();
      expect(api.scan).toHaveBeenCalledTimes(1);
    });

    it('never asks to change the TV of a shared PC', async () => {
      await mountOwn([FREE], [SAMSUNG, OTHER]);
      fixture.componentRef.injector.get(TvAddFlowState).switchMs = 0;
      cards()[1].click();
      await settle();
      expect(button('Trocar')).toBeUndefined();
      expect(api.select).toHaveBeenCalledWith('pc-bia', 'n2');
    });

    it('says the same sentence when the API refuses a shared PC, and offers the other way', async () => {
      await mountOwn([FREE, OWN], [SAMSUNG]);
      await openWays();
      way('pc-da-bia').click();
      await settle();
      api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
      await toAccept();
      expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toBe(TAKEN);
      button('Usar pc-da-ana')!.click();
      await settle();
      expect(api.scan).toHaveBeenLastCalledWith('pc-ana');
    });

    it('names the shared PC when it is the only one and controls a TV', async () => {
      await mountOwn([USED], []);
      expect(text()).toContain('pc-do-caio já controla uma TV.');
    });
  });

  describe('without a way to connect', () => {
    const ANDROID_UA =
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) Chrome/126.0.0.0 Mobile Safari/537.36';
    const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1';
    const COMPUTER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0';
    const navigate = vi.fn();
    const on = async (userAgent: string, pcs: unknown[] = [], automated = true) => {
      navigate.mockReset();
      TestBed.configureTestingModule({
        providers: [
          { provide: INSTALL_ENV, useValue: { userAgent } },
          { provide: APP_HANDOVER_ENV, useValue: { userAgent, topLevel: true, automated } },
          { provide: APP_HANDOVER_NAVIGATE, useValue: navigate },
        ],
      });
      api.pcs.mockResolvedValue(pcs);
      await mount();
    };
    const primary = () =>
      [...root.querySelectorAll('.ui-btn.primary')].map((item) => item.textContent?.trim());
    const computer = () => root.querySelector('.foot a[href="/conectar"]');

    it('leads an Android browser to the app, and says why', async () => {
      await on(ANDROID_UA);
      expect(title()).toBe('Conecte pelo app');
      expect(text()).toContain('o celular acha a TV sem computador');
      expect(primary()).toEqual(['Baixar o app']);
      expect(root.querySelector('.ui-btn.primary')?.getAttribute('href')).toBe('/instalar');
      expect(computer()?.textContent?.trim()).toBe('Usar um PC novo');
      expect(computer()?.classList.contains('primary')).toBe(false);
      expect(api.scan).not.toHaveBeenCalled();
    });

    it('opens the app where the browser can, with the install page for who does not have it', async () => {
      await on(ANDROID_UA, [], false);
      expect(primary()).toEqual(['Abrir ou baixar o app']);
      button('Abrir ou baixar o app')!.click();
      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/^intent:\/\/[^/]+\/tv#Intent;.*%2Finstalar%3F/),
      );
    });

    it('asks for the new version inside an app that does not connect TVs', async () => {
      await on(`${ANDROID_UA} UniOverApp/0.1.0`);
      expect(title()).toBe('Atualize o app');
      expect(primary()).toEqual(['Baixar o app']);
    });

    it.each([
      ['iPhone', IPHONE_UA],
      ['computer', COMPUTER_UA],
    ])('says on an %s what connects a TV, and never sends the person away', async (_, agent) => {
      await on(agent);
      expect(title()).toBe('Ligue um PC da casa');
      expect(text()).toContain('peça a quem já tem a TV para compartilhar');
      expect(primary()).toEqual(['Procurar de novo']);
      expect(computer()?.textContent?.trim()).toBe('Usar um PC novo');
    });

    it('offers the same with the PCs of the account off, without hiding them', async () => {
      await on(ANDROID_UA, [{ slug: 'pc-casa', name: 'pc-de-casa', online: false }]);
      expect(primary()).toEqual(['Baixar o app']);
      await openWays();
      expect(way('pc-de-casa').textContent).toContain('desligado');
    });

    it('shows no control with nothing in it when there is no PC', async () => {
      await on(IPHONE_UA);
      expect(who()).toBeNull();
    });
  });

  describe('in the app, by this phone', () => {
    const mountPhone = (found: AddFoundTv[]) => {
      api.pcs.mockResolvedValue([
        { slug: PHONE_PC, name: 'Este celular', online: true },
        { slug: 'pc-casa', name: 'pc-de-casa-2', online: true },
      ]);
      return mount(found);
    };
    const tips = () =>
      [...root.querySelectorAll('.tips li')].map((item) => item.textContent?.trim());

    it('searches from the phone, before any PC', async () => {
      await mountPhone([OTHER]);
      expect(api.scan).toHaveBeenCalledExactlyOnceWith(PHONE_PC);
      expect(who()?.textContent).toContain('Este celular');
    });

    it('helps when no TV answers, with one button that searches again', async () => {
      await mountPhone([]);
      expect(title()).toBe('Nenhuma TV encontrada');
      expect(tips()).toEqual(['Ligue a TV', 'Mesmo Wi-Fi']);
      expect(root.querySelectorAll('.view button')).toHaveLength(1);
      button('Procurar de novo')?.click();
      await settle();
      expect(api.scan).toHaveBeenCalledTimes(2);
    });

    it('blames no PC when the search fails, and offers one', async () => {
      api.scan.mockRejectedValue(new Error('no_network'));
      await mountPhone([]);
      api.scan.mockRejectedValue(new Error('no_network'));
      button('Procurar de novo')?.click();
      await settle();
      expect(title()).toBe('A procura falhou');
      expect(root.querySelector('[role="alert"]')?.textContent).not.toContain('PC');
      button('Usar pc-de-casa-2')!.click();
      await settle();
      expect(api.scan).toHaveBeenLastCalledWith('pc-casa');
    });
  });
});
