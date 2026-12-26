import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LocalFood } from '../data/foods/food';
import type { FoodRepository } from '../data/foods/food-repository';
import { FoodSearch } from './food-search';

const rice = { id: '1', name: 'Arroz' } as LocalFood;
const own = { id: '2', name: 'Arroz da casa' } as LocalFood;

function setup() {
  const repository = {
    revision: signal(0),
    searchLocal: vi.fn().mockResolvedValue([rice]),
    searchOnline: vi.fn().mockResolvedValue({ status: 'ok', foods: [rice] }),
  };
  const search = TestBed.runInInjectionContext(
    () => new FoodSearch(repository as unknown as FoodRepository),
  );
  const settle = async () => {
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve));
    TestBed.tick();
  };
  const type = async (query: string) => {
    search.query.set(query);
    await settle();
  };
  return { search, repository, settle, type };
}

describe('FoodSearch', () => {
  it('lists the saved foods for the trimmed text and clears them with the text', async () => {
    const { search, repository, type } = setup();
    await type('  arr ');
    expect(repository.searchLocal).toHaveBeenCalledExactlyOnceWith('arr');
    expect(search.foods()).toEqual([rice]);
    await type('   ');
    expect(search.foods()).toEqual([]);
    expect(repository.searchLocal).toHaveBeenCalledTimes(1);
  });

  it('reads the saved foods again when they change', async () => {
    const { search, repository, settle, type } = setup();
    await type('arr');
    repository.searchLocal.mockResolvedValue([own]);
    repository.revision.set(1);
    await settle();
    expect(search.foods()).toEqual([own]);
  });

  it('empties the list and says it is unavailable when the saved foods cannot be read', async () => {
    const { search, repository, type } = setup();
    await type('arr');
    repository.searchLocal.mockRejectedValue(new Error('db'));
    await type('arro');
    expect(search.foods()).toEqual([]);
    expect(search.state()).toBe('unavailable');
    expect(search.message()).toContain('Não foi possível consultar');
  });

  it.each([
    ['offline', 'Sem conexão'],
    ['rate-limited', 'muitas consultas'],
    ['not-configured', 'não está configurado'],
    ['unavailable', 'Não foi possível consultar'],
  ])('explains a catalog answer of %s', async (status, text) => {
    const { search, repository, type } = setup();
    repository.searchOnline.mockResolvedValue({ status, foods: [] });
    await type('arr');
    await search.searchOnline();
    expect(search.state()).toBe(status);
    expect(search.message()).toContain(text);
  });

  it('says nothing about a query the catalog refuses', async () => {
    const { search, repository, type } = setup();
    repository.searchOnline.mockResolvedValue({ status: 'invalid-query', foods: [] });
    await type('a');
    await search.searchOnline();
    expect(search.state()).toBe('ok');
    expect(search.message()).toBe('');
  });

  it('falls back to the saved foods when the online search throws', async () => {
    const { search, repository, type } = setup();
    await type('arr');
    repository.searchOnline.mockRejectedValueOnce(new Error('network'));
    repository.searchLocal.mockResolvedValue([own]);
    await search.searchOnline();
    expect(search.foods()).toEqual([own]);
    expect(search.state()).toBe('unavailable');
    expect(search.searching()).toBe(false);
  });

  it('stops the wait at once when the text changes during an online search', async () => {
    const { search, repository, type } = setup();
    let release!: (value: { status: string; foods: LocalFood[] }) => void;
    repository.searchOnline.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    await type('arr');
    const online = search.searchOnline();
    expect(search.searching()).toBe(true);
    expect(search.state()).toBe('loading');
    await type('fei');
    expect(search.searching()).toBe(false);
    expect(search.state()).toBe('idle');
    release({ status: 'offline', foods: [own] });
    await online;
    expect(search.foods()).toEqual([rice]);
    expect(search.state()).toBe('idle');
  });

  it('keeps the results still while an own food is saved, and follows changes again after', async () => {
    const { search, repository, settle, type } = setup();
    await type('arr');
    search.holdForOwnFood();
    repository.searchLocal.mockResolvedValue([own]);
    repository.revision.set(1);
    await settle();
    expect(search.foods()).toEqual([rice]);
    search.releaseOwnFood();
    repository.revision.set(2);
    await settle();
    expect(search.foods()).toEqual([own]);
  });

  it('makes the saved food the only result under its own name', async () => {
    const { search, repository, settle, type } = setup();
    await type('arr');
    const request = search.holdForOwnFood();
    expect(search.showOwnFood(request, own)).toBe(true);
    search.releaseOwnFood();
    await settle();
    expect(search.query()).toBe(own.name);
    expect(search.foods()).toEqual([own]);
    expect(search.state()).toBe('ok');
    expect(repository.searchLocal).toHaveBeenCalledTimes(1);
  });

  it('does not show the saved food when another search started meanwhile', async () => {
    const { search, type } = setup();
    await type('arr');
    const request = search.holdForOwnFood();
    await search.searchOnline();
    expect(search.showOwnFood(request, own)).toBe(false);
    expect(search.query()).toBe('arr');
    expect(search.foods()).toEqual([rice]);
  });
});
