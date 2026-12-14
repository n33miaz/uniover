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
    // `M x0 y0 A r r 0 0 1 x1 y1`: os dois pontos do arco, com x e y, e o raio.
    const arc = (d: string): number[] => {
      const match = /^M(-?[\d.]+) (-?[\d.]+)A(-?[\d.]+) (-?[\d.]+) 0 0 1 (-?[\d.]+) (-?[\d.]+)$/.exec(d);
      expect(match, d).not.toBeNull();
      return match!.slice(1).map(Number);
    };
    const [ax0, ay0, ar, , ax1, ay1] = arc(a.arc);
    const [bx0, by0, br, , bx1, by1] = arc(b.arc);
    expect(br).toBe(ar);
    // Em torno do centro (400, 400) a segunda é a primeira espelhada pelo ponto, nos dois extremos.
    for (const [mine, mirrored] of [
      [ax0, bx0],
      [ay0, by0],
      [ax1, bx1],
      [ay1, by1],
    ]) {
      expect(mirrored).toBeCloseTo(800 - mine, 1);
    }
    // As pontas também: cada vértice da segunda é o da primeira girado 180 graus.
    const points = (d: string): number[] => d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    const headA = points(a.head);
    const headB = points(b.head);
    expect(headB.length).toBe(headA.length);
    headA.forEach((value, index) => expect(headB[index]).toBeCloseTo(800 - value, 1));
  });
});
