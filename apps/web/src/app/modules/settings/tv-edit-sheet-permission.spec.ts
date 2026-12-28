import { TvItem } from './system-api';
import { DEFAULT_TV, FREE, OWN, TV, setupTvEditSheet } from './tv-edit-sheet-test-kit';

describe('TvEditSheet', () => {
  const { permission, render } = setupTvEditSheet();

  describe('permissão da TV', () => {
    const NEEDED: TvItem = { ...TV, permissionNeeded: true };

    it('is offered on a Samsung TV and says when the TV asked again', async () => {
      const { el } = await render(NEEDED, [OWN]);
      expect(el.textContent).toContain('Permissão da TV');
      expect(el.textContent).toContain('A TV pediu a permissão do UniOver de novo.');
    });

    it('is not offered on an Android TV', async () => {
      const { el } = await render(DEFAULT_TV, []);
      expect(el.textContent).not.toContain('Permissão da TV');
    });

    it('is not offered when creating', async () => {
      const { el } = await render(null, [FREE]);
      expect(el.textContent).not.toContain('Permissão da TV');
    });

    it('asking again opens the short sheet and, once granted, the list is read again', async () => {
      const { el, button, settle, closed, fixture } = await render(NEEDED, [OWN]);
      button('Pedir Agora').click();
      await settle();
      const sheet = el.querySelector('app-tv-permission-sheet')!;
      expect(sheet).not.toBeNull();
      expect(sheet.textContent).toContain('A TV vai mostrar um pedido do UniOver');
      sheet.querySelectorAll<HTMLButtonElement>('button')[1].click();
      await settle();
      expect(permission.ask).toHaveBeenCalledWith('tv-2');
      await settle();
      expect(sheet.textContent).toContain('A TV já reconhece o UniOver.');
      sheet.querySelectorAll<HTMLButtonElement>('button')[0].click();
      await settle();
      expect(el.querySelector('app-tv-permission-sheet')).toBeNull();
      expect(el.textContent).toContain('A TV reconhece o UniOver.');
      // Algo mudou no servidor: ao sair, a página relê a lista.
      el.querySelector<HTMLButtonElement>('button')?.focus();
      fixture.componentInstance['cancel']();
      await settle();
      expect(closed).toEqual([true]);
    });
  });
});
