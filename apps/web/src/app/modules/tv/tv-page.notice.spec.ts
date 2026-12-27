import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NoticeClaim, NoticeContent, NoticeId, TvNoticeBoard } from './data/tv-notice-board';
import { TvNoticeLine } from './tv-page.notice';

const LEAVE_MS = 260;

const notice = (over: Partial<NoticeContent> = {}): NoticeContent => ({
  level: 'info',
  label: 'Label',
  detail: 'Whole sentence.',
  ...over,
});

describe('TvNoticeLine', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<TvNoticeLine>>;
  let root: HTMLElement;

  /** Takes a place on the real board and returns what that owner has to say. */
  const claim = (id: NoticeId) => {
    const content = signal<NoticeClaim>(null);
    TestBed.runInInjectionContext(() => TestBed.inject(TvNoticeBoard).claim(id, content));
    return content;
  };
  const render = () => {
    TestBed.tick();
    fixture.detectChanges();
  };
  const elapse = (ms: number) => {
    vi.advanceTimersByTime(ms);
    render();
  };
  const line = () => root.querySelector<HTMLElement>('.tv-notice')!;
  const label = () => line().querySelector('.label')?.textContent ?? null;
  const find = <T extends Element = HTMLElement>(selector: string) =>
    line().querySelector<T>(selector);

  beforeEach(() => {
    vi.useFakeTimers();
    fixture = TestBed.createComponent(TvNoticeLine);
    root = fixture.nativeElement;
    render();
  });

  afterEach(() => {
    fixture.destroy();
    // Vitest restores every spy again when the file ends, even one already restored. One made on a fake timer must leave
    // the list while the clock is still fake, or the fake timer comes back for the next file of the worker.
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('is an empty manual popover when nothing is claimed', () => {
    expect(line().getAttribute('popover')).toBe('manual');
    expect(line().classList.contains('shown')).toBe(false);
    expect(line().hasAttribute('data-level')).toBe(false);
    expect(line().children).toHaveLength(0);
  });

  it('draws an information notice with its icon and no buttons', () => {
    claim('toast').set(notice());
    render();

    expect(line().classList.contains('shown')).toBe(true);
    expect(line().dataset['level']).toBe('info');
    expect(label()).toBe('Label');
    expect(find('.ui-visually-hidden')?.textContent).toBe('Whole sentence.');
    expect(find('[role]')?.getAttribute('role')).toBe('status');
    expect(find('app-tv-icon.lead')?.classList.contains('optional')).toBe(false);
    expect(find('button')).toBeNull();
    expect(find('.ui-spinner')).toBeNull();
    expect(find('.run')).toBeNull();
  });

  it('swaps the icon for a spinner and a progress bar while busy', () => {
    claim('tv-state').set(notice({ level: 'progress', busy: true }));
    render();

    expect(find('.ui-spinner')).not.toBeNull();
    expect(find('.run')).not.toBeNull();
    expect(find('app-tv-icon.lead')).toBeNull();
  });

  it('runs the action once per click, under its accessible name', () => {
    const run = vi.fn();
    claim('other-tv').set(
      notice({ level: 'action', button: { text: 'Use', name: 'Use Kitchen', run } }),
    );
    render();
    const button = find<HTMLButtonElement>('.act')!;

    button.click();

    expect(button.textContent?.trim()).toBe('Use');
    expect(button.getAttribute('aria-label')).toBe('Use Kitchen');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not run a disabled action', () => {
    const run = vi.fn();
    claim('pairing').set(notice({ button: { text: 'Pair', disabled: true, run } }));
    render();
    const button = find<HTMLButtonElement>('.act')!;

    button.click();

    expect(button.disabled).toBe(true);
    expect(button.hasAttribute('aria-label')).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('offers to dismiss only a notice that may be sent away', () => {
    const dismiss = vi.fn();
    claim('permission-note').set(notice({ dismiss }));
    render();

    find<HTMLButtonElement>('.later')!.click();

    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(find('app-tv-icon.lead')?.classList.contains('optional')).toBe(true);
  });

  it('renews the label element only when the label changes', () => {
    const content = claim('toast');
    content.set(notice());
    render();
    const first = find('.label');

    content.set(notice({ detail: 'Another sentence.' }));
    render();
    expect(find('.label')).toBe(first);

    content.set(notice({ label: 'Other' }));
    render();
    expect(find('.label')).not.toBe(first);
    expect(label()).toBe('Other');
  });

  it('keeps the last notice for the way out and then empties the line', () => {
    const content = claim('toast');
    content.set(notice({ level: 'error' }));
    render();

    content.set(null);
    render();
    expect(line().classList.contains('shown')).toBe(false);
    elapse(LEAVE_MS - 1);
    expect(label()).toBe('Label');
    expect(line().dataset['level']).toBe('error');

    elapse(1);
    expect(label()).toBeNull();
    expect(line().hasAttribute('data-level')).toBe(false);
  });

  it('does not let an old way out erase a notice that arrived meanwhile', () => {
    const content = claim('toast');
    content.set(notice());
    render();
    content.set(null);
    render();
    elapse(LEAVE_MS - 1);

    content.set(notice({ label: 'New' }));
    render();
    elapse(LEAVE_MS);

    expect(label()).toBe('New');
    expect(line().classList.contains('shown')).toBe(true);
  });

  it('cancels the pending way out when destroyed', () => {
    const content = claim('toast');
    content.set(notice());
    render();
    const schedule = vi.spyOn(globalThis, 'setTimeout');
    const cancel = vi.spyOn(globalThis, 'clearTimeout');
    content.set(null);
    render();
    const call = schedule.mock.calls.findIndex(([, delay]) => delay === LEAVE_MS);
    const timer = schedule.mock.results[call].value;
    expect(cancel).not.toHaveBeenCalledWith(timer);

    fixture.destroy();

    expect(cancel).toHaveBeenCalledWith(timer);
  });

  describe('where popovers exist', () => {
    let open: boolean;
    let toggle: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      open = false;
      toggle = vi.fn((force: boolean) => (open = force));
      // jsdom has no popovers: give this one element the parts the component uses.
      Object.assign(line(), {
        showPopover: () => undefined,
        togglePopover: toggle,
        matches: (selector: string) => selector === ':popover-open' && open,
      });
    });

    it('stays out of the top layer for a notice of the page itself', () => {
      claim('toast').set(notice());
      render();

      expect(toggle).not.toHaveBeenCalled();
    });

    it('opens once over a panel and closes when the panel has nothing more to say', () => {
      const content = claim('panel');
      content.set(notice());
      render();
      content.set(notice({ label: 'Still over' }));
      render();
      expect(toggle.mock.calls).toEqual([[true]]);

      content.set(null);
      render();

      expect(toggle.mock.calls).toEqual([[true], [false]]);
    });

    it('does not open for a panel that draws its own dialog', () => {
      claim('panel').set('dialog');
      render();

      expect(toggle).not.toHaveBeenCalled();
    });
  });
});
