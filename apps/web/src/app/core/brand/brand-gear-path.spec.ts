import { BRAND_GEAR, brandGearPath, updateArrowPaths } from './brand-state';

describe('brand drawings', () => {
  it('draws the gear from one rule: equal teeth around a round hole', () => {
    const path = brandGearPath();
    // Cada dente tem um segmento de subida, o topo e a descida: 3 linhas por dente, e 1 arco entre dentes.
    expect(path.match(/L/g)?.length).toBe(BRAND_GEAR.teeth * 3);
    expect(path.match(/A/g)?.length).toBe(BRAND_GEAR.teeth + 2);
    // Um engrenagem com outro número de dentes muda o desenho; o resultado é sempre fechado.
    expect(brandGearPath({ ...BRAND_GEAR, teeth: 6 }).match(/L/g)?.length).toBe(18);
    expect(path.split('Z').length - 1).toBe(2);
  });

  it('keeps the gear inside its 24 grid', () => {
    const numbers = brandGearPath()
      .match(/-?\d+\.\d+/g)!
      .map(Number);
    expect(Math.min(...numbers)).toBeGreaterThan(0.5);
    expect(Math.max(...numbers)).toBeLessThan(23.5);
  });

  it('makes the two update arrows the same drawing turned 180 degrees', () => {
    const [a, b] = updateArrowPaths();
    expect(a.arc).not.toBe(b.arc);
    const first = a.arc.match(/-?\d+\.\d+/g)!.map(Number);
    const second = b.arc.match(/-?\d+\.\d+/g)!.map(Number);
    // Em torno do centro (400, 400) a segunda é a primeira espelhada pelo ponto.
    expect(second[0]).toBeCloseTo(800 - first[0], 1);
    expect(second[1]).toBeCloseTo(800 - first[1], 1);
  });
});
