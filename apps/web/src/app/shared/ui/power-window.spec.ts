import { Component, input, output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { PowerFold, PowerRow, PowerWindow } from './power-window';
import type { PressFxKind } from './press-fx';

@Component({
  standalone: true,
  imports: [PowerWindow, PowerRow, PowerFold],
  template: `<!-- eslint-disable @angular-eslint/template/i18n -->
    <app-power-window
      [label]="label()"
      [error]="error()"
      [busy]="busy()"
      (closed)="closed.emit()"
    >
      <app-power-row
        [heading]="rowHeading()"
        [name]="rowName()"
        [hint]="rowHint()"
        [danger]="rowDanger()"
        [disabled]="rowDisabled()"
        [working]="rowWorking()"
        [fx]="rowFx()"
        (chosen)="chosen.emit()"
      >
        <span class="opt-icon" aria-hidden="true">í</span>
      </app-power-row>
      <app-power-fold [heading]="foldHeading()" [name]="foldName()">
        <span body>corpo da opção</span>
      </app-power-fold>
    </app-power-window>
  `,
})
class Host {
  readonly label = input.required<string>();
  readonly error = input<string | null>(null);
  readonly busy = input(false);
  readonly closed = output<void>();
  readonly chosen = output<void>();
  readonly rowHeading = input('');
  readonly rowName = input('');
  readonly rowHint = input<string | null>(null);
  readonly rowDanger = input(false);
  readonly rowDisabled = input(false);
  readonly rowWorking = input(false);
  readonly rowFx = input<PressFxKind>('pop');
  readonly foldHeading = input.required<string>();
  readonly foldName = input.required<string>();
}

describe('PowerWindow', () => {
  let host: Host;
  let pw: PowerWindow;
  let fixture: ReturnType<typeof TestBed.createComponent<Host>>;
  let root: HTMLElement;
  let dialog: HTMLDialogElement;
  let closed: ReturnType<typeof vi.fn<() => void>>;

  const settle = async () => {
    await fixture.whenStable();
    await fixture.whenRenderingDone();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    closed = vi.fn<() => void>();
    TestBed.configureTestingModule({ imports: [Host] });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    pw = fixture.debugElement.query(By.directive(PowerWindow))!.componentInstance;
    fixture.componentRef.setInput('label', 'Desligar o PC?');
    fixture.componentRef.setInput('foldHeading', 'Mais opções');
    fixture.componentRef.setInput('foldName', 'mais-opcoes');
    host.closed.subscribe(closed);
    fixture.detectChanges();
    await settle();
    root = fixture.nativeElement;
    dialog = root.querySelector('dialog')!;
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('dialog[open]').forEach((d) => d.remove());
  });

  it('abre em modo modal, com o rótulo do leitor de tela e o foco na própria janela', () => {
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.getAttribute('aria-label')).toBe('Desligar o PC?');
    expect(document.activeElement).toBe(dialog);
  });

  it('mostra a falha no alto da janela, com a janela aberta', () => {
    fixture.componentRef.setInput('error', 'O PC está desconectado.');
    fixture.detectChanges();
    const alert = dialog.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain('O PC está desconectado.');
    expect(dialog.hasAttribute('open')).toBe(true);
  });

  it('some a falha quando o erro some', () => {
    fixture.componentRef.setInput('error', 'O PC está desconectado.');
    fixture.componentRef.setInput('error', null);
    fixture.detectChanges();
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
  });

  it('atualiza o rótulo do leitor de tela quando o label muda', () => {
    fixture.componentRef.setInput('label', 'Reiniciar o PC?');
    fixture.detectChanges();
    expect(dialog.getAttribute('aria-label')).toBe('Reiniciar o PC?');
  });

  it('emite closed apenas uma vez ao sair, e fecha a janela', () => {
    pw.leave();
    fixture.detectChanges();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(dialog.hasAttribute('open')).toBe(false);

    pw.leave();
    fixture.detectChanges();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('a saída por fora da janela (botão cancelar) emite closed e previne o fechamento duplo', () => {
    const ev = new Event('cancel', { cancelable: true });
    const preventDefault = vi.spyOn(ev, 'preventDefault');
    dialog.dispatchEvent(ev);
    fixture.detectChanges();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(dialog.hasAttribute('open')).toBe(false);
  });

  it('não sai enquanto há um pedido a caminho (busy)', () => {
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    fixture.detectChanges();
    expect(closed).not.toHaveBeenCalled();
    expect(dialog.hasAttribute('open')).toBe(true);
  });

  it('recusa o cancelar nativo enquanto busy e sai uma vez só quando o busy acaba', () => {
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    const refused = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(refused);
    fixture.detectChanges();
    expect(refused.defaultPrevented).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    expect(dialog.hasAttribute('open')).toBe(true);

    fixture.componentRef.setInput('busy', false);
    fixture.detectChanges();
    const accepted = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(accepted);
    fixture.detectChanges();
    expect(accepted.defaultPrevented).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(dialog.hasAttribute('open')).toBe(false);
  });
});

describe('PowerRow', () => {
  let host: Host;
  let fixture: ReturnType<typeof TestBed.createComponent<Host>>;
  let row: HTMLElement;
  let button: HTMLButtonElement;

  const settle = async () => {
    await fixture.whenStable();
    await fixture.whenRenderingDone();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({ imports: [Host] });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.componentRef.setInput('label', 'Desligar o PC?');
    fixture.componentRef.setInput('foldHeading', 'Mais opções');
    fixture.componentRef.setInput('foldName', 'mais-opcoes');
    fixture.componentRef.setInput('rowHeading', 'Desligar');
    fixture.componentRef.setInput('rowName', 'desligar');
    fixture.componentRef.setInput('rowHint', 'Desliga o Windows agora.');
    fixture.componentRef.setInput('rowDanger', true);
    fixture.componentRef.setInput('rowFx', 'power');
    fixture.detectChanges();
    await settle();
    row = fixture.nativeElement.querySelector('app-power-row')!;
    button = row.querySelector('.opt-head')!;
  });

  afterEach(() => fixture.destroy());

  it('renderiza o título, a dica e o ícone projetado', () => {
    expect(row.querySelector('.opt-title')?.textContent?.trim()).toBe('Desligar');
    expect(row.querySelector('.opt-hint')?.textContent?.trim()).toBe(
      'Desliga o Windows agora.',
    );
    expect(row.querySelector('.opt-icon')?.textContent?.trim()).toBe('í');
  });

  it('sem dica não renderiza o opt-hint', () => {
    fixture.componentRef.setInput('rowHint', null);
    fixture.detectChanges();
    expect(row.querySelector('.opt-hint')).toBeNull();
  });

  it('o nome vira a classe do botão', () => {
    expect(button.classList.contains('desligar')).toBe(true);
  });

  it('a linha em destaque ganha a classe danger', () => {
    expect(row.classList.contains('danger')).toBe(true);
  });

  it('desabilitada, o botão fica desabilitado', () => {
    fixture.componentRef.setInput('rowDisabled', true);
    fixture.detectChanges();
    expect(button.disabled).toBe(true);
  });

  it('ocupado anuncia aria-busy no botão', () => {
    expect(button.getAttribute('aria-busy')).toBeNull();
    fixture.componentRef.setInput('rowWorking', true);
    fixture.detectChanges();
    expect(button.getAttribute('aria-busy')).toBe('true');
  });

  it.each([['pop'], ['power'], ['back']] as const)(
    'marca o tipo de animação com data-fx "%s"',
    (fx) => {
      fixture.componentRef.setInput('rowFx', fx);
      fixture.detectChanges();
      expect(button.getAttribute('data-fx')).toBe(fx);
    },
  );

  it('ao tocar emite chosen apenas', () => {
    const chosen = vi.fn<() => void>();
    host.chosen.subscribe(chosen);
    button.click();
    fixture.detectChanges();
    expect(chosen).toHaveBeenCalledTimes(1);
  });
});

describe('PowerFold', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<Host>>;
  let fold: HTMLElement;
  let toggle: HTMLButtonElement;
  let body: HTMLElement;

  const settle = async () => {
    await fixture.whenStable();
    await fixture.whenRenderingDone();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({ imports: [Host] });
    fixture = TestBed.createComponent(Host);
    fixture.componentRef.setInput('label', 'Desligar o PC?');
    fixture.componentRef.setInput('foldHeading', 'Mais opções');
    fixture.componentRef.setInput('foldName', 'mais-opcoes');
    fixture.detectChanges();
    await settle();
    fold = fixture.nativeElement.querySelector('app-power-fold')!;
    toggle = fold.querySelector('.opt-head')!;
    body = fold.querySelector('.opt-body')!;
  });

  afterEach(() => fixture.destroy());

  it('começa fechada, com o corpo inerte e sem expansão', () => {
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe('power-mais-opcoes-body');
    expect(body.hasAttribute('inert')).toBe(true);
    // O conteúdo é projetado, mas a linha colapsa a altura do corpo (0fr) e fica inerte.
    expect(body.querySelector('.opt-inner')?.textContent?.trim()).toBe('corpo da opção');
  });

  it('ao tocar abre no lugar, mostrando o corpo projetado', () => {
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(body.hasAttribute('inert')).toBe(false);
    expect(body.querySelector('.opt-inner')?.textContent?.trim()).toBe('corpo da opção');

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(body.hasAttribute('inert')).toBe(true);
  });
});
