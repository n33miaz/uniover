import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Router, provideRouter } from '@angular/router';
import { PcStore } from '../data/pc-store';
import { PcScreenAccess } from '../data/screen-access';
import { PcPage } from '../pc-page';
import { createFakePcStore } from '../pc-test-kit';
import { PcBottomKeys, type PcBottomKey } from './pc-bottom-keys';
import { PC_KEYS_DESIGN, PC_KEYS_OPEN_KEY, PcKeysOpen } from './pc-bottom-keys-state';

@Component({
  imports: [PcBottomKeys],
  template: `
    <app-pc-bottom-keys
      [keys]="keys"
      [collapsible]="collapsible()"
      [collapsed]="collapsed()"
      [side]="side()"
      [opened]="opened()"
      (pressing)="touched.push($event)"
      (chosen)="chosen.push($event)"
      (flip)="collapsed.set(!collapsed())"
    />
  `,
})
class Host {
  readonly keys: readonly PcBottomKey[] = ['keyboard', 'arrows', 'shortcuts', 'media', 'clipboard'];
  readonly collapsible = signal(false);
  readonly collapsed = signal(false);
  readonly side = signal(false);
  readonly opened = signal<readonly PcBottomKey[]>([]);
  readonly chosen: PcBottomKey[] = [];
  touched: PcBottomKey[] = [];
}

function setup() {
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  const bar = () => root.querySelector('app-pc-bottom-keys')!;
  return { fixture, host: fixture.componentInstance, root, bar };
}

describe('PcBottomKeys', () => {
  beforeEach(() => localStorage.removeItem(PC_KEYS_OPEN_KEY));
  afterEach(() => localStorage.removeItem(PC_KEYS_OPEN_KEY));

  it('draws the 5 keys centred, in order, each with its icon and name', () => {
    const { root } = setup();
    const keys = [...root.querySelectorAll<HTMLButtonElement>('.key')];
    expect(keys.map((key) => key.dataset['key'])).toEqual([
      'keyboard',
      'arrows',
      'shortcuts',
      'media',
      'clipboard',
    ]);
    expect(keys.map((key) => key.textContent?.trim())).toEqual([
      'Teclado',
      'Setas',
      'Atalhos',
      'Mídia',
      'Transferência',
    ]);
    expect(keys.every((key) => key.querySelector('app-pc-icon'))).toBe(true);
  });

  it('tells the shell which key was touched and lights it like the TV', () => {
    const { fixture, host, root } = setup();
    const media = root.querySelector<HTMLButtonElement>('[data-key="media"]')!;
    media.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }));
    fixture.detectChanges();
    expect(media.classList).toContain('lit');
    media.click();
    expect(host.chosen).toEqual(['media']);
  });

  it('lights a key pressed from a hardware keyboard, with no finger down, like the TV', () => {
    const { fixture, host, root } = setup();
    const shortcuts = root.querySelector<HTMLButtonElement>('[data-key="shortcuts"]')!;
    // Enter or Space on a focused button fires only `click`, never `pointerdown`.
    shortcuts.click();
    fixture.detectChanges();
    expect(host.chosen).toEqual(['shortcuts']);
    expect(shortcuts.classList).toContain('lit');
  });

  it('shows only the icons: the names stay for the screen reader', () => {
    const { root } = setup();
    const labels = [...root.querySelectorAll('.key .label')];
    expect(labels).toHaveLength(5);
    expect(labels.every((label) => label.classList.contains('ui-visually-hidden'))).toBe(true);
  });

  it('keeps the light of a key while what it opened is open, and turns it off on closing', () => {
    const { fixture, host, root } = setup();
    const media = root.querySelector<HTMLButtonElement>('[data-key="media"]')!;
    media.click();
    host.opened.set(['media']);
    fixture.detectChanges();
    expect(media.classList).toContain('open');
    expect(media.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelectorAll('.key.open')).toHaveLength(1);

    host.opened.set([]);
    fixture.detectChanges();
    fixture.detectChanges();
    expect(media.classList).not.toContain('open');
    expect(media.classList).not.toContain('lit');
  });

  it('on the screen it hides behind an arrow that brings it back and puts it away again', () => {
    const { fixture, host, root, bar } = setup();
    host.collapsible.set(true);
    host.collapsed.set(true);
    fixture.detectChanges();
    const toggle = root.querySelector<HTMLButtonElement>('.toggle')!;
    expect(bar().classList).toContain('collapsed');
    expect(root.querySelector('.keys')?.hasAttribute('inert')).toBe(true);
    expect(toggle.getAttribute('aria-label')).toBe('Mostrar as teclas');
    toggle.click();
    fixture.detectChanges();
    expect(bar().classList).not.toContain('collapsed');
    expect(toggle.getAttribute('aria-label')).toBe('Esconder as teclas');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('lying sideways it stands on the right edge, the arrow in its corner', () => {
    const { fixture, host, root, bar } = setup();
    host.collapsible.set(true);
    host.collapsed.set(true);
    host.side.set(true);
    fixture.detectChanges();
    expect(bar().classList).toContain('side');
    expect(root.querySelector('.toggle')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('on the mouse the same arrow folds the keys, which start open', () => {
    const { fixture, root, bar } = setup();
    const toggle = root.querySelector<HTMLButtonElement>('.toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe(root.querySelector('.keys')!.id);
    toggle.click();
    fixture.detectChanges();
    expect(bar().classList).toContain('collapsed');
    expect(root.querySelector('.keys')?.hasAttribute('inert')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Mostrar as teclas');
    expect(TestBed.inject(PcKeysOpen).isOpen('mouse')).toBe(false);
  });

  it('comes back open on the mouse, and on the screen as it was left on this device', () => {
    localStorage.setItem(PC_KEYS_OPEN_KEY, JSON.stringify({ mouse: false, screen: true }));
    const { fixture, host, bar } = setup();
    // On the mouse the row is open each time the app starts, whatever was stored.
    expect(bar().classList).not.toContain('collapsed');
    // The page hides the keys on every visit to the screen; the bar asks for them back.
    host.collapsed.set(true);
    host.collapsible.set(true);
    fixture.detectChanges();
    expect(host.collapsed()).toBe(false);
    expect(bar().classList).not.toContain('collapsed');
  });

  it('Esc closes the keys and leaves the focus on the arrow', () => {
    const { fixture, host, root } = setup();
    document.body.append(fixture.nativeElement);
    host.collapsible.set(true);
    fixture.detectChanges();
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    const media = root.querySelector<HTMLButtonElement>('[data-key="media"]')!;
    const press = () =>
      media.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    media.focus();
    // Opened by the test, not remembered: the bar had closed it on arrival.
    host.collapsed.set(false);
    fixture.detectChanges();
    press();
    fixture.detectChanges();
    expect(host.collapsed()).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('.toggle'));
    expect(outer).not.toHaveBeenCalled();
    // Closed, Esc belongs to the page again.
    press();
    expect(host.collapsed()).toBe(true);
    expect(outer).toHaveBeenCalledOnce();
    document.removeEventListener('keydown', outer);
  });

  it('the bar design keeps the arrow above the row, only on the screen', () => {
    TestBed.configureTestingModule({ providers: [{ provide: PC_KEYS_DESIGN, useValue: 'bar' }] });
    const { fixture, host, root, bar } = setup();
    expect(bar().classList).toContain('bar');
    expect(root.querySelector('.toggle')).toBeNull();
    host.collapsible.set(true);
    host.collapsed.set(true);
    fixture.detectChanges();
    const toggle = root.querySelector<HTMLButtonElement>('.toggle')!;
    expect(toggle.getAttribute('data-fx')).toBe('up');
    host.side.set(true);
    fixture.detectChanges();
    expect(toggle.getAttribute('data-fx')).toBe('left');
  });

  it('names every key for the screen reader in both orientations, even with the text hidden beside', () => {
    const { fixture, host, root } = setup();
    host.side.set(true);
    fixture.detectChanges();
    const names = [...root.querySelectorAll<HTMLButtonElement>('.key')].map((key) =>
      key.getAttribute('aria-label'),
    );
    expect(names).toEqual(['Teclado', 'Setas', 'Atalhos', 'Mídia', 'Transferência']);
  });

  it('says which key was touched, so the shell can tell a typing key from one that opens a sheet', () => {
    const { host, root } = setup();
    const touched: PcBottomKey[] = [];
    host.touched = touched;
    root
      .querySelector('[data-key="shortcuts"]')!
      .dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }));
    expect(touched).toEqual(['shortcuts']);
  });
});

@Component({ template: '' })
class Blank {}

describe('the bottom keys inside the PC page', () => {
  beforeEach(() => localStorage.removeItem(PC_KEYS_OPEN_KEY));
  afterEach(() => localStorage.removeItem(PC_KEYS_OPEN_KEY));

  it('keeps the screen keys open on the next visit, and the mouse keys as they were', async () => {
    const access = { allowed: signal(true), accountCanView: signal(true), touch: signal(false) };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: 'pc',
            children: [
              { path: 'tela', component: Blank },
              { path: '', component: Blank },
            ],
          },
        ]),
        { provide: PcStore, useValue: createFakePcStore('ready') },
        { provide: PcScreenAccess, useValue: access },
      ],
    });
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/pc');
    const fixture = TestBed.createComponent(PcPage);
    const root: HTMLElement = fixture.nativeElement;
    const go = async (url: string) => {
      await router.navigateByUrl(url);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const arrow = () => root.querySelector<HTMLButtonElement>('app-pc-bottom-keys .toggle')!;
    const open = () => arrow().getAttribute('aria-expanded');

    await go('/pc');
    expect(open()).toBe('true');
    await go('/pc/tela');
    expect(open()).toBe('false');
    arrow().click();
    fixture.detectChanges();
    expect(open()).toBe('true');
    await go('/pc');
    arrow().click();
    fixture.detectChanges();
    expect(open()).toBe('false');
    await go('/pc/tela');
    expect(open()).toBe('true');
    await go('/pc');
    expect(open()).toBe('false');
  });
});
