import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { VideoPlayerComponent } from './video-player.component';
import {
  activeCueIndex,
  clampRate,
  clampTime,
  formatPlayerTime,
  frameDuration,
  instagramEmbedUrl,
  instagramPermalink,
  markClip,
} from './video-player.logic';

describe('video-player.logic', () => {
  it('clamps time and rate', () => {
    expect(clampTime(-3, 10)).toBe(0);
    expect(clampTime(12, 10)).toBe(10);
    expect(clampTime(Number.NaN, 10)).toBe(0);
    expect(clampRate(0.1)).toBe(0.5);
    expect(clampRate(5)).toBe(2);
  });

  it('computes frame duration with fallback', () => {
    expect(frameDuration(25)).toBeCloseTo(0.04);
    expect(frameDuration(0)).toBeCloseTo(1 / 30);
  });

  it('keeps clip marks ordered', () => {
    expect(markClip({ start: null, end: 5 }, 'start', 8)).toEqual({ start: 8, end: null });
    expect(markClip({ start: 6, end: null }, 'end', 2)).toEqual({ start: null, end: 2 });
    expect(markClip({ start: 1, end: null }, 'end', 4)).toEqual({ start: 1, end: 4 });
  });

  it('finds the active cue', () => {
    const cues = [
      { start: 1, text: 'a' },
      { start: 4, text: 'b' },
    ];
    expect(activeCueIndex(cues, 0.5)).toBe(-1);
    expect(activeCueIndex(cues, 4)).toBe(1);
  });

  it('formats time', () => {
    expect(formatPlayerTime(65.5)).toBe('1:05.50');
    expect(formatPlayerTime(-1)).toBe('0:00.00');
  });

  it('builds the Instagram embed URL only for instagram reels and posts', () => {
    expect(instagramEmbedUrl('https://www.instagram.com/reel/ABC_1/?igsh=x')).toBe(
      'https://www.instagram.com/reel/ABC_1/embed',
    );
    expect(instagramEmbedUrl('https://instagram.com/user/p/XYZ/')).toBe(
      'https://www.instagram.com/p/XYZ/embed',
    );
    expect(instagramEmbedUrl('https://evil.example/reel/ABC/')).toBeNull();
    expect(instagramEmbedUrl('https://www.youtube.com/watch?v=1')).toBeNull();
    expect(instagramEmbedUrl('nope')).toBeNull();
  });

  it('builds a clean Instagram permalink without tracking parameters', () => {
    expect(instagramPermalink('https://instagram.com/reels/ABC_1/?igsh=x#t')).toBe(
      'https://www.instagram.com/reel/ABC_1/',
    );
    expect(instagramPermalink('http://www.instagram.com/p/XYZ/')).toBeNull();
    expect(instagramPermalink('https://www.youtube.com/watch?v=1')).toBeNull();
  });
});

describe('VideoPlayerComponent', () => {
  let fixture: ComponentFixture<VideoPlayerComponent>;
  let root: HTMLElement;

  function setInputs(inputs: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
    fixture.detectChanges();
  }
  function click(selector: string): void {
    root.querySelector<HTMLButtonElement>(selector)!.click();
    fixture.detectChanges();
  }
  function videoEl(): HTMLVideoElement {
    return root.querySelector('video')!;
  }
  function setDuration(el: HTMLVideoElement, value: number): void {
    Object.defineProperty(el, 'duration', { value, configurable: true });
    el.dispatchEvent(new Event('loadedmetadata'));
    fixture.detectChanges();
  }
  function stubTime(el: HTMLVideoElement, value: number): void {
    el.currentTime = value;
    el.dispatchEvent(new Event('timeupdate'));
    fixture.detectChanges();
  }

  beforeEach(() => {
    fixture = TestBed.createComponent(VideoPlayerComponent);
    root = fixture.nativeElement;
  });

  function externalLink(): HTMLAnchorElement | null {
    return root.querySelector<HTMLAnchorElement>('a.player-external');
  }

  it('links out to Instagram instead of a blocked embed by default', () => {
    setInputs({ mediaUrl: null, sourceUrl: 'https://www.instagram.com/reel/ABC/?igsh=x' });
    expect(root.querySelector('video')).toBeNull();
    expect(root.querySelector('iframe')).toBeNull();
    expect(root.querySelector('.player-badge')).not.toBeNull();
    const link = externalLink()!;
    expect(link.getAttribute('href')).toBe('https://www.instagram.com/reel/ABC/');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.textContent).toContain('Abrir no Instagram');
    expect(link.textContent).toContain('abre em nova aba');
  });

  it('embeds Instagram only when allowed and keeps the external link', () => {
    setInputs({
      mediaUrl: null,
      sourceUrl: 'https://www.instagram.com/reel/ABC/',
      embedAllowed: true,
    });
    expect(root.querySelector('iframe')?.getAttribute('src')).toBe(
      'https://www.instagram.com/reel/ABC/embed',
    );
    expect(externalLink()?.getAttribute('href')).toBe('https://www.instagram.com/reel/ABC/');
  });

  it('says the preview is unavailable for a non-Instagram link without a local file', () => {
    setInputs({ mediaUrl: null, sourceUrl: 'https://www.youtube.com/watch?v=1' });
    expect(root.querySelector('iframe')).toBeNull();
    expect(root.querySelector('video')).toBeNull();
    expect(externalLink()).toBeNull();
    const note = root.querySelector('.player-unavailable')!;
    expect(note.getAttribute('role')).toBe('status');
    expect(note.textContent).toContain('Pré-visualização indisponível');
  });

  it('plays the local file and steps by 5 seconds', () => {
    setInputs({ mediaUrl: 'blob:local', sourceUrl: 'https://www.instagram.com/reel/ABC/' });
    expect(root.querySelector('iframe')).toBeNull();
    const el = videoEl();
    setDuration(el, 60);
    stubTime(el, 10);
    click('.player-forward');
    expect(el.currentTime).toBe(15);
    click('.player-back');
    click('.player-back');
    expect(el.currentTime).toBe(5);
    click('.player-back');
    expect(el.currentTime).toBe(0);
  });

  it('steps one frame using the fps input', () => {
    setInputs({ mediaUrl: 'blob:local', fps: 25 });
    const el = videoEl();
    setDuration(el, 60);
    stubTime(el, 1);
    click('.player-frame-forward');
    expect(el.currentTime).toBeCloseTo(1.04);
    click('.player-frame-back');
    expect(el.currentTime).toBeCloseTo(1);
  });

  it('keeps speed within 0.5x and 2x', () => {
    setInputs({ mediaUrl: 'blob:local' });
    const el = videoEl();
    for (let i = 0; i < 8; i++) click('.player-faster');
    expect(el.playbackRate).toBe(2);
    for (let i = 0; i < 10; i++) click('.player-slower');
    expect(el.playbackRate).toBe(0.5);
  });

  it('seeks from the seek bar', () => {
    setInputs({ mediaUrl: 'blob:local' });
    const el = videoEl();
    setDuration(el, 30);
    const bar = root.querySelector<HTMLInputElement>('.player-seek')!;
    bar.value = '12.5';
    bar.dispatchEvent(new Event('input'));
    expect(el.currentTime).toBe(12.5);
  });

  it('marks the clip with buttons and keyboard shortcuts', () => {
    setInputs({ mediaUrl: 'blob:local' });
    const el = videoEl();
    setDuration(el, 60);
    stubTime(el, 3);
    click('.player-mark-start');
    stubTime(el, 9);
    root
      .querySelector('.player')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    fixture.detectChanges();
    expect(root.querySelector('.player-clip')?.textContent).toContain('0:03.00');
    expect(root.querySelector('.player-clip')?.textContent).toContain('0:09.00');
  });

  it('emits the clip once both marks are set', () => {
    setInputs({ mediaUrl: 'blob:local' });
    const emitted: { start: number; end: number }[] = [];
    fixture.componentInstance.clipMarked.subscribe((clip) => emitted.push(clip));
    const el = videoEl();
    setDuration(el, 60);
    stubTime(el, 3);
    click('.player-mark-start');
    expect(emitted).toEqual([]);
    stubTime(el, 9);
    click('.player-mark-end');
    expect(emitted).toEqual([{ start: 3, end: 9 }]);
  });

  it('seeks when a transcript line is clicked and highlights the active one', () => {
    setInputs({
      mediaUrl: 'blob:local',
      cues: [
        { start: 0, text: 'first' },
        { start: 20, text: 'second' },
      ],
    });
    const el = videoEl();
    setDuration(el, 60);
    const cues = root.querySelectorAll<HTMLButtonElement>('.player-cue');
    cues[1].click();
    fixture.detectChanges();
    expect(el.currentTime).toBe(20);
    expect(root.querySelectorAll('.player-cue')[1].classList).toContain('player-cue--active');
  });
});
