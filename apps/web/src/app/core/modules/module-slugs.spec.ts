import { SCOPED_MODULE_SLUGS } from './module-slugs';

describe('SCOPED_MODULE_SLUGS', () => {
  it('lists the modules that have a manifest and a scope of their own', () => {
    expect(SCOPED_MODULE_SLUGS).toEqual(['tv', 'treino', 'pc']);
  });

  it('holds each slug once, as a single lowercase path segment', () => {
    expect(new Set(SCOPED_MODULE_SLUGS).size).toBe(SCOPED_MODULE_SLUGS.length);
    for (const slug of SCOPED_MODULE_SLUGS) expect(slug).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });
});
