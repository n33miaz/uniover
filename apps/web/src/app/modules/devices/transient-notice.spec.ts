import { TestBed } from '@angular/core/testing';
import { CONNECT_VISIT_CONFIG } from './connect-visit';
import { TransientNotice } from './transient-notice';

const NOTICE_MS = 1_000;
const LEAVE_MS = 200;

describe('TransientNotice', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: CONNECT_VISIT_CONFIG,
          useValue: { noticeMs: NOTICE_MS, awayMs: 10, keepMs: 60_000 },
        },
      ],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function create(text = 'Download started.') {
    const fixture = TestBed.createComponent(TransientNotice);
    fixture.componentRef.setInput('text', text);
    fixture.detectChanges();
    const notice = (fixture.nativeElement as HTMLElement).querySelector('p')!;
    const wait = (ms: number) => {
      vi.advanceTimersByTime(ms);
      fixture.detectChanges();
    };
    return { fixture, notice, wait };
  }

  it('leaves after the notice time and is hidden from view after the transition', () => {
    const { notice, wait } = create();
    wait(NOTICE_MS - 1);
    expect(notice.classList).not.toContain('leaving');
    wait(1);
    expect(notice.classList).toContain('leaving');
    expect(notice.classList).not.toContain('ui-visually-hidden');
    wait(LEAVE_MS - 1);
    expect(notice.classList).not.toContain('ui-visually-hidden');
    wait(1);
    expect(notice.classList).toContain('ui-visually-hidden');
    expect(notice.textContent?.trim()).toBe('Download started.');
  });

  it('updates the text of a dismissed notice without showing it again', () => {
    const { fixture, notice, wait } = create();
    wait(NOTICE_MS + LEAVE_MS);
    fixture.componentRef.setInput('text', 'Signed in.');
    fixture.detectChanges();
    expect(notice.textContent?.trim()).toBe('Signed in.');
    expect(notice.classList).toContain('ui-visually-hidden');
  });

  it('does not restart the countdown when the text changes', () => {
    const { fixture, notice, wait } = create();
    wait(NOTICE_MS - 1);
    fixture.componentRef.setInput('text', 'Signed in.');
    wait(1);
    expect(notice.classList).toContain('leaving');
  });

  it('cancels both timers when destroyed early', () => {
    const scheduled = vi.spyOn(globalThis, 'setTimeout');
    const cancelled = vi.spyOn(globalThis, 'clearTimeout');
    const { fixture } = create();
    const ids = scheduled.mock.calls.flatMap(([, delay], index) =>
      delay === NOTICE_MS || delay === NOTICE_MS + LEAVE_MS
        ? [scheduled.mock.results[index].value]
        : [],
    );
    expect(ids).toHaveLength(2);
    fixture.destroy();
    for (const id of ids) expect(cancelled).toHaveBeenCalledWith(id);
  });
});
