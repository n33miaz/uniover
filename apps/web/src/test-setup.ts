// Habilita $localize nos testes (no build isso vem de polyfills).
import '@angular/localize/init';

// O jsdom não implementa o <dialog> modal; este substituto só alterna o atributo `open`.
if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
}

// O jsdom 31 passou a trazer `matchMedia` (sempre sem correspondência). As telas tratam a falta dele como "sem o que
// animar"; manter a falta preserva esse caminho. Os testes que precisam de movimento ou de tema definem o seu.
if (typeof window !== 'undefined' && 'matchMedia' in window) {
  Reflect.deleteProperty(window, 'matchMedia');
}
