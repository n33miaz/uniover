import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';
import { PcFiles } from '../data/pc-files';
import {
  PcFilesManager,
  type PcFilesAnswer,
  type PcFilesFocus,
  type PcFilesQuestion,
  type PcPlaceRow,
} from '../data/pc-files-manager';
import { fileSize } from '../data/pc-files-trouble';
import { PcStore } from '../data/pc-store';
import { PC_FILES_CAPABILITY } from '../data/pc-types';
import { tick } from '../input/haptics';
import { PcConfirmSheet } from '../ui/confirm-sheet';
import { PcFilesBar } from '../ui/files-bar';
import { PcFilesList } from '../ui/files-list';
import { PcFilesMenuSheet, type PcFilesAction } from '../ui/files-menu-sheet';
import { PcFilesNameSheet } from '../ui/files-name-sheet';
import { PcFilesLeave } from '../ui/pc-files-leave';
import { PcIcon } from '../ui/pc-icon';
import { PcSheet } from '../ui/pc-sheet';

type Sheet =
  | { readonly kind: 'folder' | 'new' }
  | { readonly kind: 'file' | 'rename'; readonly row: PcPlaceRow };

/**
 * The files of the PC: the folders it publishes, what is in them, and what can be done there. The walk and the changes live
 * in `PcFilesManager` and the transfers in `PcFiles`; here is only what is on the screen. The folder on show is in neither
 * the address nor the storage, so the page always opens at the start.
 */
@Component({
  selector: 'app-pc-files-page',
  imports: [
    LoadingFrame,
    PcConfirmSheet,
    PcFilesBar,
    PcFilesList,
    PcFilesMenuSheet,
    PcFilesNameSheet,
    PcIcon,
    PcSheet,
    Skeleton,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (closedText(); as text) {
      <p class="ui-notice">{{ text }}</p>
    } @else {
      <div class="top">
        <nav aria-label="Caminho da pasta" i18n-aria-label="@@pc.files.trail.label">
          <ol
            #way
            class="ui-plain edge-fade"
            [class.more-before]="cut()"
            (scroll)="cut.set(way.scrollLeft > 0)"
          >
            @for (label of manager.trail(); track $index) {
              <li>
                @if ($last) {
                  <span #here class="here" tabindex="-1" [attr.aria-current]="'page'">{{
                    label
                  }}</span>
                } @else {
                  <button type="button" (click)="manager.goTo($index)">{{ label }}</button>
                  <app-pc-icon name="right" />
                }
              </li>
            }
          </ol>
        </nav>
        @if (manager.folder()) {
          <!-- While selecting, the way out is in the bar. -->
          @if (hasRows() && manager.selection() === null) {
            <button
              type="button"
              class="ui-btn"
              [attr.data-action]="'select'"
              (click)="startSelection()"
              i18n="@@pc.files.select"
            >
              Selecionar
            </button>
          }
          <button
            type="button"
            class="ui-btn"
            [attr.data-action]="'folder-menu'"
            [attr.aria-haspopup]="'dialog'"
            aria-label="Ações da pasta"
            i18n-aria-label="@@pc.files.folder-menu"
            (click)="sheet.set({ kind: 'folder' })"
          >
            <app-pc-icon name="more" />
          </button>
        }
      </div>

      @if (manager.rows(); as rows) {
        @if (rows.length > 0) {
          <app-pc-files-list
            class="ui-rise"
            [rows]="rows"
            [label]="here()"
            [selection]="manager.selection()"
            [more]="manager.more() && manager.trouble() === null"
            [loading]="manager.loading()"
            (opened)="tap($event)"
            (held)="hold($event)"
            (ending)="manager.loadMore()"
          />
        } @else {
          <div class="empty">
            <app-pc-icon name="folder" />
            <h2 i18n="@@pc.files.empty">Pasta Vazia</h2>
            @if (manager.folder()) {
              <button
                type="button"
                class="ui-btn"
                (click)="picker.click()"
                i18n="@@pc.files.send-here"
              >
                Enviar para Esta Pasta
              </button>
            }
          </div>
        }
      } @else if (manager.trouble(); as trouble) {
        <div class="empty">
          <p
            class="ui-notice"
            [class.bad]="trouble.kind !== 'pending'"
            [attr.role]="trouble.kind === 'pending' ? 'status' : 'alert'"
          >
            {{ trouble.text }}
          </p>
          @if (trouble.kind !== 'closed' && !manager.loading()) {
            <button
              type="button"
              class="ui-btn"
              [attr.data-action]="'retry'"
              (click)="manager.retry()"
              i18n="@@pc.files.retry"
            >
              Tentar de Novo
            </button>
          }
        </div>
      } @else if (manager.loading()) {
        <app-loading-frame [label]="loadingLabel" [reload]="false" (retried)="manager.retry()">
          <div class="ui-group">
            @for (bone of bones; track bone) {
              <div class="ui-row bones">
                <span appSkeleton class="icon"></span>
                <span class="ui-row-text">
                  <span appSkeleton class="name"></span>
                  @if (manager.folder()) {
                    <span appSkeleton class="about"></span>
                  }
                </span>
              </div>
            }
          </div>
        </app-loading-frame>
      }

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
      <app-pc-files-bar (renaming)="renameSelected()" />

      @switch (sheet()?.kind) {
        @case ('folder') {
          <app-pc-files-menu-sheet
            [heading]="here()"
            [actions]="folderActions()"
            (chosen)="inFolder($event, picker)"
            (closed)="sheet.set(null)"
          />
        }
        @case ('file') {
          <app-pc-files-menu-sheet
            [heading]="sheetRow()!.name"
            [about]="sizeOf(sheetRow()!.size)"
            [actions]="fileActions()"
            (chosen)="onFile($event)"
            (closed)="sheet.set(null)"
          />
        }
        @case ('new') {
          <app-pc-files-name-sheet
            #name
            [heading]="newLabel"
            [confirmLabel]="createLabel"
            [busy]="naming()"
            [error]="nameError()"
            (accepted)="create($event)"
            (stopped)="manager.cancelChange()"
            (closed)="sheet.set(null)"
          />
        }
        @case ('rename') {
          <app-pc-files-name-sheet
            #name
            [heading]="renameLabel"
            [confirmLabel]="renameLabel"
            [initial]="sheetRow()!.name"
            [kind]="sheetRow()!.kind"
            [busy]="naming()"
            [error]="nameError()"
            (accepted)="rename(sheetRow()!, $event)"
            (stopped)="manager.cancelChange()"
            (closed)="sheet.set(null)"
          />
        }
      }

      @if (manager.question(); as question) {
        @if (question.kind === 'conflict') {
          <app-pc-sheet
            #conflict
            [heading]="conflictHeading(question.names)"
            [showHeading]="true"
            (closed)="answered()"
          >
            <div class="answers">
              @if (question.replace) {
                <button
                  type="button"
                  class="ui-btn danger"
                  [attr.data-answer]="'replace'"
                  (click)="answer(conflict, 'replace')"
                  i18n="@@pc.files.conflict.replace"
                >
                  Substituir
                </button>
              }
              <button
                type="button"
                class="ui-btn primary"
                [attr.data-answer]="'both'"
                (click)="answer(conflict, 'both')"
                i18n="@@pc.files.conflict.both"
              >
                Manter os Dois
              </button>
              <button
                type="button"
                class="ui-btn"
                [attr.data-answer]="'no'"
                (click)="conflict.close()"
                i18n="@@pc.files.cancel"
              >
                Cancelar
              </button>
            </div>
          </app-pc-sheet>
        } @else {
          <app-pc-confirm-sheet
            #confirm
            [heading]="asking().heading"
            [text]="asking().text"
            [confirmLabel]="asking().yes"
            [danger]="question.kind === 'recycle'"
            (confirmed)="answer(confirm, 'yes')"
            (closed)="answered()"
          />
        }
      }
    }
  `,
  styleUrls: ['../../../shared/ui/edge-fade.css', './files.page.css'],
})
export class FilesPage {
  /** This page shows its own failures: the shell does not repeat them. */
  readonly tellsFailures = true;
  protected readonly manager = inject(PcFilesManager);
  protected readonly files = inject(PcFiles);
  private readonly store = inject(PcStore);
  private readonly doc = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  protected readonly sheet = signal<Sheet | null>(null);
  protected readonly naming = signal(false);
  protected readonly nameError = signal<string | null>(null);
  /** Part of the way is past the edge, before where the person is. */
  protected readonly cut = signal(false);
  protected readonly sizeOf = fileSize;
  protected readonly bones = [1, 2, 3, 4, 5];
  protected readonly loadingLabel = $localize`:@@pc.files.loading:Carregando a pasta…`;
  protected readonly newLabel = $localize`:@@pc.files.action.new:Nova Pasta`;
  protected readonly createLabel = $localize`:@@pc.files.action.create:Criar`;
  protected readonly renameLabel = $localize`:@@pc.files.action.rename:Renomear`;

  private readonly list = viewChild(PcFilesList);
  private readonly current = viewChild<ElementRef<HTMLElement>>('here');
  private readonly way = viewChild<ElementRef<HTMLElement>>('way');
  private readonly nameSheet = viewChild<PcFilesNameSheet>('name');
  /** The file whose actions are on show: its sheet closes before the action begins. */
  private acting: PcPlaceRow | null = null;
  /** What was answered, and to which question: one that left meanwhile answers nothing. */
  private reply: { readonly to: PcFilesQuestion | null; readonly answer: PcFilesAnswer } | null =
    null;
  private focused: PcFilesFocus | null = null;

  /** Why there is nothing to show at all, or `null`. */
  protected readonly closedText = computed(() => {
    if (!this.files.allowed()) {
      return $localize`:@@pc.files.forbidden:Sua conta não tem permissão para arquivos.`;
    }
    return this.store.capabilities().includes(PC_FILES_CAPABILITY)
      ? null
      : $localize`:@@pc.files.unsupported:Este PC ainda não troca arquivos. Ligue os arquivos no programa do PC.`;
  });
  protected readonly here = computed(() => this.manager.trail().at(-1) ?? '');
  protected readonly hasRows = computed(() => (this.manager.rows()?.length ?? 0) > 0);
  protected readonly sheetRow = computed(() => {
    const sheet = this.sheet();
    return sheet && 'row' in sheet ? sheet.row : null;
  });

  protected readonly folderActions = computed<readonly PcFilesAction[]>(() => [
    { id: 'new', icon: 'folder-new', label: this.newLabel, disabled: this.manager.busy() },
    {
      id: 'send',
      icon: 'send',
      label: $localize`:@@pc.files.send-here:Enviar para Esta Pasta`,
    },
  ]);
  protected readonly fileActions = computed<readonly PcFilesAction[]>(() => [
    {
      id: 'bring',
      icon: 'receive',
      label: $localize`:@@pc.files.bring:Trazer para o Celular`,
    },
    { id: 'copy', icon: 'copy', label: $localize`:@@pc.files.action.copy:Copiar` },
    { id: 'move', icon: 'move', label: $localize`:@@pc.files.action.move:Mover` },
    { id: 'rename', icon: 'rename', label: this.renameLabel, disabled: this.manager.busy() },
    {
      id: 'recycle',
      icon: 'trash',
      label: $localize`:@@pc.files.action.recycle:Mandar para a Lixeira`,
      disabled: this.manager.busy(),
    },
  ]);

  /** The words of the question on show. */
  protected readonly asking = computed(() => wordsOf(this.manager.question()));

  constructor() {
    inject(PcFilesLeave);
    // What this visit told was seen; what happens later waits for the next one.
    inject(DestroyRef).onDestroy(() => this.files.clear());
    // The first answer of the shell may still be on its way with the permissions, or with what the PC declares.
    let entered = false;
    effect(() => {
      if (this.closedText() !== null || entered) return;
      entered = true;
      untracked(() => this.manager.enter());
    });
    effect(() => {
      this.manager.trail();
      untracked(() => this.sheet.set(null));
    });
    // The buttons beside the way take room from it when the rows arrive.
    effect(() => {
      this.manager.trail();
      this.hasRows();
      untracked(() =>
        this.afterDraw(() => {
          const way = this.way()?.nativeElement;
          if (way) way.scrollLeft = way.scrollWidth;
        }),
      );
    });
    effect(() => {
      const focus = this.manager.focus();
      if (!focus || focus === this.focused) return;
      // After a change the list is still being read again, and the sheet it came from still has the focus.
      if (!focus.always && (this.manager.loading() || this.sheet() !== null)) return;
      this.focused = focus;
      untracked(() => this.afterDraw(() => this.place(focus)));
    });
  }

  private afterDraw(run: () => void): void {
    afterNextRender(run, { injector: this.injector });
  }

  /** Another folder: the focus and the list go where they belong. After a change, only a focus that was lost moves. */
  private place(focus: PcFilesFocus): void {
    const list = this.list();
    const { activeElement } = this.doc;
    if (focus.always) {
      this.doc.defaultView?.scrollTo({ top: this.manager.scroll, behavior: 'instant' });
    } else if (activeElement && activeElement !== this.doc.body) {
      if (focus.id !== null) list?.show(focus.id);
      return;
    }
    if (!list?.focusOn(focus.id, focus.index)) {
      this.current()?.nativeElement.focus({ preventScroll: true });
    }
  }

  // ---- the list ----------------------------------------------------------------------------------

  protected tap(row: PcPlaceRow): void {
    tick();
    if (this.manager.selection()) this.manager.toggle(row);
    else if (row.kind !== 'file') this.manager.open(row);
    else {
      this.acting = row;
      this.sheet.set({ kind: 'file', row });
    }
  }

  protected hold(row: PcPlaceRow): void {
    if (this.manager.selection()) this.manager.toggle(row);
    else this.manager.select(row);
  }

  protected startSelection(): void {
    tick();
    this.manager.select();
    // The button that was tapped leaves: the focus goes on to what there is to mark.
    this.afterDraw(() => this.list()?.focusOn(null, 0));
  }

  // ---- the actions -------------------------------------------------------------------------------

  protected inFolder(action: string, picker: HTMLInputElement): void {
    tick();
    // The picker of the phone only opens inside the tap.
    if (action === 'send') picker.click();
    else this.askName({ kind: 'new' });
  }

  protected onFile(action: string): void {
    const row = this.acting;
    if (!row) return;
    tick();
    switch (action) {
      case 'bring':
        this.manager.bring([row]);
        return;
      case 'copy':
      case 'move':
        this.manager.take(action, [row]);
        return;
      case 'rename':
        this.askName({ kind: 'rename', row });
        return;
      case 'recycle':
        this.manager.recycle([row]);
        return;
    }
  }

  protected renameSelected(): void {
    const [row] = this.manager.selected();
    if (row) this.askName({ kind: 'rename', row });
  }

  protected picked(picker: HTMLInputElement): void {
    const chosen = Array.from(picker.files ?? []);
    // The same file can be picked again.
    picker.value = '';
    if (chosen.length === 0) return;
    tick();
    this.manager.send(chosen);
  }

  private askName(sheet: Sheet): void {
    this.nameError.set(null);
    this.sheet.set(sheet);
  }

  protected create(name: string): Promise<void> {
    return this.give(this.manager.createFolder(name));
  }

  protected async rename(row: PcPlaceRow, name: string): Promise<void> {
    await this.give(this.manager.rename(row, name));
    if (this.nameError() === null) this.manager.endSelection();
  }

  /** What went wrong is told where the name was typed, or in the page when the person closed the sheet meanwhile. */
  private async give(change: Promise<string | null>): Promise<void> {
    const sheet = this.sheet();
    this.nameError.set(null);
    this.naming.set(true);
    const trouble = await change;
    this.naming.set(false);
    if (this.sheet() !== sheet) {
      if (trouble !== null) this.manager.problem.set(trouble);
      return;
    }
    this.nameError.set(trouble);
    if (trouble === null) this.nameSheet()?.close();
  }

  // ---- the questions -----------------------------------------------------------------------------

  protected answer(sheet: { close(): void }, answer: PcFilesAnswer): void {
    tick();
    this.reply = { to: this.manager.question(), answer };
    sheet.close();
  }

  /** The question left the screen: with an answer, or with none. */
  protected answered(): void {
    const { reply } = this;
    this.reply = null;
    if (reply && reply.to === this.manager.question()) this.manager.accept(reply.answer);
    else this.manager.dismiss();
  }

  protected conflictHeading(names: readonly string[]): string {
    return names.length === 1
      ? $localize`:@@pc.files.conflict.one:Já existe ${names[0]}:name: aqui.`
      : $localize`:@@pc.files.conflict.many:Já existem itens com esses nomes aqui.`;
  }
}

interface Words {
  readonly heading: string;
  readonly text: string;
  readonly yes: string;
}

function wordsOf(question: PcFilesQuestion | null): Words {
  switch (question?.kind) {
    case 'recycle': {
      const { rows } = question;
      return {
        heading:
          rows.length === 1
            ? $localize`:@@pc.files.recycle.one:Mandar 1 item para a Lixeira do PC?`
            : $localize`:@@pc.files.recycle.many:Mandar ${rows.length}:count: itens para a Lixeira do PC?`,
        text:
          rows.length === 1
            ? rows[0].name
            : $localize`:@@pc.files.recycle.text:Dá para restaurar pela Lixeira, no PC.`,
        yes: $localize`:@@pc.files.recycle.yes:Mandar`,
      };
    }
    case 'move-folder': {
      const { names, to } = question;
      return {
        heading:
          names.length === 1
            ? $localize`:@@pc.files.move.one:Mover ${names[0]}:name: para ${to}:folder:?`
            : $localize`:@@pc.files.move.many:Mover ${names.length}:count: itens para ${to}:folder:?`,
        text: $localize`:@@pc.files.move.text:Uma pasta vai com tudo o que há nela.`,
        yes: $localize`:@@pc.files.action.move:Mover`,
      };
    }
    case 'bring':
      return {
        heading: $localize`:@@pc.files.confirm.bring:Trazer ${question.rows.length}:count: Arquivos para o Celular?`,
        text: totalOf(question.rows),
        yes: $localize`:@@pc.files.confirm.bring-yes:Trazer`,
      };
    case 'send':
      return {
        heading: $localize`:@@pc.files.confirm.title:Enviar ${question.files.length}:count: Arquivos ao PC?`,
        text: totalOf(question.files),
        yes: $localize`:@@pc.files.confirm.send:Enviar`,
      };
    default:
      return { heading: '', text: '', yes: '' };
  }
}

function totalOf(files: readonly { readonly size: number }[]): string {
  const bytes = files.reduce((total, { size }) => total + size, 0);
  return $localize`:@@pc.files.confirm.text:São ${fileSize(bytes)}:size: no total.`;
}
