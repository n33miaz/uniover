import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcBottomKeys, type PcBottomKey } from './pc-bottom-keys';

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
  readonly keys: readonly PcBottomKey[] = ['keyboard', 'shortcuts', 'media', 'clipboard'];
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
  it('draws the 4 keys centred, in order, each with its icon and name', () => {
    const { root } = setup();
    const keys = [...root.querySelectorAll<HTMLButtonElement>('.key')];
    expect(keys.map((key) => key.dataset['key'])).toEqual([
      'keyboard',
      'shortcuts',
      'media',
      'clipboard',
    ]);
    expect(keys.map((key) => key.textContent?.trim())).toEqual([
      'Teclado',
      'Atalhos',
      'Mídia',
      'Transferência',
    ]);
    expect(keys.every((key) => key.querySelector('app-pc-icon'))).toBe(true);
    expect(root.querySelector('.toggle')).toBeNull();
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
    expect(labels).toHaveLength(4);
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

  it('lying sideways it stands on the right edge, the arrow pointing to where it goes', () => {
    const { fixture, host, root, bar } = setup();
    host.collapsible.set(true);
    host.collapsed.set(true);
    host.side.set(true);
    fixture.detectChanges();
    expect(bar().classList).toContain('side');
    expect(root.querySelector('.toggle')?.getAttribute('data-fx')).toBe('left');
  });

  it('names every key for the screen reader in both orientations, even with the text hidden beside', () => {
    const { fixture, host, root } = setup();
    host.side.set(true);
    fixture.detectChanges();
    const names = [...root.querySelectorAll<HTMLButtonElement>('.key')].map((key) =>
      key.getAttribute('aria-label'),
    );
    expect(names).toEqual(['Teclado', 'Atalhos', 'Mídia', 'Transferência']);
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
