import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BRAND_MARK } from '../../core/brand/brand-mark';
import { isAndroid, isIos, isStandalone } from '../../core/pwa/install-env';
import { INSTALL_ENV, InstallHintService } from '../../core/pwa/install-hint.service';
import { InstallPromptCapture } from '../../core/pwa/install-prompt-capture';
import { GUIDES, System } from './install-guides';

/**
 * Public page `/instalar`: how to install the app on the device in use, with one main action, and on the others below. The
 * install request, the state of the device and its browser come from the same service as the install hint.
 */
@Component({
  selector: 'app-install-page',
  imports: [NgTemplateOutlet, RouterLink],
  templateUrl: './install.page.html',
  styleUrl: './install.page.css',
})
export class InstallPage {
  private readonly env = inject(INSTALL_ENV);
  private readonly hint = inject(InstallHintService);
  private readonly capture = inject(InstallPromptCapture);
  private readonly accepted = signal(false);

  protected readonly mark = BRAND_MARK;
  protected readonly tick = 'M5 12.5l4.5 4.5L19 7.5';
  protected readonly turn =
    'M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3v4.3h-4.3M5.5 21v-4.3h4.3';
  protected readonly current = GUIDES.find((guide) => guide.name === this.system())!;
  protected readonly others = GUIDES.filter((guide) => guide !== this.current);
  /** The browser handed over its install request: one button opens the dialog of the system. */
  protected readonly ready = computed(() => this.hint.mode() === 'native');
  protected readonly elsewhere = computed(() => /^ios-(other|in-app)$/.test(this.hint.mode()));
  protected readonly justInstalled = computed(() => this.accepted() || this.capture.installed());
  /** On a phone there is always a way to install until it is done; on a computer, silence may be a browser without one. */
  protected readonly installed = computed(() =>
    this.hint.mobile
      ? this.hint.mode() === 'none'
      : this.justInstalled() || (isStandalone(this.env) && !this.hint.foreignAppWindow()),
  );

  constructor() {
    this.hint.start();
  }

  protected async install(): Promise<void> {
    if ((await this.hint.prompt()) === 'accepted') this.accepted.set(true);
  }

  private system(): System {
    if (isIos(this.env)) return 'iPhone';
    if (isAndroid(this.env)) return 'Android';
    return /\bMacintosh\b/.test(this.env.userAgent) ? 'Mac' : 'Windows';
  }
}
