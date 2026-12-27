import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ShoppingActions, type BoughtAgain } from './shopping-actions';
import { ShoppingBuyAgain } from './shopping-buy-again';

describe('ShoppingBuyAgain', () => {
  let fixture: ComponentFixture<ShoppingBuyAgain>;
  let el: HTMLElement;
  const buyAgain = vi.fn<() => Promise<BoughtAgain>>();
  const undoBuyAgain = vi.fn<(added: readonly string[]) => Promise<void>>();

  beforeEach(async () => {
    buyAgain.mockReset();
    undoBuyAgain.mockReset().mockResolvedValue();
    TestBed.configureTestingModule({
      providers: [{ provide: ShoppingActions, useValue: { buyAgain, undoBuyAgain } }],
    });
    fixture = TestBed.createComponent(ShoppingBuyAgain);
    fixture.componentRef.setInput('rows', []);
    el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
  });

  const button = (name: string) =>
    Array.from(el.querySelectorAll('button')).find((found) => found.textContent?.trim() === name);
  const status = () => el.querySelector('[role="status"]')?.textContent?.trim();

  async function put(result: BoughtAgain): Promise<void> {
    buyAgain.mockResolvedValueOnce(result);
    button('Pôr na Lista')!.click();
    await fixture.whenStable();
  }

  it.each<[string[], number, string]>([
    [['a'], 0, '1 entrou'],
    [['a', 'b'], 1, '2 entraram · 1 já estava'],
    [[], 3, '3 já estavam'],
  ])('says how many entered and how many were there: %j, %i', async (added, already, text) => {
    expect(status()).toBe('');

    await put({ added, already });

    expect(status()).toBe(text);
    expect(button('Desfazer') !== undefined).toBe(added.length > 0);
  });

  it('runs once for a double tap, and stays blocked while the result is shown', async () => {
    let finish!: (result: BoughtAgain) => void;
    buyAgain.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const put = button('Pôr na Lista')!;

    put.click();
    put.click();
    await fixture.whenStable();
    expect(put.disabled).toBe(true);
    finish({ added: ['a'], already: 0 });
    await vi.waitFor(() => expect(button('Desfazer')).toBeDefined());
    put.click();

    expect(buyAgain).toHaveBeenCalledTimes(1);
  });

  it('undoes once what entered and offers the purchase again', async () => {
    await put({ added: ['a', 'b'], already: 1 });
    const undo = button('Desfazer')!;

    undo.click();
    undo.click();
    await fixture.whenStable();

    expect(undoBuyAgain.mock.calls).toEqual([[['a', 'b']]]);
    expect(status()).toBe('');
    expect(button('Desfazer')).toBeUndefined();
    expect(button('Pôr na Lista')!.disabled).toBe(false);
  });
});
