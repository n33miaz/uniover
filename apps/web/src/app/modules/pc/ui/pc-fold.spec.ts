import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcFold } from './pc-fold';

@Component({
  imports: [PcFold],
  template: `<app-pc-fold
    [heading]="heading"
    [icon]="'M4 4h4'"
    [count]="3"
    [level]="2"
    [open]="open()"
    (toggled)="open.set(!open())"
  >
    <ng-template
      ><b class="inside">{{ heading }}</b></ng-template
    >
  </app-pc-fold>`,
})
class Host {
  readonly heading = 'Janela';
  readonly open = signal(false);
}

describe('PcFold', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<Host>>;
  let root: HTMLElement;
  const head = () => root.querySelector<HTMLButtonElement>('h3 button')!;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  it('takes the heading level of its place on the screen', () => {
    expect(root.querySelector('h3')!.getAttribute('aria-level')).toBe('2');
  });

  it('starts closed, with its content out of reach', () => {
    expect(head().getAttribute('aria-expanded')).toBe('false');
    expect(head().hasAttribute('aria-controls')).toBe(false);
    expect(root.querySelector('.inside')).toBeNull();
  });

  it('a tap asks the parent to open it, and it names what it opened', () => {
    head().click();
    fixture.detectChanges();
    expect(head().getAttribute('aria-expanded')).toBe('true');
    const body = root.querySelector('.ui-collapse')!;
    expect(body.id).toBeTruthy();
    expect(head().getAttribute('aria-controls')).toBe(body.id);
    expect(body.querySelector('.inside')?.textContent).toBe('Janela');
    head().click();
    fixture.detectChanges();
    expect(root.querySelector('.inside')).toBeNull();
  });

  it('comes whole into view only after it finished opening', async () => {
    const host = root.querySelector<HTMLElement>('app-pc-fold')!;
    const scroll = vi.fn();
    host.scrollIntoView = scroll;
    let end!: () => void;
    const finished = new Promise<void>((resolve) => (end = resolve));
    const original = Element.prototype.getAnimations;
    Element.prototype.getAnimations = () => [{ finished } as unknown as Animation];
    try {
      head().click();
      fixture.detectChanges();
      await Promise.resolve();
      expect(scroll).not.toHaveBeenCalled();
      end();
      await vi.waitFor(() =>
        expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', behavior: 'smooth' }),
      );
    } finally {
      Element.prototype.getAnimations = original;
    }
  });

  it('shows the count to the eye only: the name of the button is the name of the group', () => {
    const count = root.querySelector('.count')!;
    expect(count.textContent).toBe('3');
    expect(count.getAttribute('aria-hidden')).toBe('true');
  });
});
