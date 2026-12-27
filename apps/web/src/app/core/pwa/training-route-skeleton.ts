import { Component } from '@angular/core';

/**
 * As formas das telas internas do treino (sessão, biblioteca, rotinas, avaliações): o CSS global mostra as da rota atual.
 * Fica no próprio elemento `bs-route-content`, sem criar outro, para a árvore seguir igual à do `index.html`.
 */
@Component({
  // eslint-disable-next-line @angular-eslint/component-selector -- um elemento a mais mudaria a árvore comparada com o index.html
  selector: '[appTrainingRouteSkeleton]',
  template: `
    <div class="bs-route-head">
      <span class="bone ui-skeleton bs-line bs-big bs-w60"></span
      ><span class="bone ui-skeleton bs-chip"></span>
    </div>
    <div class="bs-route-hero">
      <span class="bone ui-skeleton bs-line bs-w40"></span
      ><span class="bone ui-skeleton bs-line bs-big bs-w80"></span
      ><span class="bone ui-skeleton bs-route-art"></span>
    </div>
    <div class="bs-route-strip">
      <span class="bone ui-skeleton bs-segment"></span
      ><span class="bone ui-skeleton bs-segment"></span
      ><span class="bone ui-skeleton bs-segment"></span>
    </div>
    <div class="bs-route-panel">
      <span class="bone ui-skeleton bs-line bs-w60"></span
      ><span class="bone ui-skeleton bs-input"></span><span class="bone ui-skeleton bs-input"></span
      ><span class="bone ui-skeleton bs-cta"></span>
    </div>
    <div class="bs-route-grid">
      <span class="bone ui-skeleton bs-route-card"></span
      ><span class="bone ui-skeleton bs-route-card"></span
      ><span class="bone ui-skeleton bs-route-card"></span
      ><span class="bone ui-skeleton bs-route-card"></span>
    </div>
    <div class="bs-route-list">
      <span class="bs-route-row"
        ><span class="bone ui-skeleton bs-line bs-w60"></span
        ><span class="bone ui-skeleton bs-line bs-w40"></span></span
      ><span class="bs-route-row"
        ><span class="bone ui-skeleton bs-line bs-w60"></span
        ><span class="bone ui-skeleton bs-line bs-w40"></span></span
      ><span class="bs-route-row"
        ><span class="bone ui-skeleton bs-line bs-w60"></span
        ><span class="bone ui-skeleton bs-line bs-w40"></span></span
      ><span class="bs-route-row"
        ><span class="bone ui-skeleton bs-line bs-w60"></span
        ><span class="bone ui-skeleton bs-line bs-w40"></span
      ></span>
    </div>
    <div class="bs-route-about">
      <span class="bone ui-skeleton bs-section-label"></span>
      <div class="bs-pane">
        <div class="bs-pane-row">
          <span class="bone ui-skeleton bs-line bs-w40"></span
          ><span class="bone ui-skeleton bs-line bs-w20"></span>
        </div>
        <div class="bs-pane-row">
          <span class="bone ui-skeleton bs-line bs-w40"></span
          ><span class="bone ui-skeleton bs-line bs-w20"></span>
        </div>
      </div>
      <span class="bone ui-skeleton bs-section-label bs-w60"></span>
      <div class="bs-pane bs-pane-link">
        <span class="bone ui-skeleton bs-icon"></span
        ><span class="bone ui-skeleton bs-line bs-w30"></span>
      </div>
    </div>
    <div class="bs-route-scrim"></div>
    <div class="bs-route-sheet">
      <span class="bone ui-skeleton bs-line bs-big bs-w40 bs-sheet-title"></span>
      <span class="bs-sheet-text"
        ><span class="bone ui-skeleton bs-line bs-w80"></span
        ><span class="bone ui-skeleton bs-line bs-w60"></span
      ></span>
      <div class="bs-row">
        <span class="bs-lines"
          ><span class="bone ui-skeleton bs-line bs-w80"></span
          ><span class="bone ui-skeleton bs-line bs-w40"></span></span
        ><span class="bone ui-skeleton bs-chip"></span>
      </div>
      <div class="bs-row">
        <span class="bs-lines"
          ><span class="bone ui-skeleton bs-line bs-w80"></span
          ><span class="bone ui-skeleton bs-line bs-w40"></span></span
        ><span class="bone ui-skeleton bs-chip"></span>
      </div>
      <div class="bs-row">
        <span class="bs-lines"
          ><span class="bone ui-skeleton bs-line bs-w80"></span
          ><span class="bone ui-skeleton bs-line bs-w40"></span></span
        ><span class="bone ui-skeleton bs-chip"></span>
      </div>
      <span class="bone ui-skeleton bs-cta"></span>
    </div>
    <div class="bs-route-assess">
      <span class="bs-assess-head"
        ><span class="bone ui-skeleton bs-line bs-w30"></span
        ><span class="bone ui-skeleton bs-line bs-big bs-w60"></span
      ></span>
      <div class="bs-pane">
        <span class="bone ui-skeleton bs-line bs-w40"></span>
        <span class="bone ui-skeleton bs-line bs-w80"></span>
        <span class="bone ui-skeleton bs-line bs-w60"></span>
      </div>
      <div class="bs-pane-actions">
        <span class="bone ui-skeleton bs-cta"></span><span class="bone ui-skeleton bs-cta"></span>
      </div>
      <div class="bs-pane bs-pane-history">
        <span class="bone ui-skeleton bs-line bs-big bs-w60"></span>
        <span class="bone ui-skeleton bs-line bs-w80"></span>
        <span class="bone ui-skeleton bs-line bs-w40"></span>
      </div>
    </div>
    <div class="bs-route-routines">
      <div class="bs-segments bs-exercises-switch">
        <span class="bone ui-skeleton bs-segment"></span
        ><span class="bone ui-skeleton bs-segment"></span>
      </div>
      <div class="bs-pane">
        <span class="bone ui-skeleton bs-line bs-w20"></span>
        <div class="bs-pane-row">
          <span class="bone ui-skeleton bs-icon"></span
          ><span class="bs-lines"
            ><span class="bone ui-skeleton bs-line bs-w60"></span
            ><span class="bone ui-skeleton bs-line bs-w80"></span
          ></span>
        </div>
        <span class="bone ui-skeleton bs-input"></span>
      </div>
      <div class="bs-routines-more">
        <span class="bone ui-skeleton bs-line bs-w40"></span>
      </div>
      <div class="bs-pane-actions">
        <span class="bone ui-skeleton bs-cta"></span><span class="bone ui-skeleton bs-cta"></span>
      </div>
      <span class="bs-route-link"><span class="bone ui-skeleton bs-line bs-w30"></span></span>
    </div>
  `,
})
export class TrainingRouteSkeleton {}
