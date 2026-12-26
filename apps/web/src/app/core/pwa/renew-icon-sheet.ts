import { DOCUMENT } from '@angular/common';
import {
  Component,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../shared/ui/dialog-motion';
import { AppKey } from './app-identity';

/** The public code of the sign-in by QR, as the API makes it. */
const CODE = /^[\w-]{16}$/;

/**
 * The steps to change an old icon of an iPhone for a new one and stay signed in: the app of the new icon shows a code, this one
 * takes it to the confirmation of the sign-in by QR, and only then the old icon goes away. The order matters: this app stays
 * signed in until the new one is.
 */
@Component({
  selector: 'app-renew-icon-sheet',
  templateUrl: './renew-icon-sheet.html',
  styleUrls: ['./install-hint-sheet.css', './renew-icon-sheet.css'],
})
export class RenewIconSheet {
  private readonly doc = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  private leaving = false;

  readonly app = input.required<AppKey>();
  readonly closed = output<void>();

  protected readonly copy = signal<'idle' | 'copied' | 'failed'>('idle');
  protected readonly wrongCode = signal(false);

  constructor() {
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.opener = this.doc.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.close());
    });
  }

  /** The page that Safari must load whole: the manifest that WebKit reads is the one the server put in it. */
  protected address(): string {
    const app = this.app();
    return this.doc.location.origin + (app === 'root' ? '/instalar' : `/${app}/`);
  }

  protected async copyAddress(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.address());
      this.copy.set('copied');
    } catch {
      this.copy.set('failed');
    }
  }

  protected submit(event: Event, text: string): void {
    event.preventDefault();
    const codigo = text.replace(/\s/g, '');
    this.wrongCode.set(!CODE.test(codigo));
    if (this.wrongCode()) return;
    this.close(
      undefined,
      () =>
        void this.router.navigate(['/entrar/qr'], {
          queryParams: { codigo },
          state: { newApp: true },
        }),
    );
  }

  protected close(event?: Event, then?: () => void): void {
    event?.preventDefault();
    if (this.leaving) return;
    this.leaving = true;
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      dialog.close();
      restoreDialogFocus(this.opener);
      this.closed.emit();
      then?.();
    });
  }
}
