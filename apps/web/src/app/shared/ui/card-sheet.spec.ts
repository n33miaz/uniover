import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { CardSheet } from './card-sheet';

@Component({
  imports: [CardSheet],
  template: `
    <button i18n class="opener" (click)="open.set(true)">Open</button>
    @if (open()) {
      <app-card-sheet [heading]="'Details'" (closed)="closed = closed + 1">
        <p i18n class="projected">Sheet content</p>
      </app-card-sheet>
    }
  `,
})
class Host {
  readonly open = signal(false);
  closed = 0;
}

describe('CardSheet', () => {
  async function render() {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    const opener = el.querySelector<HTMLButtonElement>('.opener')!;
    opener.focus();
    opener.click();
    await fixture.whenStable();
    const dialog = el.querySelector<HTMLDialogElement>('dialog')!;
    return { fixture, host: fixture.componentInstance, el, opener, dialog };
  }

  beforeEach(() => {
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.setAttribute('open', '');
    });
    vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.removeAttribute('open');
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('opens as a titled dialog and projects content inside it', async () => {
    const { dialog } = await render();
    const title = dialog.querySelector('h2')!;
    expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalled();
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('aria-labelledby')).toBe(title.id);
    expect(title.textContent).toBe('Details');
    expect(dialog.querySelector('.projected')?.textContent).toBe('Sheet content');
  });

  it.each(['close button', 'cancel event'])('%s closes and restores focus', async (action) => {
    const { host, el, opener, dialog } = await render();
    const button = el.querySelector<HTMLButtonElement>('.x')!;
    button.focus();

    if (action === 'close button') {
      button.click();
    } else {
      const cancel = new Event('cancel', { cancelable: true });
      dialog.dispatchEvent(cancel);
      expect(cancel.defaultPrevented).toBe(true);
    }

    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(host.closed).toBe(1);
  });

  it('closes when the backdrop is clicked', async () => {
    const { host, dialog } = await render();
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 80, 80));
    const outside = { bubbles: true, clientX: 5, clientY: 50 };
    const down = new MouseEvent('pointerdown', { ...outside, button: 0 });
    Object.defineProperty(down, 'isPrimary', { value: true });
    dialog.dispatchEvent(down);
    dialog.dispatchEvent(new MouseEvent('click', outside));
    expect(host.closed).toBe(1);
  });

  it('does not emit closed if destroyed while leaving', async () => {
    const { fixture, host, el, dialog } = await render();
    let end!: () => void;
    const finished = new Promise<void>((resolve) => (end = resolve));
    dialog.getAnimations = () => [{ finished } as unknown as Animation];
    el.querySelector<HTMLButtonElement>('.x')!.click();
    expect(dialog.classList.contains('closing')).toBe(true);
    fixture.destroy();
    end();
    await new Promise((resolve) => setTimeout(resolve));
    expect(host.closed).toBe(0);
  });
});
