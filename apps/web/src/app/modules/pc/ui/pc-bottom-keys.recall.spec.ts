import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcBottomKeys, PcKeysRecall, type PcBottomKey } from './pc-bottom-keys';
import { PC_KEYS_OPEN_KEY, PcKeysOpen } from './pc-bottom-keys-state';

@Component({
  imports: [PcBottomKeys],
  template: `
    <app-pc-bottom-keys
      [keys]="keys"
      [collapsible]="collapsible()"
      [collapsed]="collapsed()"
      (flip)="flip()"
    />
  `,
})
class Host {
  readonly keys: readonly PcBottomKey[] = ['keyboard'];
  readonly collapsible = signal(true);
  readonly collapsed = signal(true);
  flips = 0;
  flip(): void {
    this.flips++;
    this.collapsed.update((away) => !away);
  }
}

function setup(screenLeftOpen: boolean, collapsed = true, collapsible = true) {
  localStorage.setItem(PC_KEYS_OPEN_KEY, JSON.stringify({ mouse: false, screen: screenLeftOpen }));
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.collapsed.set(collapsed);
  fixture.componentInstance.collapsible.set(collapsible);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  const host = fixture.componentInstance;
  host.flips = 0;
  const arrow = () => fixture.nativeElement.querySelector('.toggle') as HTMLButtonElement;
  const ask = async () => {
    TestBed.inject(PcKeysRecall).ask();
    fixture.detectChanges();
    await fixture.whenStable();
  };
  return { fixture, host, arrow, ask };
}

describe('PcBottomKeys: asked back from the typing', () => {
  afterEach(() => {
    localStorage.removeItem(PC_KEYS_OPEN_KEY);
    document.body.textContent = '';
  });

  it('opens a row that was left closed, remembers it and takes the focus to the arrow', async () => {
    const { host, arrow, ask } = setup(false);
    await ask();
    expect(host.collapsed()).toBe(false);
    expect(host.flips).toBe(1);
    expect(TestBed.inject(PcKeysOpen).isOpen('screen')).toBe(true);
    expect(document.activeElement).toBe(arrow());
    expect(TestBed.inject(PcKeysRecall).pending()).toBe(false);
  });

  it('only shows a row that is already open', async () => {
    const { host, arrow, ask } = setup(true, false);
    await ask();
    expect(host.collapsed()).toBe(false);
    expect(host.flips).toBe(0);
    expect(document.activeElement).toBe(arrow());
  });

  it('leaves the mouse keys as they are', async () => {
    const { fixture, host, ask } = setup(false, true, false);
    // The mouse starts open whatever was stored: here the person has closed it.
    TestBed.inject(PcKeysOpen).set('mouse', false);
    fixture.detectChanges();
    await ask();
    expect(host.flips).toBe(0);
    expect(TestBed.inject(PcKeysOpen).isOpen('mouse')).toBe(false);
  });

  it('does not replay an old request on a bar drawn later', () => {
    TestBed.inject(PcKeysRecall).ask();
    const { host } = setup(false);
    expect(host.collapsed()).toBe(true);
  });
});
