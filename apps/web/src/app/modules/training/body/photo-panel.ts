import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { PhotoInfo, PhotoUsage } from '../data/photos/photo';
import { PhotoStore } from '../data/photos/photo-store';
import { TrainingGlyph } from '../shell/training-glyph';
import { PrefersReducedMotion } from '../illustrations/prefers-reduced-motion';
import { TrainingSheet } from '../shell/training-sheet';
import { BodyGlyph } from './body-glyph';
import { formatBytes, formatFullDate } from './body-text';
import { BodyPhotosSkeleton } from './body-skeleton';

/** `src` é a miniatura da lista; a foto inteira só é lida ao ampliar ou comparar (`FullPhoto`). */
interface DisplayPhoto extends PhotoInfo {
  readonly src: string;
}

interface FullPhoto extends PhotoInfo {
  readonly src: string;
}

@Component({
  selector: 'app-body-photo-panel',
  imports: [BodyGlyph, TrainingGlyph, TrainingSheet, BodyPhotosSkeleton],
  template: `
    <section class="photos" aria-labelledby="photos-title">
      <h2 id="photos-title" class="ui-visually-hidden" i18n="@@training.body.photos.title">
        Fotos de Progresso
      </h2>
      <label class="primary ui-btn go add-photo">
        <app-body-glyph name="camera" />
        <span i18n="@@training.body.photos.add">Tirar ou Escolher Foto</span>
        <input
          type="file"
          [attr.accept]="'image/*'"
          [attr.capture]="'environment'"
          (change)="add($event)"
        />
      </label>
      <p class="ui-notice" i18n="@@training.body.photos.retention">
        Se o navegador apagar os dados do site, as fotos somem. Salve uma cópia.
      </p>
      @if (error(); as message) {
        <p class="ui-notice bad" role="alert">{{ message }}</p>
      }
      @if (message(); as status) {
        <p class="ui-notice ok" role="status">{{ status }}</p>
      }
      @if (!loaded()) {
        <app-body-photos-skeleton />
      } @else if (photos().length) {
        <div class="grid">
          @for (photo of photos(); track photo.id) {
            <article class="photo-card ui-card">
              <button
                class="image-button"
                type="button"
                (click)="view(photo)"
                [attr.aria-label]="viewLabel(photo.takenOn)"
              >
                <img
                  [src]="photo.src"
                  [alt]="photoAlt(photo.takenOn)"
                  [attr.loading]="'lazy'"
                  [attr.decoding]="'async'"
                />
              </button>
              <div class="photo-line">
                <time>{{ formatDate(photo.takenOn) }}</time>
                <button
                  class="photo-more"
                  type="button"
                  [attr.aria-haspopup]="'dialog'"
                  [attr.aria-label]="optionsLabel(photo.takenOn)"
                  (click)="options.set(photo)"
                >
                  <app-training-glyph name="dots" />
                </button>
              </div>
              <button
                class="compare-choice secondary ui-btn"
                type="button"
                [attr.aria-pressed]="selected().includes(photo.id)"
                (click)="toggle(photo.id)"
              >
                @if (selected().includes(photo.id)) {
                  <app-training-glyph name="check" />
                }
                <span i18n="@@training.body.photos.compare-select">Comparar</span>
              </button>
            </article>
          }
        </div>
        <p class="usage" aria-live="polite" i18n-aria-live="@@common.aria.polite">
          <span i18n="@@training.body.photos.usage">Fotos: {{ photoBytesText() }}</span>
          @if (usage()?.quotaBytes; as quota) {
            <span i18n="@@training.body.photos.quota-used">
              · {{ formatBytes(usage()?.usageBytes ?? 0) }} / {{ formatBytes(quota) }} do
              aparelho</span
            >
          }
        </p>
      } @else {
        <div class="empty ui-card calm">
          <span class="ui-tile lg"><app-body-glyph name="camera" /></span>
          <h3 i18n="@@training.body.photos.empty">Nenhuma Foto Ainda</h3>
        </div>
      }
      @if (comparison().length === 2) {
        <section #pair class="comparison ui-rise" aria-labelledby="compare-title">
          <h3 id="compare-title" i18n="@@training.body.photos.comparison">Comparação</h3>
          @for (photo of comparison(); track photo.id) {
            <figure>
              <img [src]="photo.src" [alt]="photoAlt(photo.takenOn)" [attr.decoding]="'async'" />
              <figcaption>{{ formatDate(photo.takenOn) }}</figcaption>
            </figure>
          }
        </section>
      }
      @if (options(); as photo) {
        <app-training-sheet
          #sheet
          [heading]="photoAlt(photo.takenOn)"
          (closed)="options.set(null); confirmingId.set(null)"
        >
          <ul class="photo-actions ui-group ui-plain">
            <li>
              <button
                class="ui-row"
                type="button"
                (click)="share(photo.id); sheet.close()"
                [attr.aria-label]="shareLabel(photo.takenOn)"
              >
                <span class="ui-row-text"
                  ><span class="ui-row-title" i18n="@@training.body.photos.share"
                    >Salvar</span
                  ></span
                >
                <app-body-glyph name="share" />
              </button>
            </li>
            @if (confirmingId() !== photo.id) {
              <li>
                <button
                  class="ui-row delete"
                  type="button"
                  (click)="confirmingId.set(photo.id)"
                  [attr.aria-label]="deleteLabel(photo.takenOn)"
                >
                  <span class="ui-row-text"
                    ><span class="ui-row-title" i18n="@@training.body.photos.delete"
                      >Apagar</span
                    ></span
                  >
                  <app-training-glyph name="trash" />
                </button>
              </li>
            }
          </ul>
          @if (confirmingId() === photo.id) {
            <div class="confirm" role="group" [attr.aria-label]="deleteLabel(photo.takenOn)">
              <button
                class="danger ui-btn"
                type="button"
                (click)="remove(photo.id); sheet.close()"
                i18n="@@training.body.photos.confirm-delete"
              >
                Apagar Foto
              </button>
              <button
                class="secondary ui-btn"
                type="button"
                (click)="confirmingId.set(null)"
                i18n="@@training.body.photos.cancel"
              >
                Cancelar
              </button>
            </div>
          }
        </app-training-sheet>
      }
      @if (viewing(); as photo) {
        <app-training-sheet [heading]="photoAlt(photo.takenOn)" (closed)="viewing.set(null)">
          <img class="large" [src]="photo.src" [alt]="photoAlt(photo.takenOn)" />
        </app-training-sheet>
      }
    </section>
  `,
  styleUrls: ['../shell/empty-card.css', './photo-panel.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BodyPhotoPanel {
  private readonly store = inject(PhotoStore);
  private readonly reducedMotion = inject(PrefersReducedMotion);
  protected readonly photos = signal<readonly DisplayPhoto[]>([]);
  /** A lista só vale depois da primeira leitura do aparelho: antes disso "nenhuma foto" seria uma afirmação falsa. */
  protected readonly loaded = signal(false);
  protected readonly usage = signal<PhotoUsage | null>(null);
  protected readonly selected = signal<readonly string[]>([]);
  protected readonly confirmingId = signal<string | null>(null);
  /** A foto cujas opções (salvar e apagar) estão abertas. */
  protected readonly options = signal<DisplayPhoto | null>(null);
  protected readonly viewing = signal<FullPhoto | null>(null);
  protected readonly error = signal('');
  protected readonly message = signal('');
  protected readonly comparison = signal<readonly FullPhoto[]>([]);

  private readonly pair = viewChild<ElementRef<HTMLElement>>('pair');

  constructor() {
    // A comparação nasce depois da última foto, fora da vista de quem tocou em "Comparar": a tela vai até ela.
    effect(() =>
      this.pair()?.nativeElement.scrollIntoView?.({
        behavior: untracked(this.reducedMotion.reduced) ? 'auto' : 'smooth',
        block: 'nearest',
      }),
    );
    effect(() => {
      this.store.revision();
      untracked(() => void this.load());
    });
  }

  protected formatBytes = formatBytes;
  protected formatDate = formatFullDate;
  protected photoBytesText = () => {
    const bytes = this.usage()?.photoBytes ?? 0;
    return bytes === 0 ? '0 KB' : formatBytes(bytes);
  };

  protected async add(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.error.set('');
    this.message.set('');
    let result: Awaited<ReturnType<PhotoStore['add']>>;
    try {
      result = await this.store.add(file);
    } catch {
      input.value = '';
      this.error.set(
        $localize`:@@training.body.photos.save-error:Não foi possível salvar a foto neste aparelho. Tente novamente.`,
      );
      return;
    }
    input.value = '';
    if (result.status === 'storage-full') {
      this.error.set(
        $localize`:@@training.body.photos.quota:Sem espaço no aparelho para guardar esta foto. Salve ou apague uma foto e tente de novo.`,
      );
    } else if (result.status === 'invalid-image') {
      this.error.set(
        $localize`:@@training.body.photos.invalid:Não foi possível abrir esta imagem. Escolha outra foto.`,
      );
    } else {
      this.message.set($localize`:@@training.body.photos.saved:Foto salva só neste aparelho.`);
    }
    await this.load();
  }

  protected async toggle(id: string): Promise<void> {
    const current = this.selected();
    const next = current.includes(id)
      ? current.filter((value) => value !== id)
      : [...current, id].slice(-2);
    this.selected.set(next);
    if (next.length !== 2) {
      this.comparison.set([]);
      return;
    }
    // A comparação mostra as duas fotos inteiras: só agora elas são lidas e viram `data:`.
    const pair = await Promise.all(next.map((value) => this.full(value)));
    // Se a seleção mudou enquanto as fotos eram lidas, esta resposta ficou velha.
    if (this.selected() !== next) return;
    this.comparison.set(pair.filter((photo): photo is FullPhoto => photo !== null));
  }

  protected async view(photo: DisplayPhoto): Promise<void> {
    const full = await this.full(photo.id);
    if (full !== null) this.viewing.set(full);
  }

  protected async remove(id: string): Promise<void> {
    await this.store.remove(id);
    this.selected.set(this.selected().filter((value) => value !== id));
    this.comparison.set([]);
    await this.load();
  }
  protected async share(id: string): Promise<void> {
    this.error.set('');
    this.message.set('');
    try {
      const outcome = await this.store.shareFile(id);
      if (outcome === 'not-saved') {
        this.error.set(
          $localize`:@@training.body.photos.not-saved:Não foi possível salvar a foto. Ela continua neste aparelho; tente de novo.`,
        );
        return;
      }
      this.message.set(
        outcome === 'shared'
          ? $localize`:@@training.body.photos.shared:Foto enviada para compartilhar.`
          : outcome === 'downloaded'
            ? $localize`:@@training.body.photos.downloaded:Uma cópia da foto foi salva.`
            : $localize`:@@training.body.photos.share-cancelled:Compartilhamento cancelado.`,
      );
    } catch {
      this.error.set(
        $localize`:@@training.body.photos.share-error:Não foi possível salvar ou compartilhar esta foto.`,
      );
    }
  }
  protected viewLabel(date: string): string {
    return $localize`:@@training.body.photos.view:Ver foto de ${formatFullDate(date)}:date:`;
  }
  protected optionsLabel(date: string): string {
    return $localize`:@@training.body.photos.options:Opções da foto de ${formatFullDate(date)}:date:`;
  }
  protected deleteLabel(date: string): string {
    return $localize`:@@training.body.photos.delete-label:Apagar foto de ${formatFullDate(date)}:date:`;
  }
  protected shareLabel(date: string): string {
    return $localize`:@@training.body.photos.share-label:Salvar foto de ${formatFullDate(date)}:date:`;
  }
  protected photoAlt(date: string): string {
    return $localize`:@@training.body.photos.alt:Foto de progresso de ${formatFullDate(date)}:date:`;
  }

  /** A foto inteira (bytes em `data:`) de um id que ainda está na lista. */
  private async full(id: string): Promise<FullPhoto | null> {
    const info = this.photos().find((photo) => photo.id === id);
    if (info === undefined) return null;
    const src = await this.store.dataUrl(id).catch(() => null);
    return src === null ? null : { ...info, src };
  }

  private async load(): Promise<void> {
    try {
      const [items, usage] = await Promise.all([this.store.list(), this.store.usage()]);
      const photos = await Promise.all(
        items.map(async (photo) => ({
          ...photo,
          src: (await this.store.thumbUrl(photo.id)) ?? '',
        })),
      );
      this.photos.set(photos.filter((photo) => photo.src.startsWith('data:')));
      this.usage.set(usage);
    } catch {
      this.photos.set([]);
      this.usage.set(null);
      this.error.set(
        $localize`:@@training.body.photos.load-error:Não foi possível acessar as fotos salvas neste aparelho.`,
      );
    } finally {
      this.loaded.set(true);
    }
  }
}
