import { Injector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { watchScreenTypingSpot } from './screen-page-typing-spot';

function element(top: number, height: number): HTMLElement {
  const created = document.createElement('div');
  created.getBoundingClientRect = () => new DOMRect(0, top, 300, height);
  return created;
}

function setup(spotTop = 90) {
  const host = document.createElement('div');
  const sources = {
    typing: signal(false),
    hasFrame: signal(true),
    spot: signal<{ top: number } | null>({ top: spotTop }),
  };
  const screenInput = {
    scale: signal(2),
    touching: false,
    syncStage: vi.fn(),
    resetZoom: vi.fn(),
  };
  const image = element(0, 400);
  const frame = element(0, 400);
  const shell = element(0, 400);
  TestBed.runInInjectionContext(() =>
    watchScreenTypingSpot({
      doc: document,
      host,
      injector: TestBed.inject(Injector),
      ...sources,
      image: () => image,
      frame: () => frame,
      shell: () => shell,
      screenInput,
    }),
  );
  TestBed.tick();
  const type = (open: boolean) => {
    sources.typing.set(open);
    TestBed.tick();
    window.dispatchEvent(new Event('resize'));
  };
  const lift = () => host.style.getPropertyValue('--pc-image-lift');
  return { sources, screenInput, type, lift };
}

describe('watchScreenTypingSpot', () => {
  it('keeps the image in place when the spot is already above the margin', () => {
    const { screenInput, type, lift } = setup();
    type(true);
    // The spot sits at 360 px and may go down to 400 minus the margin of 24 px.
    expect(lift()).toBe('');
    expect(screenInput.syncStage).not.toHaveBeenCalled();
  });

  it('lifts a spot below the margin and syncs the touch area', () => {
    const { screenInput, type, lift } = setup(99);
    type(true);
    expect(lift()).toBe('20px');
    expect(screenInput.syncStage).toHaveBeenCalledTimes(1);
    type(false);
    expect(lift()).toBe('');
    expect(screenInput.syncStage).toHaveBeenCalledTimes(2);
  });

  it('leaves alone a spot the person moved out of sight', () => {
    const { type, lift } = setup(120);
    type(true);
    expect(lift()).toBe('');
  });

  it('rests the image when the zoom ends while typing', () => {
    const { screenInput, type, lift } = setup(99);
    type(true);
    screenInput.scale.set(1);
    TestBed.tick();
    expect(screenInput.resetZoom).toHaveBeenCalledTimes(1);
    // Measured again once drawn, with the small image in its place.
    expect(lift()).toBe('20px');
  });
});
