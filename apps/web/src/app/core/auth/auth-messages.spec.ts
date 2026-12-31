import { Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { AuthBanner, AuthCountdown } from './auth-notice';
import { AuthMessages } from './auth-messages';

@Component({
  imports: [AuthMessages],
  template: `<app-auth-messages [banner]="banner()" [countdown]="countdown()" />`,
})
class Host {
  readonly banner = input<AuthBanner | null>(null);
  readonly countdown = input<AuthCountdown | null>(null);
}

describe('AuthMessages', () => {
  function setup() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  it('sets a polite live region and renders no notice without a banner', () => {
    const { fixture, root } = setup();
    const messages = root.querySelector('app-auth-messages')!;

    expect(messages.getAttribute('aria-live')).toBe('polite');
    expect(messages.querySelector('app-auth-notice')).toBeNull();
    const component = fixture.debugElement.query(By.directive(AuthMessages))
      .componentInstance as AuthMessages;
    expect(() => component.focus()).not.toThrow();
  });

  it('renders alert content and countdown only while the banner is waiting', () => {
    const { fixture, root } = setup();
    const waitingBanner: AuthBanner = {
      tone: 'warn',
      role: 'alert',
      icon: 'lock',
      heading: 'Conta bloqueada',
      detail: 'Espere um pouco.',
      waiting: true,
    };
    fixture.componentRef.setInput('banner', waitingBanner);
    fixture.componentRef.setInput('countdown', { label: '0:42', words: '42 segundos', total: 42 });
    fixture.detectChanges();

    let notice = root.querySelector<HTMLElement>('app-auth-notice')!;
    expect(notice.getAttribute('role')).toBe('alert');
    expect(notice.dataset['tone']).toBe('warn');
    expect(notice.querySelector('.heading')?.textContent).toBe('Conta bloqueada');
    expect(notice.querySelector('.detail')?.textContent).toBe('Espere um pouco.');
    expect(notice.querySelector('.wait-time')?.textContent).toBe('0:42');

    fixture.componentRef.setInput('banner', { ...waitingBanner, waiting: false });
    fixture.detectChanges();
    notice = root.querySelector<HTMLElement>('app-auth-notice')!;
    expect(notice.querySelector('.wait')).toBeNull();
    expect(notice.querySelector('.detail')?.textContent).toBe('Espere um pouco.');
  });

  it('renders a status without alert details or countdown', () => {
    const { fixture, root } = setup();
    fixture.componentRef.setInput('banner', {
      tone: 'ok',
      role: 'status',
      icon: 'check-circle',
      heading: 'Pronto',
      detail: 'Texto que não deve aparecer',
      waiting: true,
    });
    fixture.componentRef.setInput('countdown', { label: '0:01', words: '1 segundo', total: 1 });
    fixture.detectChanges();

    const notice = root.querySelector<HTMLElement>('app-auth-notice')!;
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.dataset['tone']).toBe('ok');
    expect(notice.querySelector('.heading')?.textContent).toBe('Pronto');
    expect(notice.querySelector('.detail')).toBeNull();
    expect(notice.querySelector('.wait')).toBeNull();
  });

  it('forwards focus to the rendered notice', () => {
    const { fixture, root } = setup();
    fixture.componentRef.setInput('banner', {
      tone: 'bad',
      role: 'alert',
      icon: 'alert-circle',
      heading: 'Falha',
      detail: null,
      waiting: false,
    });
    fixture.detectChanges();

    const component = fixture.debugElement.query(By.directive(AuthMessages))
      .componentInstance as AuthMessages;
    component.focus();
    expect(document.activeElement).toBe(root.querySelector('app-auth-notice'));
  });
});
