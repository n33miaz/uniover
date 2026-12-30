import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { SlideSwitch } from '../../shared/ui/slide-switch';
import { ClimateSlide } from './climate-slide';
import type { ClimateOption } from './climate-types';

const options: ClimateOption[] = [
  { id: 'cool', label: 'Cool' },
  { id: 'heat', label: 'Heat' },
  { id: 'dry', label: 'Dry' },
];

describe('ClimateSlide', () => {
  function render(value: unknown, disabled = false) {
    const fixture = TestBed.createComponent(ClimateSlide);
    fixture.componentRef.setInput('label', 'Mode');
    fixture.componentRef.setInput('options', options);
    fixture.componentRef.setInput('value', value);
    fixture.componentRef.setInput('disabled', disabled);
    fixture.detectChanges();
    return fixture;
  }

  it('renders labeled buttons and marks the matching value as pressed', () => {
    const fixture = render('heat');
    const buttons = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button'),
    );

    expect(buttons).toHaveLength(options.length);
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Mode Cool',
      'Mode Heat',
      'Mode Dry',
    ]);
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
    ]);
  });

  it('marks an unknown value and removes the marker for a valid value', () => {
    const fixture = render('missing');
    const group = (fixture.nativeElement as HTMLElement).querySelector('.winds')!;
    expect(group.classList.contains('unknown')).toBe(true);

    fixture.componentRef.setInput('value', 'dry');
    fixture.detectChanges();

    expect(group.classList.contains('unknown')).toBe(false);
  });

  it('marks the group off and disables every button when disabled', () => {
    const fixture = render('cool', true);
    const group = (fixture.nativeElement as HTMLElement).querySelector('.winds')!;
    const buttons = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button'),
    );

    expect(group.classList.contains('off')).toBe(true);
    expect(buttons.every((button) => button.disabled)).toBe(true);
  });

  it('emits the clicked option id', () => {
    const fixture = render('cool');
    const picked: string[] = [];
    fixture.componentInstance.picked.subscribe((id) => picked.push(id));
    const buttons = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button');

    buttons.item(2).click();

    expect(picked).toEqual(['dry']);
  });

  it('emits the option id at the index picked on the slide switch', () => {
    const fixture = render('cool');
    const picked: string[] = [];
    fixture.componentInstance.picked.subscribe((id) => picked.push(id));
    const slideSwitch = fixture.debugElement
      .query(By.directive(SlideSwitch))
      .injector.get(SlideSwitch);

    slideSwitch.slidePicked.emit(1);

    expect(picked).toEqual(['heat']);
  });
});
