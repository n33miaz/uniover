import { TestBed } from '@angular/core/testing';
import { VacuumOptionsSheet } from './vacuum-options-sheet';

const OPTIONS = [
  { id: 'quiet', label: 'Silencioso' },
  { id: 'standard', label: 'Normal' },
  { id: 'turbo', label: 'Turbo' },
];

describe('VacuumOptionsSheet', () => {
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
  });

  afterEach(() => vi.restoreAllMocks());

  async function render(current: unknown = 'standard') {
    const fixture = TestBed.createComponent(VacuumOptionsSheet);
    fixture.componentRef.setInput('heading', 'Potência de sucção');
    fixture.componentRef.setInput('options', OPTIONS);
    fixture.componentRef.setInput('current', current);
    const events: string[] = [];
    fixture.componentInstance.picked.subscribe((id) => events.push(`picked ${id}`));
    fixture.componentInstance.closed.subscribe(() => events.push('closed'));
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const rows = Array.from(el.querySelectorAll<HTMLButtonElement>('button.ui-row'));
    return { el, rows, events };
  }

  const marks = (rows: HTMLButtonElement[]) =>
    rows.map((row) => ({
      current: row.getAttribute('aria-current'),
      checked: row.querySelector('app-tv-icon.check')!.classList.contains('on'),
    }));

  it('opens a dialog with the heading and the options in order', async () => {
    const { el, rows } = await render();

    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(true);
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Potência de sucção');
    expect(rows.map((row) => row.textContent?.trim())).toEqual(['Silencioso', 'Normal', 'Turbo']);
  });

  it('marks only the current option with aria-current and the check icon', async () => {
    const { rows } = await render('standard');

    expect(marks(rows)).toEqual([
      { current: null, checked: false },
      { current: 'true', checked: true },
      { current: null, checked: false },
    ]);
  });

  it('marks no option when the current value is not one of them', async () => {
    const { rows } = await render(null);

    expect(marks(rows)).toEqual(OPTIONS.map(() => ({ current: null, checked: false })));
  });

  it('emits the picked id and then closes the sheet', async () => {
    const { el, rows, events } = await render();

    rows[2].click();

    expect(events).toEqual(['picked turbo', 'closed']);
    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(false);
  });

  it('emits closed without picking when the sheet is dismissed', async () => {
    const { el, events } = await render();

    el.querySelector<HTMLButtonElement>('button[aria-label="Fechar"]')!.click();

    expect(events).toEqual(['closed']);
    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(false);
  });
});
