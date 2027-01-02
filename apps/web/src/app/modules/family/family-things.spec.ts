import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Offer, Share } from './family-api';
import { FamilyThings } from './family-things';

@Component({
  imports: [FamilyThings],
  template: '<app-family-things [offers]="offers()" [kind]="kind()" [(shares)]="shares" />',
})
class FamilyThingsHost {
  readonly offers = signal<readonly Offer[]>([]);
  readonly kind = signal<'family' | 'guest'>('family');
  readonly shares = signal<readonly Share[]>([]);
}

const offer = (module: string, names: string[], scopes: string[] = ['control']): Offer => ({
  module,
  scopes,
  things: names.map((name, index) => ({ id: `${module}-${index + 1}`, name })),
});

describe('FamilyThings', () => {
  function show(
    offers: readonly Offer[],
    shares: readonly Share[] = [],
    kind: 'family' | 'guest' = 'family',
  ) {
    const fixture = TestBed.createComponent(FamilyThingsHost);
    fixture.componentInstance.offers.set(offers);
    fixture.componentInstance.shares.set(shares);
    fixture.componentInstance.kind.set(kind);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    return { element, fixture, shares: fixture.componentInstance.shares };
  }

  function switches(element: HTMLElement): HTMLInputElement[] {
    return Array.from(element.querySelectorAll<HTMLInputElement>('input[role="switch"]'));
  }

  it('renders only non-empty offers and uses the module title for whole and single offers', () => {
    const view = show([
      offer('module:tv', ['Living room TV', 'Bedroom TV']),
      offer('module:climate', ['Air conditioner']),
      offer('module:shopping', ['Shopping list']),
    ]);

    expect(switches(view.element)).toHaveLength(3);
    expect(
      Array.from(view.element.querySelectorAll('.ui-row-title'), (node) =>
        node.textContent?.trim(),
      ),
    ).toEqual(['Todas as TVs', 'Air conditioner', 'Lista de compras']);
  });

  it('toggles a whole module and updates shares', () => {
    const view = show([offer('module:tv', ['Living room TV', 'Bedroom TV'], ['control', 'power'])]);
    const toggle = switches(view.element)[0];

    toggle.click();
    expect(view.shares()).toEqual([
      { module: 'module:tv', itemId: null, scopes: ['control', 'power'] },
    ]);
    toggle.click();
    expect(view.shares()).toEqual([]);
  });

  it('expands multiple things and toggles each selection in shares', () => {
    const tvs = offer('module:tv', ['Living room TV', 'Bedroom TV'], ['control', 'power']);
    const view = show([tvs], [{ module: tvs.module, itemId: null, scopes: tvs.scopes }]);

    expect(switches(view.element)).toHaveLength(1);
    view.element.querySelector<HTMLButtonElement>('button')!.click();
    view.fixture.detectChanges();
    const [livingRoom, bedroom] = switches(view.element).slice(1);
    expect(livingRoom.checked).toBe(true);
    expect(bedroom.checked).toBe(true);

    livingRoom.click();
    expect(view.shares()).toEqual([
      { module: tvs.module, itemId: `${tvs.module}-2`, scopes: tvs.scopes },
    ]);
    bedroom.click();
    expect(view.shares()).toEqual([]);
  });

  it('shows offered PC options and updates scopes when they change', () => {
    const pc = offer('module:pc', ['Desk'], ['control', 'screen', 'power']);
    const view = show([pc], [{ module: pc.module, itemId: null, scopes: ['control'] }]);
    const inputs = switches(view.element);

    expect(
      Array.from(view.element.querySelectorAll('.ui-row-title'), (node) =>
        node.textContent?.trim(),
      ),
    ).toEqual(['Desk', 'Ver a tela', 'Desligar']);
    inputs[1].click();
    expect(view.shares()[0].scopes).toEqual(['control', 'screen']);
    inputs[2].click();
    expect(view.shares()[0].scopes).toEqual(['control', 'screen', 'power']);
    inputs[1].click();
    expect(view.shares()[0].scopes).toEqual(['control', 'power']);
  });

  it('shows the later subtitle only for family whole-module shares or no selection', () => {
    const air = offer('module:climate', ['Air conditioner']);
    const none = show([air]);
    expect(none.element.textContent).toContain('E o que vier depois');

    const all = show([air], [{ module: air.module, itemId: null, scopes: air.scopes }]);
    expect(all.element.textContent).toContain('E o que vier depois');

    const guest = show([air], [], 'guest');
    expect(guest.element.textContent).not.toContain('E o que vier depois');
  });

  it('offers the robot vacuums, all of them or chosen ones, to use', () => {
    const robots = offer('module:vacuum', ['Living room robot', 'Bedroom robot'], ['use']);
    const view = show([robots]);
    expect(view.element.querySelector('.ui-row-title')?.textContent).toBe('Todos os aspiradores');
    switches(view.element)[0].click();
    expect(view.shares()).toEqual([{ module: robots.module, itemId: null, scopes: ['use'] }]);

    const pick = view.element.querySelector<HTMLButtonElement>('button')!;
    expect(pick.textContent?.trim()).toBe('Escolher aspiradores');
    pick.click();
    view.fixture.detectChanges();
    // All of them, and the two things: there is no option of a power or of a screen.
    expect(switches(view.element)).toHaveLength(3);
    switches(view.element)[1].click();
    expect(view.shares()).toEqual([
      { module: robots.module, itemId: 'module:vacuum-2', scopes: ['use'] },
    ]);
  });

  it('names the only robot vacuum there is', () => {
    const view = show([offer('module:vacuum', ['Living room robot'], ['use'])]);
    expect(view.element.querySelector('.ui-row-title')?.textContent).toBe('Living room robot');
    expect(view.element.textContent).toContain('E o que vier depois');
  });

  it('a thing tapped twice fast ends closed', () => {
    const view = show([offer('module:tv', ['Living room TV', 'Bedroom TV'])]);
    const choose = view.element.querySelector<HTMLButtonElement>('button')!;
    choose.click();
    choose.click();
    view.fixture.detectChanges();
    expect(choose.getAttribute('aria-expanded')).toBe('false');
    expect(switches(view.element)).toHaveLength(1);
  });

  it('draws the icon of each module, out of what is read aloud', () => {
    const view = show([
      offer('module:tv', ['Living room TV']),
      offer('module:pc', ['Desk']),
      offer('module:climate', ['Air conditioner']),
      offer('module:shopping', ['Shopping list']),
    ]);
    const icons = [...view.element.querySelectorAll('.ui-row > .ui-tile svg')];
    expect(icons).toHaveLength(4);
    for (const icon of icons) {
      expect(icon.getAttribute('aria-hidden')).toBe('true');
      expect(icon.children.length).toBeGreaterThan(0);
    }
  });
});
