import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcTile, type PcTileVariant } from './pc-tile';

@Component({
  imports: [PcTile],
  template: `<button
    type="button"
    app-pc-tile
    [icon]="icon()"
    [keys]="keys()"
    [pressed]="pressed()"
    [variant]="variant()"
    [disabled]="off()"
    (click)="taps = taps + 1"
  >
    <b tileMark class="mark">{{ mark }}</b>
    {{ name }}
  </button>`,
})
class Host {
  readonly mark = 'N';
  readonly name = 'Copiar';
  readonly icon = signal<string | undefined>(undefined);
  readonly keys = signal('');
  readonly pressed = signal<boolean | null>(null);
  readonly variant = signal<PcTileVariant>('plain');
  readonly off = signal(false);
  taps = 0;
}

describe('PcTile', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<Host>>;
  let host: Host;
  let tile: HTMLButtonElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
    tile = fixture.nativeElement.querySelector('button');
  });

  it('shows the name, and the drawing and the keys only when there are some', () => {
    expect(tile.querySelector('.name')?.textContent?.trim()).toBe('Copiar');
    expect(tile.querySelector('svg')).toBeNull();
    expect(tile.querySelector('.keys')).toBeNull();
    host.icon.set('M4 4h4');
    host.keys.set('Ctrl+C');
    fixture.detectChanges();
    expect(tile.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(tile.querySelector('path')?.getAttribute('d')).toBe('M4 4h4');
    expect(tile.querySelector('.keys')?.textContent).toBe('Ctrl+C');
  });

  it('takes a drawing of its own from the parent, before the name', () => {
    expect(tile.querySelector('.mark')?.nextElementSibling?.className).toBe('name');
  });

  it('says it is pressed only when it is a switch', () => {
    expect(tile.hasAttribute('aria-pressed')).toBe(false);
    host.pressed.set(false);
    fixture.detectChanges();
    expect(tile.getAttribute('aria-pressed')).toBe('false');
    expect(tile.classList).not.toContain('on');
    host.pressed.set(true);
    fixture.detectChanges();
    expect(tile.getAttribute('aria-pressed')).toBe('true');
    expect(tile.classList).toContain('on');
  });

  it('marks the variant', () => {
    host.variant.set('pinned');
    fixture.detectChanges();
    expect(tile.classList).toContain('pinned');
    host.variant.set('row');
    fixture.detectChanges();
    expect(tile.classList).toContain('row');
    expect(tile.classList).not.toContain('pinned');
  });

  it('stays the native button of the parent: the parent gets the tap, and none while it is off', () => {
    tile.click();
    expect(host.taps).toBe(1);
    host.off.set(true);
    fixture.detectChanges();
    tile.click();
    expect(host.taps).toBe(1);
  });
});
