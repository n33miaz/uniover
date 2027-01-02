import { TestBed } from '@angular/core/testing';
import { PcPrefs } from '../data/pc-prefs';
import { MousePage } from './mouse.page';
import { useMousePage } from './mouse.page-test-kit';

describe('MousePage', () => {
  let prefs: PcPrefs;
  let fixture: ReturnType<typeof TestBed.createComponent<MousePage>>;
  let root: HTMLElement;
  const page = useMousePage();
  const { tapKeyboard, barKey } = page;

  beforeEach(() => {
    ({ prefs, fixture, root } = page);
  });

  describe('the echo of what is typed', () => {
    const bar = barKey;
    const field = () => root.querySelector<HTMLTextAreaElement>('app-pc-live-keyboard textarea')!;
    const echo = () => root.querySelector<HTMLElement>('.echo');
    const line = () => root.querySelector<HTMLElement>('.echo-line');
    const toggle = () => root.querySelector<HTMLButtonElement>('.echo-toggle')!;
    const flush = async () => {
      for (let round = 0; round < 8; round++) await Promise.resolve();
    };
    const type = (text: string) => {
      field().value = field().value + text;
      field().dispatchEvent(new Event('input', { bubbles: true }));
    };

    it('appears above the bar only while typing, and shows the text and the keys', async () => {
      expect(echo()).toBeNull();
      tapKeyboard();
      fixture.detectChanges();
      // Nada digitado ainda: a faixa já está à vista e diz onde as letras vão aparecer.
      expect(echo()?.textContent).toContain('O que você digitar aparece aqui');
      expect(line()).toBeNull();
      type('oi');
      await flush();
      bar('Enter').click();
      fixture.detectChanges();
      expect(line()?.querySelector('.echo-text')?.textContent).toBe('oi');
      expect(line()?.querySelector('.echo-key')?.textContent).toBe('⏎');
      // Não é região viva: o leitor de tela não lê cada letra (pode ser uma senha).
      expect(echo()?.closest('[aria-live], [role="status"], [role="log"]')).toBeNull();
      expect(line()?.hasAttribute('aria-live')).toBe(false);
    });

    it('goes away and is emptied when the keyboard closes', async () => {
      tapKeyboard();
      type('abc');
      await flush();
      fixture.detectChanges();
      expect(line()?.textContent).toContain('abc');
      tapKeyboard();
      fixture.detectChanges();
      expect(echo()).toBeNull();
      tapKeyboard();
      fixture.detectChanges();
      expect(line()).toBeNull();
      expect(echo()?.textContent).not.toContain('abc');
    });

    it('one touch hides it without closing the phone keyboard, and the choice is kept', async () => {
      tapKeyboard();
      type('abc');
      await flush();
      fixture.detectChanges();
      expect(toggle().getAttribute('aria-label')).toBe('Esconder o que digito');
      toggle().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      field().blur();
      toggle().click();
      fixture.detectChanges();
      expect(document.activeElement).toBe(field());
      expect(line()).toBeNull();
      expect(prefs.showTyped()).toBe(false);
      // Escondido, a faixa diz que está escondido (não some sem a pessoa perceber), e o texto não aparece em lugar nenhum.
      expect(echo()?.textContent).toContain('Texto escondido');
      expect(toggle().getAttribute('aria-label')).toBe('Mostrar o que digito');
      expect(root.textContent).not.toContain('abc');
      toggle().click();
      fixture.detectChanges();
      expect(line()?.textContent).toContain('abc');
    });

    it('keeps the end of a long text in the line, where the last letter typed is', async () => {
      tapKeyboard();
      type('a'.repeat(30) + 'fim');
      await flush();
      fixture.detectChanges();
      // A trilha encostada à direita (o que não cabe sai pela esquerda): a última letra nunca fica cortada.
      const track = line()?.querySelector('.echo-track');
      expect(track?.textContent?.endsWith('fim')).toBe(true);
      const style = getComputedStyle(line()!);
      expect(style.flexDirection).toBe('row-reverse');
      expect(style.overflow).toBe('hidden');
      expect(getComputedStyle(track!).flexShrink).toBe('0');
    });
  });
});
