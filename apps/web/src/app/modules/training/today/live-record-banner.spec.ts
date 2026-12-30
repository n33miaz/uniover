import { TestBed } from '@angular/core/testing';
import { LiveRecordBanner } from './live-record-banner';

function liveRecordBanner(lines: readonly string[]) {
  const fixture = TestBed.createComponent(LiveRecordBanner);
  fixture.componentRef.setInput('lines', lines);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const recordLines = () =>
    Array.from(el.querySelectorAll('.record-line'), (line) => line.textContent?.trim());
  return { fixture, el, recordLines };
}

describe('LiveRecordBanner', () => {
  it('renders one record line', () => {
    const { recordLines } = liveRecordBanner(['Supino: 60 kg']);

    expect(recordLines()).toEqual(['Supino: 60 kg']);
  });

  it('renders multiple record lines and updates when the input changes', () => {
    const { fixture, recordLines } = liveRecordBanner(['Supino: 60 kg', 'Agachamento: 90 kg']);

    expect(recordLines()).toEqual(['Supino: 60 kg', 'Agachamento: 90 kg']);

    fixture.componentRef.setInput('lines', ['Supino: 62,5 kg']);
    fixture.detectChanges();

    expect(recordLines()).toEqual(['Supino: 62,5 kg']);
  });

  it('labels the dismiss button and emits when clicked', () => {
    const { fixture, el } = liveRecordBanner(['Supino: 60 kg']);
    const button = el.querySelector<HTMLButtonElement>('button');
    const dismissed = vi.fn();
    fixture.componentInstance.dismissed.subscribe(dismissed);

    expect(button?.getAttribute('aria-label')).toBe('Dispensar o aviso de recorde');

    button?.click();

    expect(dismissed).toHaveBeenCalledTimes(1);
  });
});
