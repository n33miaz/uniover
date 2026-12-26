import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { PcFiles, type PcInboxFile } from '../data/pc-files';
import { FILES_PAGE } from '../data/pc-files-api';
import { fileSize } from '../data/pc-files-trouble';
import { tick } from '../input/haptics';
import { PcConfirmSheet } from './confirm-sheet';
import { PcFilesMoving } from './files-moving';
import { PcFilesLeave } from './pc-files-leave';
import { PcIcon } from './pc-icon';

/**
 * The files in the Transfer sheet: send to the PC, and bring back one of the last it received. What is on the way lives in
 * `PcFiles` and goes on with the sheet closed. When nothing can be done, one line says what to do in place of the buttons.
 * The page of all the folders is offered once the PC is known to publish more than the received files.
 */
@Component({
  selector: 'app-pc-files-section',
  imports: [PcConfirmSheet, PcFilesMoving, PcIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card ui-card" [attr.data-section]="'files'" aria-labelledby="pc-transfer-files">
      <h2 id="pc-transfer-files" i18n="@@pc.transfer.files">Arquivos</h2>

      <app-pc-files-moving>
        <input
          #picker
          type="file"
          multiple
          hidden
          [attr.data-live-work]="'off'"
          aria-label="Arquivos para o PC"
          i18n-aria-label="@@pc.files.picker"
          (change)="picked(picker)"
        />
        <button
          type="button"
          class="ui-btn"
          [attr.data-action]="'send'"
          (click)="picker.click()"
          i18n="@@pc.files.send"
        >
          Enviar Arquivos ao PC
        </button>
        <button
          type="button"
          class="ui-btn"
          [attr.data-action]="'list'"
          [attr.aria-expanded]="files.inbox() !== null"
          [attr.aria-busy]="files.listing()"
          (click)="toggleInbox()"
        >
          <span i18n="@@pc.files.inbox">Arquivos Recebidos</span>
          <app-pc-icon class="chevron" name="down" />
        </button>
        @if (files.inbox(); as inbox) {
          <div class="ui-collapse" [animate.leave]="'leaving'">
            <ul class="inbox ui-collapse-inner ui-plain">
              @for (file of inbox; track $index) {
                <li>
                  <p class="file">
                    <span class="name">{{ file.name }}</span>
                    <span class="size">{{ sizeOf(file.size) }}</span>
                  </p>
                  @if (closedFor(file); as reason) {
                    <p class="hint">{{ reason }}</p>
                  } @else {
                    <button
                      type="button"
                      class="ui-btn"
                      [attr.data-action]="'bring'"
                      [attr.aria-label]="bringLabel(file)"
                      (click)="bring(file)"
                      i18n="@@pc.files.bring"
                    >
                      Trazer para o Celular
                    </button>
                  }
                </li>
              } @empty {
                <li class="hint" i18n="@@pc.files.inbox-empty">Nenhum arquivo recebido ainda.</li>
              }
            </ul>
          </div>
        }
      </app-pc-files-moving>
      @if (files.manages()) {
        <button
          type="button"
          class="ui-btn"
          [attr.data-action]="'manage'"
          (click)="manage()"
          i18n="@@pc.files.manage"
        >
          Gerenciar Arquivos
        </button>
      }
    </section>

    @if (pending(); as chosen) {
      <app-pc-confirm-sheet
        #confirm
        [heading]="confirmHeading(chosen)"
        [text]="confirmText(chosen)"
        [confirmLabel]="confirmLabel"
        [danger]="false"
        (confirmed)="files.send(chosen); confirm.close()"
        (closed)="pending.set(null)"
      />
    }
  `,
  styleUrls: ['./transfer-card.css', './files-section.css'],
})
export class PcFilesSection {
  protected readonly files = inject(PcFiles);
  /** Many files, or many bytes, waiting for the person to say they meant it. */
  protected readonly pending = signal<readonly File[] | null>(null);
  protected readonly sizeOf = fileSize;
  protected readonly confirmLabel = $localize`:@@pc.files.confirm.send:Enviar`;
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    inject(PcFilesLeave);
    // What this visit told was seen; what happens with the sheet closed waits for the next one.
    inject(DestroyRef).onDestroy(() => this.files.clear());
  }

  protected picked(picker: HTMLInputElement): void {
    const chosen = Array.from(picker.files ?? []);
    // The same file can be picked again.
    picker.value = '';
    if (chosen.length === 0) return;
    tick();
    if (this.files.needsConfirmation(chosen)) this.pending.set(chosen);
    else this.files.send(chosen);
  }

  protected toggleInbox(): void {
    tick();
    if (this.files.inbox() !== null) this.files.inbox.set(null);
    else void this.files.list();
  }

  protected async manage(): Promise<void> {
    tick();
    const sheet = this.host.nativeElement.closest('dialog');
    // The sheet this block may be in closes as with Esc: the page opens under it.
    if (await this.router.navigateByUrl(FILES_PAGE)) {
      sheet?.dispatchEvent(new Event('cancel', { cancelable: true }));
    }
  }

  protected bring(file: PcInboxFile): void {
    tick();
    this.files.bring(file);
  }

  /** Why this file cannot come, told in place of its button. */
  protected closedFor(file: PcInboxFile): string | null {
    if (this.files.receiveLimit === 0) {
      return $localize`:@@pc.files.old-app:Atualize o app para trazer arquivos.`;
    }
    if (!file.onPc) return $localize`:@@pc.files.cloud:Está só na nuvem. Abra-o no PC antes.`;
    return file.size > this.files.receiveLimit ? this.files.tooLarge(file.size) : null;
  }

  protected bringLabel(file: PcInboxFile): string {
    return $localize`:@@pc.files.bring-label:Trazer para o Celular: ${file.name}:name:`;
  }

  protected confirmHeading(chosen: readonly File[]): string {
    return $localize`:@@pc.files.confirm.title:Enviar ${chosen.length}:count: Arquivos ao PC?`;
  }

  protected confirmText(chosen: readonly File[]): string {
    const bytes = chosen.reduce((total, file) => total + file.size, 0);
    return $localize`:@@pc.files.confirm.text:São ${fileSize(bytes)}:size: no total.`;
  }
}
