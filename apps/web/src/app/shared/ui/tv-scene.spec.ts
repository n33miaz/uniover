import { TestBed } from '@angular/core/testing';
import { TvScene, TvSceneName } from './tv-scene';

describe('TvScene', () => {
  async function render(inputs: Record<string, unknown>) {
    const fixture = TestBed.createComponent(TvScene);
    const set = async (values: Record<string, unknown>) => {
      for (const [name, value] of Object.entries(values)) {
        fixture.componentRef.setInput(name, value);
      }
      await fixture.whenStable();
    };
    await set(inputs);
    return { host: fixture.nativeElement as HTMLElement, set };
  }

  it('is only a picture, and says its scene and place on the host', async () => {
    const { host } = await render({ scene: 'preview' });
    expect(host.getAttribute('aria-hidden')).toBe('true');
    expect(host.dataset['scene']).toBe('preview');
    expect(host.dataset['pose']).toBe('middle');
  });

  it('keeps every part in place when the scene changes', async () => {
    const { host, set } = await render({ scene: 'allow', pose: 'top' });
    const parts = () =>
      ['.big', '.ask', '.code', '.beam', '.time', '.remote'].map((part) =>
        host.querySelector(part),
      );
    const before = parts();
    expect(before).not.toContain(null);
    await set({ scene: 'done', pose: 'middle' });
    expect(parts().every((part, at) => part === before[at])).toBe(true);
    expect(host.querySelectorAll('.bit')).toHaveLength(14);
  });

  it.each<[TvSceneName, number]>([
    ['preview', 0],
    ['allow', 0],
    ['off', 0],
    ['code', 0],
    ['link', 0],
    ['search', 1],
    ['locked', 1],
    ['done', 1],
    ['silent', 1],
    ['update', 1],
    ['expired', 1],
    ['failed', 1],
  ])('shows on the screen of %s %i mark', async (scene, marks) => {
    const { host } = await render({ scene });
    expect(host.querySelectorAll('.mark.on')).toHaveLength(marks);
  });

  it.each([
    [1, 0],
    [0.5, 18],
    [0, 36],
  ])('with %s of the time left, %i pieces of the line are gone', async (left, gone) => {
    const { host } = await render({ scene: 'allow', left });
    expect(host.querySelectorAll('.piece')).toHaveLength(36);
    expect(host.querySelectorAll('.piece.gone')).toHaveLength(gone);
  });
});
