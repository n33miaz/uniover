import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';
import { LOADING_RELOAD, LOADING_TIMING, LoadingFrame } from './loading-frame';
import { LoadingKind, LoadingSkeleton } from './loading-skeleton';

function render(kind: LoadingKind, count?: number) {
  const fixture = TestBed.createComponent(LoadingSkeleton);
  fixture.componentRef.setInput('kind', kind);
  if (count !== undefined) fixture.componentRef.setInput('count', count);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('LoadingSkeleton', () => {
  afterEach(() => vi.useRealTimers());

  beforeEach(async () => {
    await TestBed.configureTestingModule({}).compileComponents();
  });

  it('shows an accessible, decorative shimmer while a section is waiting', () => {
    const host = render('cards');

    const status = host.querySelector('[role="status"]') as HTMLElement;
    expect(host.querySelector('app-loading-frame')?.getAttribute('aria-busy')).toBe('true');
    // O leitor de tela ouve um texto só; as formas ficam escondidas dele.
    expect(status.textContent?.trim()).toBe('Carregando conteúdo…');
    expect(host.querySelector('.shape')?.getAttribute('aria-hidden')).toBe('true');
    expect(host.querySelectorAll('.ui-skeleton').length).toBeGreaterThan(2);
  });

  it('draws the shape of each kind of wait', () => {
    expect(render('cards').querySelectorAll('.card').length).toBe(3);
    expect(render('group').querySelectorAll('.row').length).toBe(4);
    expect(render('group').querySelectorAll('.chip').length).toBe(4);
    expect(render('options').querySelectorAll('.option').length).toBe(3);
    expect(render('metrics').querySelectorAll('.tile').length).toBe(4);
    expect(render('log').querySelectorAll('.log .ui-skeleton').length).toBe(6);
    expect(render('groups').querySelectorAll('.fields').length).toBe(2);
    expect(render('groups').querySelectorAll('.fields .input.ui-skeleton').length).toBe(4);
    expect(render('qr').querySelectorAll('.square.ui-skeleton').length).toBe(1);
  });

  it('repeats the shape as many times as the screen needs', () => {
    expect(render('cards', 2).querySelectorAll('.card').length).toBe(2);
    expect(render('options', 5).querySelectorAll('.option').length).toBe(5);
  });

  it('forwards a custom label to the loading frame status', () => {
    const fixture = TestBed.createComponent(LoadingSkeleton);
    fixture.componentRef.setInput('kind', 'cards');
    fixture.componentRef.setInput('label', 'Loading saved devices…');
    fixture.detectChanges();

    const frame = fixture.debugElement.query(By.directive(LoadingFrame));
    const status = fixture.nativeElement.querySelector('[role="status"]');
    expect(frame.componentInstance.label()).toBe('Loading saved devices…');
    expect(status?.textContent?.trim()).toBe('Loading saved devices…');
  });

  it('emits retried after giving up without reloading when reload is disabled', async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    TestBed.overrideProvider(LOADING_TIMING, { useValue: { giveUpAfterMs: 50 } });
    TestBed.overrideProvider(LOADING_RELOAD, { useValue: reload });
    const fixture = TestBed.createComponent(LoadingSkeleton);
    fixture.componentRef.setInput('kind', 'cards');
    fixture.componentRef.setInput('reload', false);
    const retried = vi.fn();
    fixture.componentInstance.retried.subscribe(retried);
    fixture.detectChanges();

    await vi.advanceTimersByTimeAsync(50);
    fixture.detectChanges();
    const retryButton = fixture.nativeElement.querySelector('button');
    expect(retryButton).not.toBeNull();
    retryButton.click();
    fixture.detectChanges();

    expect(retried).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it('keeps the container and kind when count is zero', () => {
    const host = render('cards', 0);

    expect(host.querySelector('.content')?.getAttribute('data-kind')).toBe('cards');
    expect(host.querySelectorAll('.card')).toHaveLength(0);
    expect(host.querySelectorAll('.ui-skeleton')).toHaveLength(0);
    expect(host.querySelector('.content')).not.toBeNull();
  });
});
