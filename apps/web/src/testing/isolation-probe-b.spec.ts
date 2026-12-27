import { SCOPED_MODULE_SLUGS } from '../app/core/modules/module-slugs';

// Has a twin with the same content: on one worker, whichever runs second fails if the first left anything behind.
describe('isolation between unit test files', () => {
  it('starts without the state of the file before', () => {
    const mark = 'isolationProbe';
    expect(Reflect.has(window, mark)).toBe(false);
    expect(Reflect.has(SCOPED_MODULE_SLUGS, mark)).toBe(false);
    expect(localStorage.getItem(mark)).toBeNull();

    Reflect.set(window, mark, true);
    Reflect.set(SCOPED_MODULE_SLUGS, mark, true);
    localStorage.setItem(mark, 'true');
    expect(Reflect.has(SCOPED_MODULE_SLUGS, mark)).toBe(true);
  });
});
