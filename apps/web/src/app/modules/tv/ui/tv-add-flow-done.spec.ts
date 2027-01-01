import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { makeTv } from '../tv-test-kit';
import {
  CONFIRM,
  prefs,
  share,
  store,
  root,
  finished,
  settle,
  text,
  button,
  title,
  resetTvAddFlow,
  mount,
  toAccept,
} from './tv-add-flow-test-kit';

describe('TvAddFlow', () => {
  beforeEach(resetTvAddFlow);

  /** A releitura da lista traz a TV nova. */
  const listNewTv = () =>
    store.refreshTvs.mockImplementation(async () => {
      store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('nova')]);
    });

  const toDone = async () => {
    await toAccept();
    button(CONFIRM)?.click();
    await settle();
  };

  it('switches the remote to the new TV and keeps the nickname on finish', async () => {
    await mount();
    listNewTv();
    await toDone();
    const nick = root.querySelector<HTMLInputElement>('#tv-add-nick')!;
    expect(nick.maxLength).toBe(20);
    nick.value = ' Sala ';
    nick.dispatchEvent(new Event('input'));
    button('Abrir o controle')?.click();
    await settle();
    expect(store.refreshTvs).toHaveBeenCalled();
    expect(store.selectTv).toHaveBeenCalledWith('nova');
    expect(prefs.set).toHaveBeenCalledWith({ name: 'Sala' });
    expect(finished).toBe(1);
  });

  it('keeps the brand name when no nickname is typed', async () => {
    await mount();
    listNewTv();
    await toDone();
    button('Abrir o controle')?.click();
    await settle();
    expect(prefs.set).not.toHaveBeenCalled();
    expect(finished).toBe(1);
  });

  it('fills the name with a suggestion', async () => {
    await mount();
    listNewTv();
    await toDone();
    button('Quarto')?.click();
    await settle();
    expect(root.querySelector<HTMLInputElement>('#tv-add-nick')!.value).toBe('Quarto');
    button('Abrir o controle')?.click();
    await settle();
    expect(prefs.set).toHaveBeenCalledWith({ name: 'Quarto' });
  });

  it('finishes once for a double tap on "Abrir o controle"', async () => {
    await mount();
    let release!: () => void;
    store.refreshTvs.mockReturnValue(new Promise<void>((done) => (release = done)));
    await toDone();
    button('Abrir o controle')?.click();
    button('Abrir o controle')?.click();
    release();
    await settle();
    expect(store.refreshTvs).toHaveBeenCalledTimes(1);
    expect(finished).toBe(1);
  });

  it('still closes when the list cannot be read on finish', async () => {
    await mount();
    store.refreshTvs.mockRejectedValue(new Error('offline'));
    await toDone();
    button('Abrir o controle')?.click();
    await settle();
    expect(finished).toBe(1);
  });

  describe('when the typed nickname cannot be saved', () => {
    const NOT_SAVED = 'Não deu para salvar o nome agora. Tente de novo.';
    const nick = () => root.querySelector<HTMLInputElement>('#tv-add-nick')!;
    const type = (value: string) => {
      nick().value = value;
      nick().dispatchEvent(new Event('input'));
    };

    it('keeps the typed nickname and says so when the new TV is not in the list', async () => {
      await mount();
      await toDone();
      type('Quarto');
      button('Abrir o controle')?.click();
      await settle();
      expect(finished).toBe(0);
      expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toBe(NOT_SAVED);
      expect(nick().value).toBe('Quarto');
      expect(prefs.set).not.toHaveBeenCalled();

      listNewTv();
      expect(button('Abrir o controle')?.disabled).toBe(false);
      button('Abrir o controle')?.click();
      await settle();
      expect(prefs.set).toHaveBeenCalledWith({ name: 'Quarto' });
      expect(finished).toBe(1);
      expect(text()).not.toContain(NOT_SAVED);
    });

    it('keeps the step open when the list read fails, and closes once the nickname is erased', async () => {
      await mount();
      store.refreshTvs.mockRejectedValue(new Error('offline'));
      await toDone();
      type('Quarto');
      button('Abrir o controle')?.click();
      await settle();
      expect(finished).toBe(0);
      expect(text()).toContain(NOT_SAVED);

      type('');
      button('Abrir o controle')?.click();
      await settle();
      expect(prefs.set).not.toHaveBeenCalled();
      expect(finished).toBe(1);
    });
  });

  it('does not finish again when "Abrir o controle" is tapped while the panel leaves', async () => {
    await mount();
    listNewTv();
    await toDone();
    button('Abrir o controle')?.click();
    await settle();
    expect(finished).toBe(1);
    expect(button('Abrir o controle')?.disabled).toBe(true);
    button('Abrir o controle')?.click();
    await settle();
    expect(store.refreshTvs).toHaveBeenCalledTimes(1);
    expect(store.selectTv).toHaveBeenCalledTimes(1);
    expect(finished).toBe(1);
  });

  describe('who else uses the new TV', () => {
    const asAccount = (role: 'owner' | 'guest') =>
      TestBed.inject(SessionState).setUser({
        id: 'me',
        email: 'me@example.com',
        displayName: 'Alice',
        role,
        permissions: ['module:tv', 'tv:control'],
      });
    const toPeople = async (role: 'owner' | 'guest' = 'owner') => {
      store.refreshTvs.mockImplementation(async () => {
        store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('nova', { isOwner: true })]);
      });
      await mount();
      asAccount(role);
      await toDone();
      button('Abrir o controle')!.click();
      await settle();
    };

    afterEach(() => localStorage.clear());

    it('asks as the last step, with the TV already in use, and one touch skips it', async () => {
      share.hasPeople.mockResolvedValue(true);
      await toPeople();
      expect(title()).toBe('Quem Mais Usa Esta TV?');
      expect(store.selectTv).toHaveBeenCalledWith('nova');
      expect(share.people).toHaveBeenCalledWith('nova');
      expect(finished).toBe(0);

      button('Agora Não')!.click();
      await settle();
      expect(finished).toBe(1);
      expect(share.changeMembers).not.toHaveBeenCalled();
    });

    it('opens the control once the people are saved', async () => {
      share.hasPeople.mockResolvedValue(true);
      await toPeople();
      await settle();
      root.querySelector<HTMLInputElement>('app-tv-people-list [role="switch"]')!.click();
      await settle();
      button('Salvar')!.click();
      await settle();
      expect(share.changeMembers).toHaveBeenCalledExactlyOnceWith('nova', new Map([['b', true]]));
      expect(finished).toBe(1);
    });

    it.each([
      ['nobody else has an account', () => share.hasPeople.mockResolvedValue(false)],
      [
        'the answer has not come',
        () => share.hasPeople.mockReturnValue(new Promise(() => undefined)),
      ],
      ['the reading failed', () => share.hasPeople.mockRejectedValue(new Error('x'))],
    ])('goes straight to the control when %s', async (_, prepare) => {
      prepare();
      await toPeople();
      expect(finished).toBe(1);
      expect(share.people).not.toHaveBeenCalled();
    });

    it('never asks about another TV when the new one did not come in the list', async () => {
      share.hasPeople.mockResolvedValue(true);
      store.tvs.set([makeTv('casa', { isDefault: true, isOwner: true })]);
      await mount();
      asAccount('owner');
      await toDone();
      store.refreshTvs.mockRejectedValue(new Error('x'));
      button('Abrir o controle')!.click();
      await settle();
      expect(share.people).not.toHaveBeenCalled();
      expect(finished).toBe(1);
    });

    it('never asks who is not the administrator', async () => {
      share.hasPeople.mockResolvedValue(true);
      await toPeople('guest');
      expect(share.hasPeople).not.toHaveBeenCalled();
      expect(finished).toBe(1);
    });
  });
});
