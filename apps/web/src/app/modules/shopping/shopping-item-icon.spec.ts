import { TestBed } from '@angular/core/testing';
import { CATEGORY_KEYS } from './shopping-categories';
import { categoryDrawing, ShoppingItemIcon } from './shopping-item-icon';

// The matching rules themselves are covered in shopping-categories.spec.ts; this is what the icon renders.
describe('ShoppingItemIcon', () => {
  function render(name: string, section = '') {
    const fixture = TestBed.createComponent(ShoppingItemIcon);
    fixture.componentRef.setInput('product', { name, section });
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    return {
      fixture,
      host,
      emoji: () => host.querySelector('.emoji')?.textContent ?? null,
      drawing: () => host.querySelector('svg path')?.getAttribute('d') ?? null,
      category: () => host.getAttribute('data-category'),
    };
  }

  it('shows the emoji of a common item instead of a drawing', () => {
    const icon = render('Leite integral');
    expect(icon.emoji()).toBe('🥛');
    expect(icon.drawing()).toBeNull();
    expect(icon.category()).toBe('laticinios');
  });

  it('draws the category of the name when the item has no emoji', () => {
    const icon = render('Desengordurante');
    expect(icon.emoji()).toBeNull();
    expect(icon.drawing()).toBe(categoryDrawing('limpeza'));
    expect(icon.category()).toBe('limpeza');
  });

  it('draws a chosen section over the category of the name', () => {
    const icon = render('Desengordurante', 'bebidas');
    expect(icon.drawing()).toBe(categoryDrawing('bebidas'));
    expect(icon.category()).toBe('bebidas');
  });

  it('takes the emoji from the name even when the chosen section differs', () => {
    const icon = render('Leite', 'bebidas');
    expect(icon.emoji()).toBe('🥛');
    expect(icon.category()).toBe('bebidas');
  });

  it('falls back to the category of the name for an unknown section', () => {
    const icon = render('Desengordurante', 'Frios');
    expect(icon.drawing()).toBe(categoryDrawing('limpeza'));
    expect(icon.category()).toBe('limpeza');
  });

  it('draws "outros" for an unknown item', () => {
    const icon = render('Pilhas AA');
    expect(icon.drawing()).toBe(categoryDrawing('outros'));
    expect(icon.category()).toBe('outros');
  });

  it.each(CATEGORY_KEYS)('draws the section %s', (key) => {
    expect(render('Pilhas', key).drawing()).toBe(categoryDrawing(key));
  });

  it('has a different drawing for each category', () => {
    expect(new Set(CATEGORY_KEYS.map(categoryDrawing)).size).toBe(CATEGORY_KEYS.length);
  });

  it('follows a change of product', () => {
    const icon = render('Leite');
    icon.fixture.componentRef.setInput('product', { name: 'Pilhas', section: '' });
    icon.fixture.detectChanges();
    expect(icon.emoji()).toBeNull();
    expect(icon.drawing()).toBe(categoryDrawing('outros'));
    expect(icon.category()).toBe('outros');
  });

  it('follows a change of section while the name stays the same', () => {
    const icon = render('Desengordurante');
    const choose = (section: string) => {
      icon.fixture.componentRef.setInput('product', { name: 'Desengordurante', section });
      icon.fixture.detectChanges();
    };

    choose('bebidas');
    expect(icon.drawing()).toBe(categoryDrawing('bebidas'));
    expect(icon.category()).toBe('bebidas');

    choose('');
    expect(icon.drawing()).toBe(categoryDrawing('limpeza'));
    expect(icon.category()).toBe('limpeza');
  });

  it('is hidden from assistive technology', () => {
    expect(render('Leite').host.getAttribute('aria-hidden')).toBe('true');
  });
});
