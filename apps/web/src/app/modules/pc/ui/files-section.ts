import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { PcFiles, type PcInboxFile } from '../data/pc-files';
import { fileSize } from '../data/pc-files-trouble';
import { tick } from '../input/haptics';
import { PcConfirmSheet } from './confirm-sheet';
import { PcFilesLeave } from './pc-files-leave';

/** How many failed files are told by name; the rest is a number. */
const SHOWN_FAILURES = 3;

/**
 * The files in the Transfer sheet: send to the PC, and bring back one of the last it received. What is on the way lives in
 * `PcFiles` and goes on with the sheet closed. When nothing can be done, one line says what to do in place of the buttons.
 */
@Component({
  selector: 'app-pc-files-section',
  imports: [PcConfirmSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card ui-card" [attr.data-section]="'files'" aria-labelledby="pc-transfer-files">
      <h2 id="pc-transfer-files" i18n="@@pc.transfer.files">Arquivos</h2>

      @if (files.progress(); as now) {
        <div class="moving">
          <p
            class="progress"
            role="progressbar"
            aria-valuemin="0"
            aria-valuemax="100"
            [attr.aria-valuenow]="now.percent"
            [attr.aria-label]="now.name"
          >
            <span class="name">{{ now.name }}</span>&ngsp;
            <span class="count" i18n="@@pc.files.progress"
              >· {{ now.percent }}% · {{ now.position }} de {{ now.total }}</span
            >
          </p>
          <button
            type="button"
            class="ui-btn"
            [attr.data-action]="'cancel'"
            (click)="files.cancel()"
            i18n="@@pc.files.cancel"
          >
            Cancelar
          </button>
        </div>
        @if (now.cut && !files.door()) {
          <p class="hint" role="status" i18n="@@pc.files.cut">
            A conexão caiu. Continua de onde parou.
          </p>
        }
      }

      @if (files.door(); as door) {
        <p class="hint" role="status" [attr.data-door]="door.kind">{{ door.text }}</p>
        @if (door.kind !== 'closed') {
          <button
            type="button"
            class="ui-btn"
            [attr.data-action]="'retry'"
            (click)="files.retry()"
            i18n="@@pc.files.retry"
          >
            Tentar de Novo
          </button>
        }
      } @else {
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
          i18n="@@pc.files.inbox"
        >
          Arquivos Recebidos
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
      }

      @for (file of files.ready(); track file) {
        <div class="moving">
          <p class="progress">
            <span class="name">{{ file.name }}</span>
          </p>
          <button
            type="button"
            class="ui-btn"
            [attr.data-action]="'save'"
            [attr.aria-label]="saveLabel(file)"
            (click)="files.save(file)"
            i18n="@@pc.files.save"
          >
            Salvar no Celular
          </button>
        </div>
      }
      @if (files.notice(); as text) {
        <p class="ui-notice" role="status">{{ text }}</p>
      }
      @if (failures(); as lines) {
        <div class="ui-notice bad failures" role="alert">
          @for (line of lines; track $index) {
            <p>{{ line }}</p>
          }
        </div>
      }
    </section>

    @if (pending(); as chosen) {
      <app-pc-confirm-sheet
        #confirm
        [heading]="confirmHeading(chosen)"
        [text]="confirmText(chosen)"
        [confirmLabel]="confirmLabel"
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
  protected readonly failures = computed(() => {
    const all = this.files.failures();
    if (all.length === 0) return null;
    const more = all.length - SHOWN_FAILURES;
    const shown = all.slice(0, SHOWN_FAILURES);
    return more > 0
      ? [...shown, $localize`:@@pc.files.more-failures:E mais ${more}:count: não foram trocados.`]
      : shown;
  });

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

  protected saveLabel(file: File): string {
    return $localize`:@@pc.files.save-label:Salvar no Celular: ${file.name}:name:`;
  }

  protected confirmHeading(chosen: readonly File[]): string {
    return $localize`:@@pc.files.confirm.title:Enviar ${chosen.length}:count: Arquivos ao PC?`;
  }

  protected confirmText(chosen: readonly File[]): string {
    const bytes = chosen.reduce((total, file) => total + file.size, 0);
    return $localize`:@@pc.files.confirm.text:São ${fileSize(bytes)}:size: no total.`;
  }
}
