import { TestBed } from '@angular/core/testing';
import { VacuumSwitchSheet } from './vacuum-switch-sheet';
import { robotControls } from './vacuum-test-kit';
import type { VacuumUnit } from './vacuum-types';

const unit = (
  id: string,
  name: string,
  controls: VacuumUnit['controls'],
  failure: string | null = null,
): VacuumUnit => ({ id, name, controls, failure });

const UNITS = [
  unit('n1', 'Sala', robotControls()),
  unit('n2', 'Quarto', null),
  unit('n3', 'Cozinha', null, 'offline'),
  unit('n4', 'Varanda', robotControls({ battery: undefined, error: 'leftWheelUp' })),
];

describe('VacuumSwitchSheet', () => {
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

  async function render(units: readonly VacuumUnit[] = UNITS, current = 'n1') {
    const fixture = TestBed.createComponent(VacuumSwitchSheet);
    fixture.componentRef.setInput('units', units);
    fixture.componentRef.setInput('current', current);
    const events: string[] = [];
    fixture.componentInstance.picked.subscribe((id) => events.push(`picked ${id}`));
    fixture.componentInstance.closed.subscribe(() => events.push('closed'));
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const rows = () => Array.from(el.querySelectorAll<HTMLButtonElement>('button.ui-row'));
    return { fixture, el, rows, events };
  }

  const texts = (rows: HTMLButtonElement[], selector: string) =>
    rows.map((row) => row.querySelector(selector)?.textContent?.trim() ?? null);

  it('opens a dialog with one row for each robot, by name and in order', async () => {
    const { el, rows } = await render();

    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(true);
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Escolher o robô');
    expect(texts(rows(), '.ui-row-title')).toEqual(['Sala', 'Quarto', 'Cozinha', 'Varanda']);
  });

  it('says it is reading until a robot answers or fails', async () => {
    const { rows } = await render();

    expect(texts(rows(), '.ui-row-sub')).toEqual([
      'Carregando',
      'Lendo…',
      'Sem conexão',
      'Carregando',
    ]);
  });

  it('shows the battery only for a robot that tells it', async () => {
    const { rows } = await render();

    expect(texts(rows(), '.degrees')).toEqual(['82%', null, null, null]);
  });

  it('shows an empty battery as zero percent', async () => {
    const { rows } = await render([unit('n1', 'Sala', robotControls({ battery: 0 }))]);

    expect(texts(rows(), '.degrees')).toEqual(['0%']);
  });

  it('gives each status dot the phase of its robot', async () => {
    const { rows } = await render();

    expect(
      rows().map((row) =>
        row.querySelector('app-status-dot [data-phase]')?.getAttribute('data-phase'),
      ),
    ).toEqual(['connected', 'connecting', 'offline', 'attention']);
  });

  it('marks only the current robot, and follows it when it changes', async () => {
    const { fixture, rows } = await render(UNITS, 'n2');
    const marks = () =>
      rows().map((row) => [
        row.getAttribute('aria-current'),
        row.querySelector('app-tv-icon.check')!.classList.contains('on'),
      ]);
    const off = [null, false];
    const on = ['true', true];

    expect(marks()).toEqual([off, on, off, off]);

    fixture.componentRef.setInput('current', 'n3');
    await fixture.whenStable();

    expect(marks()).toEqual([off, off, on, off]);
  });

  it('emits the picked robot and then closes the sheet', async () => {
    const { el, rows, events } = await render();

    rows()[2].click();

    expect(events).toEqual(['picked n3', 'closed']);
    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(false);
  });

  it('emits closed without picking when the sheet is dismissed', async () => {
    const { el, events } = await render();

    el.querySelector<HTMLButtonElement>('button[aria-label="Fechar"]')!.click();

    expect(events).toEqual(['closed']);
    expect(el.querySelector('dialog')?.hasAttribute('open')).toBe(false);
  });
});
