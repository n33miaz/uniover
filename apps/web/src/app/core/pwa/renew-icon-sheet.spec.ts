import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RenewIconSheet } from './renew-icon-sheet';

const CODE = 'AbC_123-xyz45678';

function clickAt(dialog: HTMLDialogElement, x: number, y: number): void {
  const at = { button: 0, clientX: x, clientY: y };
  dialog.dispatchEvent(Object.assign(new MouseEvent('pointerdown', at), { isPrimary: true }));
  dialog.dispatchEvent(new MouseEvent('click', at));
}

function holdExitAnimation(dialog: HTMLDialogElement): () => void {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  Object.defineProperty(dialog, 'getAnimations', {
    configurable: true,
    value: () => [
      {
        effect: { getComputedTiming: () => ({ iterations: 1 }) },
        finished,
      } as unknown as Animation,
    ],
  });
  return finish;
}

describe('RenewIconSheet', () => {
  const writeText = vi.fn();
  let opener: HTMLButtonElement;

  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    HTMLDialogElement.prototype.showModal ??= () => undefined;
    HTMLDialogElement.prototype.close ??= () => undefined;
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
    opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
  });
  afterEach(() => {
    opener.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render() {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(RenewIconSheet);
    fixture.componentRef.setInput('app', 'root');
    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const dialog = host.querySelector('dialog')!;
    const field = host.querySelector('input')!;
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const submit = async (text: string) => {
      field.value = text;
      field.dispatchEvent(new Event('input'));
      const event = new Event('submit', { cancelable: true });
      host.querySelector('form')!.dispatchEvent(event);
      await settle();
      return event;
    };
    const close = () => host.querySelector<HTMLButtonElement>('.footer button')!.click();
    return { host, dialog, field, go, closed, settle, submit, close };
  }

  it('opens as a modal', async () => {
    const { dialog } = await render();
    expect(dialog.open).toBe(true);
  });

  it('tells to hold the address when the clipboard refuses it', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    const { host, settle } = await render();
    host.querySelector<HTMLButtonElement>('.copy')!.click();
    await settle();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Não deu para copiar');
  });

  it('tells to hold the address when there is no clipboard', async () => {
    vi.stubGlobal('navigator', {});
    const { host, settle } = await render();
    host.querySelector<HTMLButtonElement>('.copy')!.click();
    await settle();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Não deu para copiar');
  });

  it.each([
    ['nothing', ''],
    ['only spaces', '    '],
    ['one character short', CODE.slice(1)],
    ['one character long', `${CODE}a`],
    ['a sign outside the code', `${CODE.slice(1)}!`],
    ['an accented letter', `${CODE.slice(1)}é`],
    ['a link around the code', `/entrar/qr?codigo=${CODE}`],
  ])('refuses %s and stays open', async (_, text) => {
    const { field, go, closed, submit } = await render();
    const event = await submit(text);
    expect(event.defaultPrevented).toBe(true);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(go).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });

  it('drops the complaint as soon as the field is edited', async () => {
    const { host, field, settle, submit } = await render();
    await submit('abc');
    field.dispatchEvent(new Event('input'));
    await settle();
    expect(field.getAttribute('aria-invalid')).toBe('false');
    expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBe('');
  });

  it('takes line breaks and tabs out of a pasted code', async () => {
    const { go, submit } = await render();
    await submit(`\t${CODE.slice(0, 8)}\u00a0${CODE.slice(8)} `);
    expect(go).toHaveBeenCalledWith(['/entrar/qr'], {
      queryParams: { codigo: CODE },
      state: { newApp: true },
    });
  });

  it('leaves for the confirmation only after the sheet is gone', async () => {
    const { dialog, go, closed, submit } = await render();
    const finish = holdExitAnimation(dialog);
    await submit(CODE);
    expect(go).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(dialog.open).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('goes nowhere with a code sent while the sheet is already closing', async () => {
    const { dialog, go, closed, submit, close } = await render();
    const finish = holdExitAnimation(dialog);
    close();
    await submit(CODE);
    finish();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(go).not.toHaveBeenCalled();
  });

  it('closes once from the button and gives the focus back', async () => {
    const { dialog, go, closed, close } = await render();
    dialog.querySelector('input')!.focus();
    close();
    close();
    expect(dialog.open).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
    expect(go).not.toHaveBeenCalled();
  });

  it('closes on Escape without the native dismissal', async () => {
    const { dialog, closed } = await render();
    const event = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(dialog.open).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('closes on the backdrop, not on the sheet itself', async () => {
    const { dialog, closed } = await render();
    dialog.getBoundingClientRect = () =>
      ({ left: 10, top: 10, right: 300, bottom: 500 }) as DOMRect;
    clickAt(dialog, 50, 50);
    expect(closed).not.toHaveBeenCalled();
    clickAt(dialog, 0, 0);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
