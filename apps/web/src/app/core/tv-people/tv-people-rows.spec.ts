import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { TvPeopleChanges, TvPerson } from './tv-people';
import { nameOf, TvPeopleRows } from './tv-people-rows';

const person = (overrides: Partial<TvPerson> = {}): TvPerson => ({
  id: 'person-1',
  name: 'Alice',
  uses: false,
  paused: false,
  opensTv: true,
  ...overrides,
});

@Component({
  imports: [TvPeopleRows],
  template: `
    <app-tv-people-rows
      [people]="people()"
      [(changes)]="changes"
      [disabled]="disabled()"
    />
  `,
})
class Host {
  readonly people = signal<readonly TvPerson[]>([
    person(),
    person({ id: 'person-2', name: 'Bruno' }),
  ]);
  readonly changes = signal<TvPeopleChanges>(new Map());
  readonly disabled = signal(false);
}

describe('nameOf', () => {
  it('returns the person name when present', () => {
    expect(nameOf(person())).toBe('Alice');
  });

  it('returns the fallback when the person name is empty', () => {
    expect(nameOf(person({ name: '' }))).toBe('Conta sem nome');
  });
});

describe('TvPeopleRows', () => {
  async function render(disabled = false) {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(Host);
    const host = fixture.componentInstance;
    host.disabled.set(disabled);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const switches = () => [...root.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
    return { fixture, host, root, switches };
  }

  it('renders a row for each provided person', async () => {
    const { root, switches } = await render();

    expect(root.querySelectorAll('li')).toHaveLength(2);
    expect(
      [...root.querySelectorAll('.ui-row-title.name')].map((item) => item.textContent?.trim()),
    ).toEqual(['Alice', 'Bruno']);
    expect(switches().map((control) => control.checked)).toEqual([false, false]);
  });

  it('adds a change when a switch differs from the person value', async () => {
    const { fixture, host, switches } = await render();
    const control = switches()[0]!;
    control.checked = true;
    control.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    expect(host.changes().get('person-1')).toBe(true);
  });

  it('removes a change when a switch matches the person value again', async () => {
    const { fixture, host, switches } = await render();
    host.changes.set(new Map([['person-1', true]]));
    fixture.detectChanges();
    const control = switches()[0]!;
    control.checked = false;
    control.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    expect(host.changes().has('person-1')).toBe(false);
  });

  it('disables the switch controls when disabled is true', async () => {
    const { switches } = await render(true);

    expect(switches().every((control) => control.disabled)).toBe(true);
  });
});
