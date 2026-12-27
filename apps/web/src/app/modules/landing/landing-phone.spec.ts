import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LandingPhone } from './landing-phone';

@Component({
  imports: [LandingPhone],
  template: `<app-landing-phone [rx]="rx()" [ry]="ry()">
    <button type="button" (click)="taps = taps + 1">{{ label }}</button>
  </app-landing-phone>`,
})
class Host {
  readonly rx = signal(0);
  readonly ry = signal(0);
  readonly label = 'OK';
  taps = 0;
}

async function render() {
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  const phone = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
    'app-landing-phone',
  )!;
  const tilt = () => [phone.style.getPropertyValue('--rx'), phone.style.getPropertyValue('--ry')];
  return { fixture, phone, tilt };
}

describe('LandingPhone', () => {
  it('lies flat when no tilt is given', async () => {
    const fixture = TestBed.createComponent(LandingPhone);
    await fixture.whenStable();
    const phone = fixture.nativeElement as HTMLElement;

    expect(phone.style.getPropertyValue('--rx')).toBe('0deg');
    expect(phone.style.getPropertyValue('--ry')).toBe('0deg');
  });

  it.each([
    [6, -10],
    [-12.5, 0.25],
    [360, -360],
  ])('exposes the tilt rx=%s ry=%s in degrees', async (rx, ry) => {
    const { fixture, tilt } = await render();

    fixture.componentInstance.rx.set(rx);
    fixture.componentInstance.ry.set(ry);
    await fixture.whenStable();

    expect(tilt()).toEqual([`${rx}deg`, `${ry}deg`]);
  });

  it('follows later tilt changes, including back to flat', async () => {
    const { fixture, tilt } = await render();

    fixture.componentInstance.rx.set(8);
    await fixture.whenStable();
    expect(tilt()).toEqual(['8deg', '0deg']);

    fixture.componentInstance.rx.set(0);
    fixture.componentInstance.ry.set(-6);
    await fixture.whenStable();
    expect(tilt()).toEqual(['0deg', '-6deg']);
  });

  it('projects its content into the screen and keeps it interactive', async () => {
    const { fixture, phone } = await render();
    const button = phone.querySelector<HTMLButtonElement>('.screen > button')!;

    button.click();

    expect(phone.children.length).toBe(1);
    expect(fixture.componentInstance.taps).toBe(1);
  });
});
