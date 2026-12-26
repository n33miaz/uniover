import { ChangeDetectionStrategy, Component, computed, inject, output } from '@angular/core';
import { PcFiles } from '../data/pc-files';
import type { PcChangeWorking } from '../data/pc-files-changes';
import { PcFilesManager } from '../data/pc-files-manager';
import { tick } from '../input/haptics';
import { PcFilesMoving } from './files-moving';
import { PcIcon } from './pc-icon';

/**
 * What stays at hand at the bottom of the page of the files, only while there is something to say: what did not work, what
 * the PC is doing, what is on the way to or from the phone, and the actions of the selection, or where to paste.
 */
@Component({
  selector: 'app-pc-files-bar',
  imports: [PcFilesMoving, PcIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="ui-visually-hidden" role="status">{{ said() }}</p>
    @if (shown()) {
      <section
        class="bar"
        [animate.leave]="'leaving'"
        aria-label="Ações dos arquivos"
        i18n-aria-label="@@pc.files.bar.label"
      >
        @if (manager.problem(); as text) {
          <div class="ui-notice bad line" role="alert">
            <span>{{ text }}</span>
            <button
              type="button"
              class="ui-btn"
              [attr.data-action]="'dismiss'"
              (click)="manager.problem.set(null)"
              i18n="@@pc.files.bar.dismiss"
            >
              Entendi
            </button>
          </div>
        }
        @if (listTrouble(); as trouble) {
          <div class="ui-notice bad line" role="alert">
            <span>{{ trouble.text }}</span>
            <button type="button" class="ui-btn" (click)="manager.retry()" i18n="@@pc.files.retry">
              Tentar de Novo
            </button>
          </div>
        }
        @if (manager.lost()) {
          <p class="ui-notice warn" [attr.data-state]="'lost'">{{ lostText }}</p>
        }
        @if (manager.working(); as now) {
          <div class="line" [attr.data-state]="'working'">
            <span>
              <b>{{ doing() }}</b>
              @if (waiting(now); as why) {
                <small>{{ why }}</small>
              }
            </span>
            <button
              type="button"
              class="ui-btn"
              [attr.data-action]="'cancel-change'"
              [disabled]="now.cancelling"
              (click)="manager.cancelChange()"
              i18n="@@pc.files.cancel"
            >
              Cancelar
            </button>
          </div>
        }
        @if (transfers()) {
          <app-pc-files-moving [ahead]="false" />
          @if (ended()) {
            <button
              type="button"
              class="ui-btn"
              [attr.data-action]="'seen'"
              (click)="files.clear()"
              i18n="@@pc.files.bar.dismiss"
            >
              Entendi
            </button>
          }
        }
        @if (manager.selection()) {
          <div class="line">
            <b>{{ count() }}</b>
            <button
              type="button"
              class="ui-btn"
              [attr.data-action]="'end-selection'"
              (click)="manager.endSelection()"
              i18n="@@pc.files.cancel"
            >
              Cancelar
            </button>
          </div>
          @if (manager.selected().length > 0) {
            <div class="actions">
              <button type="button" [attr.data-action]="'copy'" (click)="act(copy)">
                <app-pc-icon name="copy" /><span i18n="@@pc.files.action.copy">Copiar</span>
              </button>
              <button type="button" [attr.data-action]="'move'" (click)="act(move)">
                <app-pc-icon name="move" /><span i18n="@@pc.files.action.move">Mover</span>
              </button>
              @if (manager.selected().length === 1) {
                <button
                  type="button"
                  [attr.data-action]="'rename'"
                  [disabled]="manager.busy()"
                  (click)="act(rename)"
                >
                  <app-pc-icon name="rename" /><span i18n="@@pc.files.action.rename">Renomear</span>
                </button>
              }
              @if (canBring()) {
                <button
                  type="button"
                  [attr.data-action]="'bring'"
                  aria-label="Trazer para o Celular"
                  i18n-aria-label="@@pc.files.bring"
                  (click)="act(bring)"
                >
                  <app-pc-icon name="receive" /><span i18n="@@pc.files.confirm.bring-yes"
                    >Trazer</span
                  >
                </button>
              }
              <button
                type="button"
                [attr.data-action]="'recycle'"
                aria-label="Mandar para a Lixeira"
                i18n-aria-label="@@pc.files.action.recycle"
                [disabled]="manager.busy()"
                (click)="act(recycle)"
              >
                <app-pc-icon name="trash" /><span i18n="@@pc.files.action.recycle-short"
                  >Lixeira</span
                >
              </button>
            </div>
          }
        }
        @if (manager.clipboard()) {
          <p>
            <b class="carrying">{{ carrying() }}</b>
            @if (manager.pasteBlock(); as why) {
              <small id="pc-files-paste-why">{{ why }}</small>
            }
          </p>
          <div class="sheet-buttons">
            <button
              type="button"
              class="ui-btn"
              [attr.data-action]="'drop'"
              (click)="manager.drop()"
              i18n="@@pc.files.cancel"
            >
              Cancelar
            </button>
            <button
              type="button"
              class="ui-btn primary"
              [attr.data-action]="'paste'"
              [attr.aria-describedby]="manager.pasteBlock() ? 'pc-files-paste-why' : null"
              [disabled]="manager.busy() || manager.pasteBlock() !== null"
              (click)="act(paste)"
              i18n="@@pc.files.action.paste"
            >
              Colar Aqui
            </button>
          </div>
        }
      </section>
    }
  `,
  styleUrl: './files-bar.css',
})
export class PcFilesBar {
  protected readonly manager = inject(PcFilesManager);
  protected readonly files = inject(PcFiles);
  /** The person wants another name for the only item selected. */
  readonly renaming = output<void>();

  protected readonly lostText = $localize`:@@pc.files.folder.lost:Sem conexão com o PC. Continua quando ela voltar.`;
  /** With the list on show; without one it is told in its place. */
  protected readonly listTrouble = computed(() =>
    this.manager.rows() === null ? null : this.manager.trouble(),
  );
  protected readonly ended = computed(
    () =>
      !this.files.busy() &&
      (this.files.notice() !== null ||
        this.files.failures().length > 0 ||
        this.files.told() !== null),
  );
  protected readonly transfers = computed(
    () => this.files.busy() || this.ended() || this.files.ready().length > 0,
  );
  protected readonly shown = computed(
    () =>
      this.manager.problem() !== null ||
      this.listTrouble() !== null ||
      this.manager.lost() ||
      this.manager.busy() ||
      this.transfers() ||
      this.manager.selection() !== null ||
      this.manager.clipboard() !== null,
  );
  protected readonly canBring = computed(() =>
    this.manager.selected().every(({ kind, onPc }) => kind === 'file' && onPc),
  );
  protected readonly count = computed(() => {
    const { length } = this.manager.selected();
    if (length === 0) return $localize`:@@pc.files.selected.none:Nenhum item selecionado`;
    return length === 1
      ? $localize`:@@pc.files.selected.one:1 item selecionado`
      : $localize`:@@pc.files.selected.many:${length}:count: itens selecionados`;
  });
  protected readonly carrying = computed(() => {
    const held = this.manager.clipboard();
    if (!held) return '';
    const what = itemsText(held.names);
    return held.kind === 'copy'
      ? $localize`:@@pc.files.carrying.copy:Copiar ${what}:items:`
      : $localize`:@@pc.files.carrying.move:Mover ${what}:items:`;
  });
  protected readonly doing = computed(() => {
    const now = this.manager.working();
    return now ? doingText(now) : '';
  });
  /** One line that is always there, so that each change of it is heard. */
  protected readonly said = computed(() => {
    if (this.manager.lost()) return this.lostText;
    if (this.manager.working()) return this.doing();
    if (this.manager.selection()) return this.count();
    return this.carrying();
  });

  protected readonly copy = () => this.manager.take('copy');
  protected readonly move = () => this.manager.take('move');
  protected readonly rename = () => this.renaming.emit();
  protected readonly bring = () => this.manager.bring(this.manager.selected());
  protected readonly recycle = () => this.manager.recycle(this.manager.selected());
  protected readonly paste = () => void this.manager.paste();

  protected act(action: () => void): void {
    tick();
    action();
  }

  protected waiting(now: PcChangeWorking): string | null {
    if (now.cancelFailed) {
      return $localize`:@@pc.files.working.not-cancelled:Não deu para cancelar. Tente de novo.`;
    }
    if (now.cancelling) return $localize`:@@pc.files.working.cancelling:Cancelando…`;
    switch (now.waiting) {
      case 'owner':
        return $localize`:@@pc.files.pending:Aceite no PC para continuar.`;
      case 'connection':
        return this.lostText;
      case 'pc':
        return $localize`:@@pc.files.working.slow:O PC ainda está trabalhando.`;
      default:
        return null;
    }
  }
}

function itemsText(names: readonly string[]): string {
  return names.length === 1 ? names[0] : $localize`:@@pc.files.items:${names.length}:count: itens`;
}

function doingText({ kind, count }: PcChangeWorking): string {
  const what =
    count === 1
      ? $localize`:@@pc.files.items.one:1 item`
      : $localize`:@@pc.files.items:${count}:count: itens`;
  switch (kind) {
    case 'folder':
      return $localize`:@@pc.files.working.folder:Criando a pasta…`;
    case 'rename':
      return $localize`:@@pc.files.working.rename:Mudando o nome…`;
    case 'copy':
      return $localize`:@@pc.files.working.copy:Copiando ${what}:items:…`;
    case 'move':
      return $localize`:@@pc.files.working.move:Movendo ${what}:items:…`;
    case 'recycle':
      return $localize`:@@pc.files.working.recycle:Mandando ${what}:items: para a Lixeira…`;
  }
}
