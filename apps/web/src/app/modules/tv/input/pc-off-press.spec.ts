import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TvRetry } from '../data/tv-retry';
import { TvStore } from '../data/tv-store';
import { PcOffPress } from './pc-off-press';

@Component({
  imports: [PcOffPress],
  template: `
    <div class="outer">
      <div appPcOffPress>
        <button type="button"><span class="icon"></span></button>
        <p class="text"></p>
      </div>
    </div>
  `,
})
class Host {}

describe('PcOffPress', () => {
  const pcOff = signal(false);
  const press = vi.fn();
  const buttonClick = vi.fn();
  const textClick = vi.fn();
  const outerClick = vi.fn();
  let fixture: ComponentFixture<Host>;

  const find = (selector: string) =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(selector)!;

  const click = (selector: string) => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    find(selector).dispatchEvent(event);
    return event;
  };

  beforeEach(() => {
    pcOff.set(false);
    for (const spy of [press, buttonClick, textClick, outerClick]) spy.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: { tapRetries: pcOff } },
        { provide: TvRetry, useValue: { press } },
      ],
    });
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    find('button').addEventListener('click', buttonClick);
    find('.text').addEventListener('click', textClick);
    find('.outer').addEventListener('click', outerClick);
  });

  it('lets a button click through while the PC is on', () => {
    const event = click('button');

    expect(buttonClick).toHaveBeenCalledTimes(1);
    expect(outerClick).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
    expect(press).not.toHaveBeenCalled();
  });

  it.each(['button', '.icon'])(
    'turns a click on %s into a retry while the PC is off',
    (selector) => {
      pcOff.set(true);

      const event = click(selector);

      expect(press).toHaveBeenCalledTimes(1);
      expect(buttonClick).not.toHaveBeenCalled();
      expect(outerClick).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(true);
    },
  );

  it('leaves a click outside any button alone while the PC is off', () => {
    pcOff.set(true);

    const event = click('.text');

    expect(textClick).toHaveBeenCalledTimes(1);
    expect(outerClick).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
    expect(press).not.toHaveBeenCalled();
  });

  it('follows the PC state at the time of each click', () => {
    pcOff.set(true);
    click('button');
    pcOff.set(false);
    click('button');

    expect(press).toHaveBeenCalledTimes(1);
    expect(buttonClick).toHaveBeenCalledTimes(1);
  });

  it('stops intercepting once destroyed', () => {
    pcOff.set(true);
    const button = find('button');
    fixture.destroy();
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });

    button.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(press).not.toHaveBeenCalled();
  });
});
