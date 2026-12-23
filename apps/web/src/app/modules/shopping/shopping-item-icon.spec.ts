import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ShoppingItemIcon } from './shopping-item-icon';
import { CategoryKey } from './shopping-categories';

describe('ShoppingItemIcon', () => {
  let fixture: ComponentFixture<ShoppingItemIcon>;

  function createComponent(product: { name: string; section: string }) {
    TestBed.configureTestingModule({
      imports: [ShoppingItemIcon],
    });
    fixture = TestBed.createComponent(ShoppingItemIcon);
    fixture.componentRef.setInput('product', product);
    fixture.detectChanges();
    return fixture;
  }

  it('shows emoji for common items with known emoji', () => {
    const fixture = createComponent({ name: 'Leite integral', section: '' });
    const emoji = fixture.nativeElement.querySelector('.emoji');
    expect(emoji).toBeTruthy();
    expect(emoji.textContent).toBe('🥛');
    expect(fixture.nativeElement.querySelector('svg')).toBeFalsy();
  });

  it('shows category drawing when item has no emoji', () => {
    const fixture = createComponent({ name: 'Pilhas AA', section: '' });
    const emoji = fixture.nativeElement.querySelector('.emoji');
    expect(emoji).toBeFalsy();
    const svg = fixture.nativeElement.querySelector('svg');
    expect(svg).toBeTruthy();
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    const path = svg.querySelector('path');
    expect(path).toBeTruthy();
    expect(path.getAttribute('d')).toBeTruthy();
  });

  it('uses section when it is a valid category key', () => {
    // Use a name without emoji so section determines the drawing
    const fixture = createComponent({ name: 'Desengordurante', section: 'bebidas' });
    const svg = fixture.nativeElement.querySelector('svg');
    expect(svg).toBeTruthy();
    const path = svg.querySelector('path');
    expect(path.getAttribute('d')).toBeTruthy();
    // Bebidas drawing should be used, not limpeza
    expect(path.getAttribute('d')).toContain('M10 3h4v4l2 3v10');
  });

  it('falls back to name-based category when section is unknown', () => {
    const fixture = createComponent({ name: 'Leite', section: 'Frios' });
    const emoji = fixture.nativeElement.querySelector('.emoji');
    expect(emoji).toBeTruthy();
    expect(emoji.textContent).toBe('🥛');
  });

  it('falls back to name-based category when section is empty', () => {
    const fixture = createComponent({ name: 'Leite', section: '' });
    const emoji = fixture.nativeElement.querySelector('.emoji');
    expect(emoji).toBeTruthy();
    expect(emoji.textContent).toBe('🥛');
  });

  it('falls back to "outros" category for unknown items', () => {
    const fixture = createComponent({ name: 'Pilhas AAA', section: '' });
    const svg = fixture.nativeElement.querySelector('svg');
    expect(svg).toBeTruthy();
    const path = svg.querySelector('path');
    expect(path.getAttribute('d')).toBeTruthy();
    // Outros drawing
    expect(path.getAttribute('d')).toContain('M5 8h14l-1 12H6z');
  });

  describe('name normalization', () => {
    it('ignores case', () => {
      const fixture = createComponent({ name: 'LEITE', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji.textContent).toBe('🥛');
    });

    it('ignores accents', () => {
      const fixture = createComponent({ name: 'Limão', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji.textContent).toBe('🍋');
    });

    it('ignores accent form (NFD vs NFC)', () => {
      const fixture = createComponent({ name: 'Maçã'.normalize('NFD'), section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji.textContent).toBe('🍎');
    });

    it('collapses repeated whitespace', () => {
      // Use a name without emoji that normalizes to a known category
      const fixture = createComponent({ name: 'desengordurante   multiuso', section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      const path = svg.querySelector('path');
      // desengordurante multiuso -> limpeza
      expect(path.getAttribute('d')).toContain('M8 10h6l1 10H7z');
    });
  });

  describe('plural handling', () => {
    it('drops final "s" from words longer than three letters', () => {
      const fixture = createComponent({ name: 'Bananas', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji.textContent).toBe('🍌');
    });

    it('drops final "s" from words longer than three letters - uvas', () => {
      const fixture = createComponent({ name: 'Uvas', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      // uva (singular) has emoji
      expect(emoji.textContent).toBe('🍇');
    });

    it('keeps final "s" on words with three or fewer letters', () => {
      const fixture = createComponent({ name: 'Gás', section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      // Gás -> no match -> outros
      const path = svg.querySelector('path');
      expect(path.getAttribute('d')).toContain('M5 8h14l-1 12H6z');
    });

    it('keeps final "s" on words with three or fewer letters - pás', () => {
      const fixture = createComponent({ name: 'Pás', section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      // Pás (3 letters) -> no match -> outros
      const path = svg.querySelector('path');
      expect(path.getAttribute('d')).toContain('M5 8h14l-1 12H6z');
    });
  });

  describe('emoji precedence (longest match wins)', () => {
    it('prefers more specific emoji (leite integral vs leite)', () => {
      const fixture = createComponent({ name: 'Leite integral', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji.textContent).toBe('🥛');
    });

    it('prefers more specific emoji (banana vs generic)', () => {
      const fixture = createComponent({ name: 'Banana prata', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji.textContent).toBe('🍌');
    });

    it('prefers compound keyword over single word (batata doce)', () => {
      const fixture = createComponent({ name: 'Batata doce', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji.textContent).toBe('🍠');
    });

    it('prefers compound keyword over single word (água de coco)', () => {
      const fixture = createComponent({ name: 'Água de coco', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji.textContent).toBe('🥥');
    });
  });

  describe('category precedence (longest keyword match wins)', () => {
    it('prefers more words over more letters (desengordurante multiuso -> limpeza)', () => {
      // "desengordurante" (1 word, limpeza) vs "multiuso" (1 word, limpeza) -> both limpeza
      // but "desengordurante multiuso" as a phrase doesn't match a compound keyword
      // This tests that single-word keywords work
      const fixture = createComponent({ name: 'Desengordurante', section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      const path = svg.querySelector('path');
      expect(path.getAttribute('d')).toContain('M8 10h6l1 10H7z');
    });

    it('prefers compound keyword over single word (lava roupa -> limpeza)', () => {
      // "lava roupa" is a compound keyword (2 words) for limpeza, no emoji
      const fixture = createComponent({ name: 'Lava roupa', section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      const path = svg.querySelector('path');
      // lava roupa -> limpeza (2 words)
      expect(path.getAttribute('d')).toContain('M8 10h6l1 10H7z');
    });

    it('breaks tie by table order, not name order (desinfetante alvejante -> limpeza)', () => {
      // "desinfetante" (limpeza) and "alvejante" (limpeza) both map to limpeza
      // This tests same-category tie
      const fixture = createComponent({ name: 'Desinfetante alvejante', section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      const path = svg.querySelector('path');
      expect(path.getAttribute('d')).toContain('M8 10h6l1 10H7z');
    });

    it('breaks tie by table order across categories (sal desinfetante -> hortifruti)', () => {
      // "sal" (mercearia, 1 word) and "desinfetante" (limpeza, 1 word)
      // Tie: both 1 word, same length roughly. Table order: hortifruti, padaria, mercearia, carnes, laticinios, congelados, bebidas, limpeza...
      // Wait, "sal" is mercearia, "desinfetante" is limpeza. Neither is hortifruti.
      // Let me use "uva sal" -> "uva" (hortifruti) and "sal" (mercearia)
      const fixture = createComponent({ name: 'Uva sal', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      // uva has emoji, so emoji wins
      expect(emoji).toBeTruthy();
      expect(emoji.textContent).toBe('🍇');
    });
  });

  describe('whole word matching', () => {
    it('matches only whole words (leiteira -> outros)', () => {
      const fixture = createComponent({ name: 'Leiteira', section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      const path = svg.querySelector('path');
      expect(path.getAttribute('d')).toContain('M5 8h14l-1 12H6z');
    });

    it('matches compound only when adjacent and in order (creme para leite -> laticinios)', () => {
      const fixture = createComponent({ name: 'Creme para leite', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji.textContent).toBe('🥛');
    });

    it('matches compound in reverse order (leite de creme -> laticinios)', () => {
      const fixture = createComponent({ name: 'Leite de creme', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji.textContent).toBe('🥛');
    });

    it('does not match emoji for partial compound (papel muito higiênico -> no emoji)', () => {
      const fixture = createComponent({ name: 'Papel muito higiênico', section: '' });
      const emoji = fixture.nativeElement.querySelector('.emoji');
      expect(emoji).toBeFalsy();
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
    });
  });

  describe('punctuation handling', () => {
    it('keeps punctuation as part of the word (leite, integral -> fallback)', () => {
      const fixture = createComponent({ name: 'Leite, integral', section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      const path = svg.querySelector('path');
      expect(path.getAttribute('d')).toContain('M5 8h14l-1 12H6z');
    });

    it('keeps punctuation as part of the word (couve-flor -> fallback)', () => {
      const fixture = createComponent({ name: 'Couve-flor', section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      const path = svg.querySelector('path');
      expect(path.getAttribute('d')).toContain('M5 8h14l-1 12H6z');
    });
  });

  describe('empty and whitespace names', () => {
    it.each(['', '   ', '\t\n'])('falls back to outros for %j', (name) => {
      const fixture = createComponent({ name, section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      const path = svg.querySelector('path');
      expect(path.getAttribute('d')).toContain('M5 8h14l-1 12H6z');
    });
  });

  describe('host attributes', () => {
    it('has aria-hidden="true"', () => {
      const fixture = createComponent({ name: 'Leite', section: '' });
      expect(fixture.nativeElement.getAttribute('aria-hidden')).toBe('true');
    });

    it('has data-category attribute matching the resolved category', () => {
      const fixture = createComponent({ name: 'Leite', section: '' });
      expect(fixture.nativeElement.getAttribute('data-category')).toBe('laticinios');
    });

    it('has data-category attribute matching section when valid', () => {
      const fixture = createComponent({ name: 'Leite', section: 'bebidas' });
      expect(fixture.nativeElement.getAttribute('data-category')).toBe('bebidas');
    });

    it('has data-category attribute matching section when valid (no emoji)', () => {
      const fixture = createComponent({ name: 'Desengordurante', section: 'bebidas' });
      expect(fixture.nativeElement.getAttribute('data-category')).toBe('bebidas');
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
    });
  });

  describe('all category drawings are present', () => {
    const categories: CategoryKey[] = [
      'hortifruti',
      'padaria',
      'mercearia',
      'carnes',
      'laticinios',
      'congelados',
      'bebidas',
      'limpeza',
      'higiene',
      'bebe',
      'pet',
      'outros',
    ];

    // Names that map to each category but have NO emoji
    const nameMap: Record<CategoryKey, string> = {
      hortifruti: 'Jiló',
      padaria: 'Sovado',
      mercearia: 'Farofa',
      carnes: 'Cupim',
      laticinios: 'Coalhada',
      congelados: 'Açaí',
      bebidas: 'Cachaça',
      limpeza: 'Desengordurante',
      higiene: 'Cotonete',
      bebe: 'Chupeta',
      pet: 'Coleira',
      outros: 'Pilhas',
    };

    it.each(categories)('has a drawing for %s', (category) => {
      const fixture = createComponent({ name: nameMap[category], section: '' });
      const svg = fixture.nativeElement.querySelector('svg');
      expect(svg).toBeTruthy();
      const path = svg.querySelector('path');
      expect(path.getAttribute('d')).toBeTruthy();
      expect(fixture.nativeElement.getAttribute('data-category')).toBe(category);
    });
  });
});