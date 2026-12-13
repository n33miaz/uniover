import { TestBed } from '@angular/core/testing';
import { FAILURE_HELP } from './failure-help';
import { HelpSheet } from './help-sheet';

describe('HelpSheet', () => {
  async function render(options: { canRetry?: boolean } = {}) {
    const fixture = TestBed.createComponent(HelpSheet);
    fixture.componentRef.setInput('help', FAILURE_HELP['tv-off']);
    fixture.componentRef.setInput('canRetry', options.canRetry ?? false);
    const retried: number[] = [];
    const closed: number[] = [];
    fixture.componentInstance.retry.subscribe(() => retried.push(1));
    fixture.componentInstance.closed.subscribe(() => closed.push(1));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const button = (text: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === text,
      );
    return { fixture, el, button, retried, closed };
  }

  it('opens as a modal sheet with what happened and what to do', async () => {
    const { el } = await render();
    const dialog = el.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.classList.contains('sheet')).toBe(true);
    expect(dialog.getAttribute('aria-labelledby')).toBe('help-title');
    expect(dialog.getAttribute('aria-describedby')).toBe('help-fix');
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('TV Fora do Ar');
    expect(el.querySelector('#help-text')?.textContent?.trim()).toBe('A TV não respondeu.');
    // A frase é anunciada pelo alert e o passo, pelo aria-describedby: nenhum dos dois repete o outro.
    expect(el.querySelector('#help-text')?.getAttribute('role')).toBe('alert');
    expect(dialog.getAttribute('aria-describedby')).not.toContain('help-text');
    expect(el.querySelector('#help-fix')?.textContent?.trim()).toBe(
      'Confira se a TV está ligada e na mesma rede do PC.',
    );
  });

  it('offers only "Fechar" when there is nothing to repeat', async () => {
    const { el, button } = await render();
    expect(button('Fechar')).toBeDefined();
    expect(button('Tentar de Novo')).toBeUndefined();
    expect(el.querySelectorAll('button')).toHaveLength(1);
  });

  it('puts the focus on the first control, never on nothing', async () => {
    const { el } = await render({ canRetry: true });
    expect(document.activeElement).toBe(el.querySelector('button'));
  });

  it('"Tentar de Novo" asks for the action again and leaves the sheet', async () => {
    const { button, retried, closed } = await render({ canRetry: true });
    button('Tentar de Novo')!.click();
    expect(retried).toHaveLength(1);
    expect(closed).toHaveLength(0);
  });

  it('"Fechar" leaves without repeating anything', async () => {
    const { button, retried, closed } = await render({ canRetry: true });
    button('Fechar')!.click();
    expect(closed).toHaveLength(1);
    expect(retried).toHaveLength(0);
  });

  it('Esc leaves without repeating anything', async () => {
    const { el, retried, closed } = await render({ canRetry: true });
    el.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(closed).toHaveLength(1);
    expect(retried).toHaveLength(0);
  });

  it('a second tap while the sheet is leaving does nothing', async () => {
    const { button, retried, closed } = await render({ canRetry: true });
    button('Fechar')!.click();
    button('Tentar de Novo')!.click();
    expect(closed).toHaveLength(1);
    expect(retried).toHaveLength(0);
  });

  it('returns the focus to the opener that was handed in, not to the body', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    const fixture = TestBed.createComponent(HelpSheet);
    fixture.componentRef.setInput('help', FAILURE_HELP.timeout);
    fixture.componentRef.setInput('opener', opener);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('button')!.click();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('says nothing after it was destroyed in the middle of its exit', async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const original = HTMLDialogElement.prototype.getAnimations;
    HTMLDialogElement.prototype.getAnimations = () =>
      [{ finished, effect: { getComputedTiming: () => ({ iterations: 1 }) } }] as never;
    try {
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      const { fixture, button, retried, closed } = await render({ canRetry: true });
      (fixture.componentInstance as unknown as { returnFocusTo: Element }).returnFocusTo = opener;
      button('Tentar de Novo')!.click();
      fixture.destroy();
      finish();
      await finished;
      await Promise.resolve();
      expect(retried).toHaveLength(0);
      expect(closed).toHaveLength(0);
      // Uma folha que já saiu do DOM não puxa o foco de volta para quem abriu a anterior.
      expect(document.activeElement).not.toBe(opener);
      opener.remove();
    } finally {
      HTMLDialogElement.prototype.getAnimations = original;
    }
  });

  it('the dialog carries ui-dialog, which owns the motion and the reduced-motion rule', async () => {
    const { el } = await render();
    expect(el.querySelector('dialog')!.classList.contains('ui-dialog')).toBe(true);
  });
});
