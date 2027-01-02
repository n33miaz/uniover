import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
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

  it('leaves the sheet behind when the person navigates elsewhere', async () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: 'outra', children: [] }])],
    });
    const { el, settle, help } = await render();
    const retry = vi.fn();
    help.open({ kind: 'timeout', retry });
    await settle();
    expect(el.querySelector('dialog')).not.toBeNull();
    await TestBed.inject(Router).navigateByUrl('/outra');
    await settle();
    expect(el.querySelector('dialog')).toBeNull();
    expect(retry).not.toHaveBeenCalled();
  });

  it('also drops a sheet opened in the middle of the navigation', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: 'outra',
            children: [],
            canActivate: [
              () => {
                TestBed.inject(FailureHelpService).open({
                  kind: 'timeout',
                  retry: () => undefined,
                });
                return true;
              },
            ],
          },
        ]),
      ],
    });
    const { el, settle } = await render();
    await TestBed.inject(Router).navigateByUrl('/outra');
    await settle();
    expect(el.querySelector('dialog')).toBeNull();
  });

  describe('a sheet whose cause ends', () => {
    const waiting = { kind: 'timeout', until: 'pc-back' } as const;

    it('leaves by itself, repeats nothing and returns the focus', async () => {
      const trigger = document.createElement('button');
      document.body.appendChild(trigger);
      trigger.focus();
      const { el, settle, help } = await render();
      const retry = vi.fn();
      help.open({ ...waiting, retry });
      await settle();
      expect(document.activeElement).not.toBe(trigger);
      help.ended('pc-back');
      await settle();
      await settle();
      expect(el.querySelector('dialog')).toBeNull();
      expect(help.view()).toBeNull();
      expect(retry).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(trigger);
      trigger.remove();
    });

    it('goes down with the movement of "Fechar"', async () => {
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => (finish = resolve));
      const original = HTMLDialogElement.prototype.getAnimations;
      HTMLDialogElement.prototype.getAnimations = () =>
        [{ finished, effect: { getComputedTiming: () => ({ iterations: 1 }) } }] as never;
      try {
        const { el, settle, help } = await render();
        help.open(waiting);
        await settle();
        help.ended('pc-back');
        await settle();
        expect(el.querySelector('dialog')?.classList.contains('closing')).toBe(true);
        finish();
        await finished;
        await settle();
        await settle();
        expect(el.querySelector('dialog')).toBeNull();
      } finally {
        HTMLDialogElement.prototype.getAnimations = original;
      }
    });

    it('leaves even when the cause ends before it is drawn', async () => {
      const { el, settle, help } = await render();
      help.open(waiting);
      help.ended('pc-back');
      await settle();
      await settle();
      expect(el.querySelector('dialog')).toBeNull();
      expect(help.view()).toBeNull();
    });

    it('a sheet of another cause stays', async () => {
      const { el, settle, help } = await render();
      help.open({ kind: 'timeout' });
      help.ended('pc-back');
      await settle();
      expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(true);
    });

    it('a failure opened after the end is not closed by it', async () => {
      const { el, settle, help } = await render();
      help.open(waiting);
      await settle();
      help.ended('pc-back');
      help.open(waiting);
      await settle();
      await settle();
      expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(true);
    });
  });

  describe('a new failure while the sheet is still going down', () => {
    let finish!: () => void;
    let finished!: Promise<void>;
    const original = HTMLDialogElement.prototype.getAnimations;

    beforeEach(() => {
      finished = new Promise<void>((resolve) => (finish = resolve));
      HTMLDialogElement.prototype.getAnimations = () =>
        [{ finished, effect: { getComputedTiming: () => ({ iterations: 1 }) } }] as never;
    });
    afterEach(() => {
      HTMLDialogElement.prototype.getAnimations = original;
    });

    it('"Fechar" of the old sheet does not wipe the new failure', async () => {
      const { el, settle, button, help } = await render();
      help.open({ kind: 'timeout' });
      await settle();
      button('Fechar')!.click();
      help.open({ kind: 'forbidden' });
      await settle();
      finish();
      await finished;
      await settle();
      expect(help.view()?.help.title).toBe('Sem Permissão');
      expect(el.querySelector('h2')?.textContent?.trim()).toBe('Sem Permissão');
    });

    it('"Tentar de Novo" of the old sheet never repeats the action of the new failure', async () => {
      const { settle, button, help } = await render();
      const retryOld = vi.fn();
      const retryNew = vi.fn();
      help.open({ kind: 'timeout', retry: retryOld });
      await settle();
      button('Tentar de Novo')!.click();
      help.open({ kind: 'network', retry: retryNew });
      await settle();
      finish();
      await finished;
      await settle();
      expect(retryNew).not.toHaveBeenCalled();
      expect(help.view()?.help.title).toBe('Sem Internet');
    });
  });

  it('opening the same request twice draws a fresh sheet', async () => {
    const { el, settle, help } = await render();
    const request = { kind: 'timeout' as const };
    help.open(request);
    await settle();
    const first = el.querySelector('dialog');
    help.open(request);
    await settle();
    expect(el.querySelector('dialog')).not.toBe(first);
  });

  it('a replacement sheet returns the focus to the first opener', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    const { settle, button, help } = await render();
    help.open({ kind: 'timeout' });
    await settle();
    help.open({ kind: 'forbidden' });
    await settle();
    button('Fechar')!.click();
    await settle();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });
});
