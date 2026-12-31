import contract from '../../../../../../contracts/shopping/categories.json';
import {
  CATEGORY_KEYS,
  categorize,
  categoryLabel,
  categoryOf,
  categoryOrder,
  type CategoryKey,
  COMMON_NAMES,
  FALLBACK_CATEGORY,
  isCategory,
  itemEmoji,
  nameWords,
  variantsOf,
  withVariant,
} from './shopping-categories';
import { categoryDrawing } from './shopping-item-icon';
import { CATEGORY_TABLE } from './shopping-categories.data';

describe('the category table', () => {
  it('is the same table the API embeds (contracts/shopping/categories.json)', () => {
    expect({ fallback: contract.fallback, categories: contract.categories }).toEqual(
      CATEGORY_TABLE,
    );
  });

  it('starts in the produce aisle, ends with "Outros" and has a label for each key', () => {
    expect(CATEGORY_KEYS[0]).toBe('hortifruti');
    expect(CATEGORY_KEYS.at(-1)).toBe('outros');
    for (const key of CATEGORY_KEYS) expect(categoryLabel(key)).not.toBe('');
  });
});

describe('categorize (the same cases as ShoppingCategoriesTests on the API)', () => {
  it.each([
    ['Leite', 'laticinios'],
    ['leite integral', 'laticinios'],
    ['Leite condensado', 'mercearia'],
    ['Creme de leite', 'mercearia'],
    ['Papel higiênico', 'higiene'],
    ['Sabão em pó', 'limpeza'],
    ['Sabonete', 'higiene'],
    ['Pão de queijo congelado', 'congelados'],
    ['Pão de queijo', 'padaria'],
    ['Bananas', 'hortifruti'],
    ['OVOS brancos', 'laticinios'],
    ['Água sanitária', 'limpeza'],
    ['Água com gás', 'bebidas'],
    ['Ração de gato', 'pet'],
    ['Fralda G', 'bebe'],
    ['Picanha', 'carnes'],
    ['Salsa', 'hortifruti'],
    ['Sal', 'mercearia'],
    ['Chá gelado', 'bebidas'],
    ['Pilhas AA', 'outros'],
    ['', 'outros'],
  ])('%s → %s', (name, key) => {
    expect(categorize(name)).toBe(key);
  });

  it('a chosen category wins over the name; an unknown section falls back to the name', () => {
    expect(categoryOf({ name: 'Leite', section: 'bebidas' })).toBe('bebidas');
    expect(categoryOf({ name: 'Leite', section: 'Frios' })).toBe('laticinios');
    expect(categoryOf({ name: 'Leite', section: '' })).toBe('laticinios');
  });
});

describe('item helpers', () => {
  it('gives common items an emoji, the longest name first, and none to the unknown', () => {
    expect(itemEmoji('Leite integral')).toBe('🥛');
    expect(itemEmoji('Bananas')).toBe('🍌');
    expect(itemEmoji('Batata doce')).toBe('🍠');
    expect(itemEmoji('Pilhas')).toBeNull();
  });

  it('suggests kinds only for a generic name', () => {
    expect(variantsOf('Leite')).toContain('sem lactose');
    expect(variantsOf('ovos')).toContain('caipira');
    expect(variantsOf('Leite integral')).toEqual([]);
    expect(variantsOf('Pilhas')).toEqual([]);
    expect(withVariant('Leite ', 'sem lactose')).toBe('Leite sem lactose');
  });

  it.each(['constructor', 'Constructors', '__proto__', 'toString', 'valueOf', 'hasOwnProperty'])(
    'has no kinds for a name that every object answers to: %s',
    (name) => {
      expect(variantsOf(name)).toEqual([]);
    },
  );
});

describe('name normalization edges', () => {
  it.each(['', '   ', '\t\n'])('has no words, category, emoji or kinds for %j', (name) => {
    expect(nameWords(name)).toEqual([]);
    expect(categorize(name)).toBe(FALLBACK_CATEGORY);
    expect(itemEmoji(name)).toBeNull();
    expect(variantsOf(name)).toEqual([]);
  });

  it('ignores case, accents, the form of the accents and repeated whitespace', () => {
    expect(nameWords('  PÃO\t\nFrancês ')).toEqual(['pao', 'france']);
    expect(nameWords('Maçã'.normalize('NFD'))).toEqual(['maca']);
    expect(categorize(' cReMe \t dE   LEITE ')).toBe('mercearia');
    expect(itemEmoji('LIMÃO')).toBe('🍋');
    expect(variantsOf('  FEIJÃO ')).toContain('carioca');
  });

  it('drops one final "s", and only from words longer than three letters', () => {
    expect(nameWords('gás uvas chass')).toEqual(['gas', 'uva', 'chas']);
    expect(categorize('Limões')).toBe('hortifruti');
    expect(categorize('Pães')).toBe('padaria');
    expect(variantsOf('Cafés')).toContain('descafeinado');
  });

  it('keeps punctuation as part of the word, as the API does', () => {
    expect(nameWords('Leite, (integral)')).toEqual(['leite,', '(integral)']);
    expect(categorize('Leite, integral')).toBe(FALLBACK_CATEGORY);
    expect(categorize('Couve-flor')).toBe(FALLBACK_CATEGORY);
  });
});

describe('keyword matching edges', () => {
  it('matches only whole words, and a compound only when they are adjacent and in order', () => {
    expect(categorize('Leiteira')).toBe('outros');
    expect(categorize('Creme para leite')).toBe('laticinios');
    expect(categorize('Leite de creme')).toBe('laticinios');
    expect(itemEmoji('Papel muito higiênico')).toBeNull();
  });

  it('prefers more words over more letters, then more letters over table order', () => {
    expect(categorize('Desengordurante pão de forma')).toBe('padaria');
    expect(categorize('Alho detergente')).toBe('limpeza');
    expect(itemEmoji('Sal abacaxi')).toBe('🍍');
  });

  it.each(['Sal uva', 'Uva sal'])(
    'breaks a full tie by table order, not name order: %s',
    (name) => {
      expect(categorize(name)).toBe('hortifruti');
      expect(itemEmoji(name)).toBe('🍇');
    },
  );
});

describe('category keys', () => {
  it('accepts only the exact keys', () => {
    for (const key of CATEGORY_KEYS) expect(isCategory(key)).toBe(true);
    for (const value of [null, undefined, '', ' pet', 'Pet', 'Bebê']) {
      expect(isCategory(value)).toBe(false);
    }
  });

  it('orders by aisle, with the fallback last', () => {
    expect(CATEGORY_KEYS.map(categoryOrder)).toEqual(CATEGORY_KEYS.map((_, index) => index));
    expect(categoryOrder(FALLBACK_CATEGORY)).toBe(CATEGORY_KEYS.length - 1);
  });

  it.each([undefined, null, '', 'Frios', 'Bebidas'])(
    'sorts the missing or unknown key %j before the known ones, which keep their order',
    (value) => {
      const unknown = value as unknown as CategoryKey;
      expect(categoryOrder(unknown)).toBe(-1);

      // Em linhas, não nas chaves soltas: o sort manda `undefined` para o fim sem chamar a comparação.
      const rows = [{ key: 'bebidas' as const }, { key: unknown }, { key: 'padaria' as const }];
      rows.sort((a, b) => categoryOrder(a.key) - categoryOrder(b.key));
      expect(rows.map((row) => row.key)).toEqual([unknown, 'padaria', 'bebidas']);
    },
  );

  it('keeps a chosen "Outros" and does not accept a section in another case', () => {
    expect(categoryOf({ name: 'Leite', section: 'outros' })).toBe('outros');
    expect(categoryOf({ name: 'Leite', section: 'Bebidas' })).toBe('laticinios');
  });

  it.each(['Frios', 'Bebidas', ' pet', 'constructor'])(
    'falls back to "Outros" for an unknown name with the unrecognized section %j',
    (section) => {
      expect(categoryOf({ name: 'Pilhas AA', section })).toBe(FALLBACK_CATEGORY);
    },
  );

  it('returns fallback label and drawing for unknown category at the display boundary', () => {
    // At the display boundary (categoryLabel, categoryDrawing), an unknown key should
    // fall back to the "Outros" category rather than returning undefined.
    const unknownKey = 'categoria-inexistente';
    const fallbackLabel = categoryLabel(FALLBACK_CATEGORY);
    const fallbackDrawing = categoryDrawing(FALLBACK_CATEGORY);

    // @ts-expect-error testing runtime behavior with invalid input
    expect(categoryLabel(unknownKey)).toBe(fallbackLabel);
    // @ts-expect-error testing runtime behavior with invalid input
    expect(categoryDrawing(unknownKey)).toBe(fallbackDrawing);
    // @ts-expect-error testing runtime behavior with invalid input
    expect(categoryLabel(null)).toBe(fallbackLabel);
    // @ts-expect-error testing runtime behavior with invalid input
    expect(categoryDrawing(null)).toBe(fallbackDrawing);
    // @ts-expect-error testing runtime behavior with invalid input
    expect(categoryLabel(undefined)).toBe(fallbackLabel);
    // @ts-expect-error testing runtime behavior with invalid input
    expect(categoryDrawing(undefined)).toBe(fallbackDrawing);
  });
});

describe('suggestions', () => {
  it('collapses repeated whitespace when joining a name and a kind', () => {
    expect(withVariant('  Pão \t ', 'de   forma')).toBe('Pão de forma');
  });

  it('offers common names once each, all of them with a known aisle', () => {
    expect(new Set(COMMON_NAMES.map((name) => nameWords(name).join(' '))).size).toBe(
      COMMON_NAMES.length,
    );
    expect(COMMON_NAMES.filter((name) => categorize(name) === FALLBACK_CATEGORY)).toEqual([]);
  });
});
