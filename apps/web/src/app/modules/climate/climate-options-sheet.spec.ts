import { TestBed } from '@angular/core/testing';
import { ClimateOptionsSheet } from './climate-options-sheet';

const OPTIONS = [
  { id: 'cool', label: 'Cool' },
  { id: 'dry', label: 'Dry' },
  { id: 'fan', label: 'Fan' },
];

describe('ClimateOptionsSheet', () => {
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

  async function render(current: unknown = 'dry') {
    const fixture = TestBed.createComponent(ClimateOptionsSheet);
    fixture.componentRef.setInput('heading', 'Mode');
    fixture.componentRef.setInput('options', OPTIONS);
    fixture.componentRef.setInput('current', current);
    const picked = vi.fn();
    const closed = vi.fn();
    fixture.componentInstance.picked.subscribe(picked);
    fixture.componentInstance.closed.subscribe(closed);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const rows = [...el.querySelectorAll<HTMLButtonElement>('.ui-row')];
    return { el, rows, picked, closed };
  }

  it('shows the heading and the options in order in an open dialog', async () => {
    const { el, rows } = await render();

    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Mode');
    expect(rows.map((row) => row.textContent?.trim())).toEqual(['Cool', 'Dry', 'Fan']);
    expect(el.querySelector('dialog')?.open).toBe(true);
  });

  it('marks only the current option with aria-current and the check icon', async () => {
    const { rows } = await render('dry');

    expect(rows.map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true', null]);
    expect(rows.map((row) => row.querySelector('.check')?.classList.contains('on'))).toEqual([
      false,
      true,
      false,
    ]);
  });

  it('marks nothing when the present value is not one of the options', async () => {
    const { el } = await render('auto');

    expect(el.querySelector('[aria-current]')).toBeNull();
    expect(el.querySelector('.check.on')).toBeNull();
  });

  it('emits the id of the picked option and then closes', async () => {
    const { el, rows, picked, closed } = await render();

    rows[2].click();

    expect(picked).toHaveBeenCalledExactlyOnceWith('fan');
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(el.querySelector('dialog')?.open).toBe(false);
  });

  it('emits closed without picking when dismissed', async () => {
    const { el, picked, closed } = await render();

    el.querySelector<HTMLButtonElement>('.x')!.click();

    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(el.querySelector('dialog')?.open).toBe(false);
    expect(picked).not.toHaveBeenCalled();
  });
});
