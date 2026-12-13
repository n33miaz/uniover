import { TestBed } from '@angular/core/testing';
import { FailureHelpHost } from './failure-help-host';
import { FailureHelpService } from './failure-help.service';

describe('FailureHelpHost', () => {
  async function render() {
    const fixture = TestBed.createComponent(FailureHelpHost);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const button = (text: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === text,
      );
    return { fixture, el, settle, button, help: TestBed.inject(FailureHelpService) };
  }

  it('draws nothing while no action has failed', async () => {
    const { el } = await render();
    expect(el.querySelector('dialog')).toBeNull();
  });

  it('opens the sheet when an action fails', async () => {
    const { el, settle, help } = await render();
    help.open({ kind: 'forbidden' });
    await settle();
    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(true);
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Sem Permissão');
  });

  it('"Tentar de Novo" closes the sheet and calls the action again', async () => {
    const { el, settle, button, help } = await render();
    const retry = vi.fn();
    help.open({ kind: 'timeout', retry });
    await settle();
    button('Tentar de Novo')!.click();
    await settle();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(el.querySelector('dialog')).toBeNull();
  });

  it('"Fechar" closes the sheet and repeats nothing', async () => {
    const { el, settle, button, help } = await render();
    const retry = vi.fn();
    help.open({ kind: 'timeout', retry });
    await settle();
    button('Fechar')!.click();
    await settle();
    expect(retry).not.toHaveBeenCalled();
    expect(el.querySelector('dialog')).toBeNull();
  });

  it('a failure that comes back after the retry opens the sheet again', async () => {
    const { el, settle, button, help } = await render();
    const retry = vi.fn(() => help.open({ kind: 'timeout', retry }));
    help.open({ kind: 'timeout', retry });
    await settle();
    button('Tentar de Novo')!.click();
    await settle();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(true);
  });
});
