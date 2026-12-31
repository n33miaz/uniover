import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { PowerRow, PowerWindow } from '../../shared/ui/power-window';
import { VacuumForget } from './vacuum-forget';
import { VacuumStore } from './vacuum-store';
import type { VacuumUnit } from './vacuum-types';

describe('VacuumForget', () => {
  const forget = vi.fn<VacuumStore['forget']>();

  beforeEach(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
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
    forget.mockReset().mockResolvedValue(null);
    TestBed.configureTestingModule({
      providers: [{ provide: VacuumStore, useValue: { forget } }],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  async function render() {
    const fixture = TestBed.createComponent(VacuumForget);
    fixture.componentRef.setInput('unit', { id: 'n1', name: 'Smart 700' } as VacuumUnit);
    const closed = vi.fn<() => void>();
    fixture.componentInstance.closed.subscribe(closed);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const dialog = el.querySelector('dialog')!;
    const button = el.querySelector<HTMLButtonElement>('button.forget')!;
    const window = fixture.debugElement.query(By.directive(PowerWindow))
      .componentInstance as PowerWindow;
    const row = fixture.debugElement.query(By.directive(PowerRow)).componentInstance as PowerRow;
    const alert = () => el.querySelector('[role=alert]')?.textContent?.trim() ?? null;
    const dismiss = () => dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    return { fixture, dialog, button, window, row, closed, alert, dismiss };
  }

  /** A request that stays in flight until the test answers it. */
  function hold() {
    let answer!: (error: string | null) => void;
    forget.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    return (error: string | null) => answer(error);
  }

  it('asks with the title, the action named after the unit and the hint', async () => {
    const { dialog, button, alert } = await render();

    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.getAttribute('aria-label')).toBe('Esquecer o robô?');
    expect(button.querySelector('.opt-title')?.textContent?.trim()).toBe('Esquecer Smart 700');
    expect(button.querySelector('.opt-hint')?.textContent?.trim()).toBe(
      'Para usar de novo, será preciso conectar outra vez.',
    );
    expect(alert()).toBeNull();
    expect(forget).not.toHaveBeenCalled();
  });

  it('follows a change of unit in the action label', async () => {
    const { fixture, button } = await render();

    fixture.componentRef.setInput('unit', { id: 'n2', name: 'Smart 900' } as VacuumUnit);
    await fixture.whenStable();
    button.click();

    expect(button.querySelector('.opt-title')?.textContent?.trim()).toBe('Esquecer Smart 900');
    expect(forget).toHaveBeenCalledExactlyOnceWith('n2');
  });

  it('stays busy while the request is in flight and closes on success', async () => {
    const answer = hold();
    const { fixture, dialog, button, closed, dismiss } = await render();

    button.click();
    await fixture.whenStable();

    expect(forget).toHaveBeenCalledExactlyOnceWith('n1');
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    dismiss();
    expect(closed).not.toHaveBeenCalled();
    expect(dialog.hasAttribute('open')).toBe(true);

    answer(null);
    await fixture.whenStable();

    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(dialog.hasAttribute('open')).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('ignores a second choice while busy', async () => {
    const answer = hold();
    const { fixture, row } = await render();

    // Emitted on the row itself: a disabled button would hide the guard of the component.
    row.chosen.emit();
    row.chosen.emit();

    expect(forget).toHaveBeenCalledTimes(1);
    answer(null);
    await fixture.whenStable();
  });

  it('ignores a choice once the window is leaving', async () => {
    const { window, row } = await render();

    window.leave();
    row.chosen.emit();

    expect(forget).not.toHaveBeenCalled();
  });

  it('keeps the window open with the error and clears it on the next try', async () => {
    forget.mockResolvedValueOnce('Tente de novo.');
    const { fixture, dialog, button, closed, alert } = await render();

    button.click();
    await fixture.whenStable();

    expect(alert()).toBe('Tente de novo.');
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(button.disabled).toBe(false);
    expect(closed).not.toHaveBeenCalled();

    const answer = hold();
    button.click();
    await fixture.whenStable();

    expect(alert()).toBeNull();

    answer(null);
    await fixture.whenStable();

    expect(forget).toHaveBeenCalledTimes(2);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('emits closed when the window is dismissed, without forgetting', async () => {
    const { dialog, closed, dismiss } = await render();

    dismiss();

    expect(closed).toHaveBeenCalledTimes(1);
    expect(dialog.hasAttribute('open')).toBe(false);
    expect(forget).not.toHaveBeenCalled();
  });
});
