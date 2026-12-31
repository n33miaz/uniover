import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CustomizeFrame } from './customize-frame';

@Component({
  imports: [CustomizeFrame],
  template: `
    <button type="button" class="opener" (click)="open.set(true)">{{ label }}</button>
    @if (open()) {
      <app-customize-frame
        [titleId]="'frame-title'"
        [restoreLabel]="'Voltar'"
        [customized]="customized()"
        (restored)="restored = restored + 1; customized.set(false)"
        (closed)="closed = closed + 1; open.set(false)"
      >
        <p class="inside"></p>
      </app-customize-frame>
    }
  `,
})
class Host {
  readonly label = 'Abrir';
  readonly open = signal(false);
  readonly customized = signal(true);
  restored = 0;
  closed = 0;
}

describe('CustomizeFrame', () => {
  async function render() {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    const opener = el.querySelector<HTMLButtonElement>('.opener')!;
    opener.focus();
    opener.click();
    await fixture.whenStable();
    const button = (name: string) => el.querySelector<HTMLButtonElement>(`.footer .${name}`)!;
    return { fixture, host: fixture.componentInstance, el, opener, button };
  }

  it('is a modal sheet with one title, the content and the two ways out in the footer', async () => {
    const { el, button } = await render();
    const dialog = el.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    const title = dialog.querySelector('h2')!;
    expect(title.textContent).toBe('Personalizar');
    expect(dialog.getAttribute('aria-labelledby')).toBe('frame-title');
    expect(title.id).toBe('frame-title');
    expect(dialog.querySelector('.content > .inside')).not.toBeNull();
    expect(
      [...dialog.querySelectorAll('.footer button')].map((b) => b.textContent?.trim()),
    ).toEqual(['Voltar', 'Concluir']);
    expect(button('done').hasAttribute('autofocus')).toBe(true);
  });

  it('gives the focus back to who opened it, with Concluir and with Esc', async () => {
    const { fixture, host, el, opener, button } = await render();
    button('done').click();
    await fixture.whenStable();
    expect(host.closed).toBe(1);
    expect(document.activeElement).toBe(opener);

    opener.click();
    await fixture.whenStable();
    el.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    await fixture.whenStable();
    expect(host.closed).toBe(2);
    expect(document.activeElement).toBe(opener);
  });

  it('closes when a primary pointer press starts and ends outside the sheet', async () => {
    const { fixture, host, el } = await render();
    const dialog = el.querySelector('dialog')!;
    dialog.getBoundingClientRect = () =>
      ({ left: 10, right: 110, top: 10, bottom: 110 }) as DOMRect;

    const press = new MouseEvent('pointerdown', {
      bubbles: true,
      button: 0,
      clientX: 0,
      clientY: 0,
    });
    Object.defineProperty(press, 'isPrimary', { value: true });
    dialog.dispatchEvent(press);
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 0, clientY: 0 }));
    await fixture.whenStable();

    expect(host.closed).toBe(1);
    expect(el.querySelector('dialog')).toBeNull();
  });

  it('restores once, then turns the button off and keeps the focus in the sheet', async () => {
    const { fixture, host, button } = await render();
    button('restore').click();
    await fixture.whenStable();
    expect(host.restored).toBe(1);
    expect(button('restore').disabled).toBe(true);
    expect(document.activeElement).toBe(button('done'));
  });
});
