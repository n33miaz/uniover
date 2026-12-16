import { ChangeDetectionStrategy, Component, DOCUMENT, inject } from '@angular/core';
import { version } from '../../../../package.json';

/**
 * A versão do build que roda neste aparelho e, quando a imagem o carimbou no index.html
 * (`scripts/stamp-commit.mjs`), o commit dele. Nunca vem da API: um app instalado pode estar atrás do servidor.
 */
@Component({
  selector: 'app-version-line',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (commit) {
      <span i18n="@@app.version-line.with-commit">Versão {{ version }} ({{ commit }})</span>
    } @else {
      <span i18n="@@app.version-line">Versão {{ version }}</span>
    }`,
  styles: `
    :host {
      display: block;
      color: var(--a-ink2);
      font-size: var(--fs-label);
      font-variant-numeric: tabular-nums;
      line-height: 1.25;
      text-align: center;
      -webkit-user-select: text;
      user-select: text;
    }
  `,
})
export class VersionLine {
  protected readonly version = version;
  protected readonly commit =
    inject(DOCUMENT).querySelector<HTMLMetaElement>('meta[name="uniover-commit"]')?.content || null;
}
