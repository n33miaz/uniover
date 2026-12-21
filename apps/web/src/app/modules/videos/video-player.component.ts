import {
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import {
  type ClipMarks,
  DEFAULT_FPS,
  RATE_STEP,
  SEEK_STEP_SECONDS,
  type TranscriptCue,
  activeCueIndex,
  clampRate,
  clampTime,
  formatPlayerTime,
  frameDuration,
  instagramEmbedUrl,
  instagramPermalink,
  markClip,
} from './video-player.logic';

/**
 * Plays a local media file with precise time control, or falls back to the
 * official Instagram embed when no local file is available.
 */
@Component({
  selector: 'app-video-player',
  templateUrl: './video-player.component.html',
  host: { '(keydown)': 'onKeydown($event)' },
})
export class VideoPlayerComponent {
  private readonly sanitizer = inject(DomSanitizer);

  readonly mediaUrl = input<string | null>(null);
  readonly sourceUrl = input<string>('');
  readonly cues = input<readonly TranscriptCue[]>([]);
  readonly fps = input<number>(DEFAULT_FPS);
  /**
   * Renders the Instagram iframe. Off by default: the app CSP has no
   * `frame-src` for instagram.com, so the frame would be refused. The external
   * link is always shown as the accessible fallback.
   */
  readonly embedAllowed = input<boolean>(false);
  /** Emits the clip once both marks are set and ordered. */
  readonly clipMarked = output<{ start: number; end: number }>();

  protected readonly video = viewChild<ElementRef<HTMLVideoElement>>('video');
  protected readonly time = signal(0);
  protected readonly duration = signal(0);
  protected readonly playing = signal(false);
  protected readonly rate = signal(1);
  protected readonly marks = signal<ClipMarks>({ start: null, end: null });

  protected readonly permalink = computed(() => instagramPermalink(this.sourceUrl()));
  protected readonly embedSrc = computed<SafeResourceUrl | null>(() => {
    if (!this.embedAllowed()) return null;
    const url = instagramEmbedUrl(this.sourceUrl());
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
  });
  protected readonly activeCue = computed(() => activeCueIndex(this.cues(), this.time()));

  protected format(seconds: number): string {
    return formatPlayerTime(seconds);
  }

  protected togglePlay(): void {
    const el = this.video()?.nativeElement;
    if (!el) return;
    if (el.paused) void el.play();
    else el.pause();
  }

  protected seekTo(time: number): void {
    const el = this.video()?.nativeElement;
    const target = clampTime(time, this.duration());
    if (el) el.currentTime = target;
    this.time.set(target);
  }

  protected seekBy(delta: number): void {
    this.seekTo(this.time() + delta);
  }

  protected skip(direction: 1 | -1): void {
    this.seekBy(direction * SEEK_STEP_SECONDS);
  }

  protected stepFrame(direction: 1 | -1): void {
    this.video()?.nativeElement.pause();
    this.seekBy(direction * frameDuration(this.fps()));
  }

  protected setRate(rate: number): void {
    const next = clampRate(rate);
    const el = this.video()?.nativeElement;
    if (el) el.playbackRate = next;
    this.rate.set(next);
  }

  protected changeRate(direction: 1 | -1): void {
    this.setRate(this.rate() + direction * RATE_STEP);
  }

  protected mark(kind: 'start' | 'end'): void {
    const next = markClip(this.marks(), kind, this.time());
    this.marks.set(next);
    if (next.start !== null && next.end !== null) {
      this.clipMarked.emit({ start: next.start, end: next.end });
    }
  }

  protected onSeekInput(event: Event): void {
    this.seekTo(Number((event.target as HTMLInputElement).value));
  }

  protected onTimeUpdate(): void {
    const el = this.video()?.nativeElement;
    if (el) this.time.set(el.currentTime);
  }

  protected onMetadata(): void {
    const el = this.video()?.nativeElement;
    if (el) this.duration.set(Number.isFinite(el.duration) ? el.duration : 0);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (!this.mediaUrl() || event.target instanceof HTMLInputElement) return;
    if (event.key === '[') this.mark('start');
    else if (event.key === ']') this.mark('end');
    else return;
    event.preventDefault();
  }
}
