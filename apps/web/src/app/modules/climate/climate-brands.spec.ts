import { CLIMATE_BRANDS, LG_SITE } from './climate-brands';

describe('climate brands', () => {
  it('connects only LG today and shows the others once each', () => {
    expect(CLIMATE_BRANDS.filter(({ ready }) => ready).map(({ name }) => name)).toEqual(['LG']);
    expect(CLIMATE_BRANDS.length).toBeGreaterThan(10);
    expect(new Set(CLIMATE_BRANDS.map(({ name }) => name)).size).toBe(CLIMATE_BRANDS.length);
  });

  it('opens the site of LG over https', () => {
    expect(new URL(LG_SITE.url).protocol).toBe('https:');
  });
});
