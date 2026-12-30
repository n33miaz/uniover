import { TestBed } from '@angular/core/testing';
import { ClimateSwitchSheet } from './climate-switch-sheet';
import { makeUnit } from './climate-test-kit';

const NOW = Date.parse('2026-01-01T12:00:00Z');

describe('ClimateSwitchSheet', () => {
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

  async function render(
    units = [makeUnit('living-room'), makeUnit('bedroom')],
    current = 'bedroom',
    holders: Readonly<Record<string, string>> = {},
  ) {
    const fixture = TestBed.createComponent(ClimateSwitchSheet);
    fixture.componentRef.setInput('units', units);
    fixture.componentRef.setInput('current', current);
    fixture.componentRef.setInput('holders', holders);
    fixture.componentRef.setInput('now', NOW);
    const picked = vi.fn();
    const closed = vi.fn();
    fixture.componentInstance.picked.subscribe(picked);
    fixture.componentInstance.closed.subscribe(closed);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement, picked, closed };
  }

  it('marks only the current unit row', async () => {
    const { el } = await render();
    const rows = [...el.querySelectorAll<HTMLButtonElement>('.ui-row')];

    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true']);
    expect(rows.map((row) => row.querySelector('.check')?.classList.contains('on'))).toEqual([
      false,
      true,
    ]);
  });

  it('shows degrees only for online units with a target and the future off time', async () => {
    const online = makeUnit('online', {
      state: { target: 21.5, offInMinutes: 60, readAt: new Date(NOW).toISOString() },
    });
    const offline = makeUnit('offline', { online: false });
    const withoutTarget = makeUnit('no-target', { state: { target: null } });
    const { el } = await render([online, offline, withoutTarget], 'online');
    const rows = [...el.querySelectorAll<HTMLButtonElement>('.ui-row')];

    expect(rows[0].querySelector('.degrees')?.textContent?.trim()).toBe('21,5°');
    expect(rows[0].textContent).toContain('desliga às');
    expect(rows[1].querySelector('.degrees')).toBeNull();
    expect(rows[2].querySelector('.degrees')).toBeNull();
  });

  it('shows the matching holder for a shared unit', async () => {
    const shared = makeUnit('shared-unit', { sharedBy: 'account-1' });
    const { el } = await render([shared], 'shared-unit', { 'account-1': 'Alex' });

    expect(el.querySelector('app-received-from')).not.toBeNull();
    expect(el.querySelector('app-received-from')?.textContent).toContain('Alex');
  });

  it('emits the selected unit id and closes the sheet when a row is clicked', async () => {
    const { el, picked, closed } = await render();
    const dialog = el.querySelector('dialog')!;

    expect(dialog.open).toBe(true);
    el.querySelectorAll<HTMLButtonElement>('.ui-row')[0].click();

    expect(picked).toHaveBeenCalledExactlyOnceWith('living-room');
    expect(dialog.open).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
