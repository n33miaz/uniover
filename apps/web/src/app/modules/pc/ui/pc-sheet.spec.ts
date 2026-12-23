import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { PcSheet } from './pc-sheet';

/** jsdom animates nothing: this stands for a browser where the way out takes some time. */
function animate(dialog: HTMLDialogElement) {
  let end!: () => void;
  const finished = new Promise<void>((resolve) => (end = resolve));
  Object.defineProperty(dialog, 'getAnimations', { value: () => [{ finished }] });
  return () => end();
}

function setup(showHeading = false) {
  const fixture = TestBed.createComponent(PcSheet);
  fixture.componentRef.setInput('heading', 'Media');
  fixture.componentRef.setInput('showHeading', showHeading);
  const closed = vi.fn();
  fixture.componentInstance.closed.subscribe(closed);
  document.body.append(fixture.nativeElement);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  return { fixture, closed, root, dialog: root.querySelector('dialog')! };
}

describe('PcSheet', () => {
  it('plays its way out before it tells the page it closed', async () => {
    const { fixture, closed, dialog } = setup();
    const end = animate(dialog);
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(dialog.classList).toContain('closing');
    expect(dialog.open).toBe(true);
    expect(closed).not.toHaveBeenCalled();

    end();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(dialog.open).toBe(false);
    fixture.destroy();
  });

  it('closes at once for an action that needs the page in the same tap', () => {
    const { fixture, closed, dialog } = setup();
    animate(dialog);
    fixture.componentInstance.closeNow();
    expect(dialog.open).toBe(false);
    expect(closed).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('says nothing when the page removes it on the way out', async () => {
    const { fixture, closed, dialog } = setup();
    const end = animate(dialog);
    fixture.componentInstance.close();
    fixture.destroy();
    end();
    await new Promise((resolve) => setTimeout(resolve));
    expect(closed).not.toHaveBeenCalled();
  });

  it('starts with the focus on a visible heading, never on a field', () => {
    const { fixture, root } = setup(true);
    expect(document.activeElement).toBe(root.querySelector('h2'));
    fixture.destroy();
  });
});
