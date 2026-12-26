import { Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { TvPeopleChanges, TvPerson } from './tv-people';
import { TvPeopleAsk } from './tv-people-ask';

const person = (id: string, name: string): TvPerson => ({
  id,
  name,
  uses: true,
  paused: false,
  opensTv: true,
});

const PEOPLE = [person('a', 'Alice'), person('b', 'Bruno'), person('c', '')];

@Component({
  imports: [TvPeopleAsk],
  template: `
    <app-tv-people-ask
      [people]="people()"
      [changes]="changes()"
      (confirmed)="confirmed.push($event)"
    >
      <button type="button" class="primary" i18n>Salvar</button>
    </app-tv-people-ask>
  `,
})
class Host {
  readonly people = signal<readonly TvPerson[] | null>(PEOPLE);
  readonly changes = signal<TvPeopleChanges>(new Map());
  readonly confirmed: boolean[] = [];
  readonly ask = viewChild.required(TvPeopleAsk);
}

describe('TvPeopleAsk', () => {
  async function render(changes: [string, boolean][] = []) {
    const fixture = TestBed.createComponent(Host);
    const host = fixture.componentInstance;
    host.changes.set(new Map(changes));
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const button = (label: string) =>
      [...root.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
    return {
      host,
      root,
      button,
      settle: () => fixture.whenStable(),
      start: async () => {
        host.ask().start();
        await fixture.whenStable();
      },
      press: async (label: string) => {
        button(label)!.click();
        await fixture.whenStable();
      },
      question: () => root.querySelector('.ask p')?.textContent?.trim() ?? null,
    };
  }

  it('shows the projected content and asks nothing until it starts', async () => {
    const { host, button, question } = await render([['a', false]]);

    expect(button('Salvar')).toBeDefined();
    expect(question()).toBeNull();
    expect(host.confirmed).toEqual([]);
  });

  it.each<[string, [string, boolean][]]>([
    ['nothing changed', []],
    ['people are only added', [['a', true]]],
    ['the removed account is not in the list', [['unknown', false]]],
  ])('confirms at once, without asking, when %s', async (_, changes) => {
    const { host, start, question } = await render(changes);

    await start();

    expect(host.confirmed).toEqual([false]);
    expect(question()).toBeNull();
  });

  it('confirms at once while the list is not there', async () => {
    const { host, start, settle, question } = await render([['a', false]]);
    host.people.set(null);
    await settle();

    await start();

    expect(host.confirmed).toEqual([false]);
    expect(question()).toBeNull();
  });

  it('puts a labelled question in place of the content before confirming', async () => {
    const { host, root, button, start, question } = await render([
      ['a', false],
      ['b', true],
    ]);

    await start();

    expect(question()).toBe('Tirar Alice desta TV?');
    expect(root.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(
      'Tirar Alice desta TV?',
    );
    expect(button('Salvar')).toBeUndefined();
    expect(host.confirmed).toEqual([]);
  });

  it('counts who leaves when it is more than one person', async () => {
    const { start, question } = await render([
      ['a', false],
      ['b', false],
      ['unknown', false],
    ]);

    await start();

    expect(question()).toBe('Tirar 2 pessoas desta TV?');
  });

  it('names an account the server could not name', async () => {
    const { start, question } = await render([['c', false]]);

    await start();

    expect(question()).toBe('Tirar Conta sem nome desta TV?');
  });

  it('emits true and brings the content back when the removal is confirmed', async () => {
    const { host, button, start, press, question } = await render([['a', false]]);
    await start();

    await press('Tirar');

    expect(host.confirmed).toEqual([true]);
    expect(question()).toBeNull();
    expect(button('Salvar')).toBeDefined();
  });

  it('emits nothing when the person goes back', async () => {
    const { host, button, start, press, question } = await render([['a', false]]);
    await start();

    await press('Voltar');

    expect(host.confirmed).toEqual([]);
    expect(question()).toBeNull();
    expect(button('Salvar')).toBeDefined();
  });

  it('drops the question when the changes are replaced, even if someone still leaves', async () => {
    const { host, button, start, settle, question } = await render([['a', false]]);
    await start();

    host.changes.set(new Map([['b', false]]));
    await settle();

    expect(host.ask().asking()).toBe(false);
    expect(question()).toBeNull();
    expect(button('Salvar')).toBeDefined();
    expect(host.confirmed).toEqual([]);
  });
});
