import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { DeviceData } from '../../core/session/device-data';
import { PeopleApi } from './people-api';
import { ProfilePage } from './profile.page';

const OWNER = {
  id: '1',
  email: 'dono@exemplo.com',
  displayName: 'Dono da Casa',
  role: 'owner',
  displayNameConfirmed: true,
  permissions: [
    'module:tv',
    'tv:control',
    'tv:power',
    'tv:launch',
    'tv:edit-shortcuts',
    'tv:history',
    'module:training',
  ],
};
const GUEST = {
  id: '2',
  email: 'alice@exemplo.com',
  displayName: 'Alice',
  role: 'guest',
  displayNameConfirmed: true,
  permissions: ['module:tv', 'tv:control', 'tv:power', 'tv:launch', 'tv:history'],
};

describe('ProfilePage', () => {
  const api = {
    refresh: vi.fn(),
    me: vi.fn(),
    logout: vi.fn(),
    sessions: vi.fn(),
  };

  beforeEach(() => {
    localStorage.clear();
    for (const fn of Object.values(api)) fn.mockReset();
    api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    api.sessions.mockResolvedValue([]);
    api.me.mockResolvedValue(OWNER);
    api.logout.mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'entrar', children: [] }]),
        { provide: AuthApi, useValue: api },
        { provide: PeopleApi, useValue: { myUsage: () => new Promise(() => undefined) } },
      ],
    });
  });

  afterEach(() => localStorage.clear());

  async function render() {
    await TestBed.inject(AuthService).init();
    const fixture = TestBed.createComponent(ProfilePage);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el };
  }

  describe('erasing the data of this device on sign-out', () => {
    const choice = (el: HTMLElement) => el.querySelector<HTMLInputElement>('#erase-device-data')!;
    const leave = (el: HTMLElement) =>
      el.querySelector<HTMLButtonElement>('.session-card button.secondary')!;
    const sheet = (el: HTMLElement) => el.querySelector<HTMLDialogElement>('dialog');
    const press = (el: HTMLElement, label: string) =>
      Array.from(sheet(el)!.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === label)!
        .click();

    const NOTHING = { photos: 0, assessments: 0, videos: 0, unsent: 0 };

    async function open(me: typeof OWNER, losses: Partial<typeof NOTHING> | null = {}) {
      api.me.mockResolvedValue(me);
      const count = vi
        .spyOn(TestBed.inject(DeviceData), 'lossCounts')
        .mockResolvedValue(losses && { ...NOTHING, ...losses });
      const logout = vi.spyOn(TestBed.inject(AuthService), 'logout').mockResolvedValue(true);
      const page = await render();
      const settle = async () => {
        await page.fixture.whenStable();
        page.fixture.detectChanges();
      };
      return { ...page, count, logout, settle };
    }

    it.each([
      ['on for a guest', GUEST, true],
      ['off for the owner', OWNER, false],
    ])('starts %s, and the sign-out follows it', async (_label, me, on) => {
      const { el, logout, settle } = await open(me);
      expect(choice(el).checked).toBe(on);
      expect(choice(el).labels?.[0].textContent).toContain(
        'Apagar também os dados guardados neste aparelho',
      );
      leave(el).click();
      await settle();
      expect(sheet(el)).toBeNull();
      expect(logout).toHaveBeenCalledExactlyOnceWith({ eraseDeviceData: on });
    });

    it('does not count or ask when nothing will be erased', async () => {
      const { el, logout, count, settle } = await open(OWNER, { photos: 3 });
      leave(el).click();
      await settle();
      expect(count).not.toHaveBeenCalled();
      expect(logout).toHaveBeenCalledExactlyOnceWith({ eraseDeviceData: false });
    });

    it.each([
      [
        { photos: 3, assessments: 1, unsent: 2 },
        'Só neste aparelho: 3 fotos, 1 avaliação e 2 alterações não enviadas. Se você apagar, não dá para recuperar.',
      ],
      [{ photos: 1 }, 'Só neste aparelho: 1 foto. Se'],
      [{ assessments: 2, videos: 1 }, 'Só neste aparelho: 2 avaliações e 1 vídeo salvo. Se'],
      [{ videos: 4, unsent: 1 }, '4 vídeos salvos e 1 alteração não enviada. Se'],
      [
        null,
        'Não deu para conferir o que existe só neste aparelho. Pode haver fotos, avaliações, vídeos salvos ou alterações não enviadas. Se você apagar, não dá para recuperar.',
      ],
    ])('says what would be lost before erasing (%o)', async (losses, text) => {
      const { el, logout, settle } = await open(GUEST, losses);
      leave(el).click();
      await settle();
      expect(sheet(el)?.open).toBe(true);
      expect(sheet(el)?.textContent).toContain(text);
      expect(logout).not.toHaveBeenCalled();
    });

    it('gives the emphasis and the first focus to leaving without erasing', async () => {
      const { el, settle } = await open(GUEST, { photos: 1 });
      leave(el).click();
      await settle();
      const primary = sheet(el)!.querySelectorAll('button.primary, button.danger');
      expect(Array.from(primary, (button) => button.textContent?.trim())).toEqual([
        'Sair sem Apagar',
      ]);
      expect(sheet(el)!.querySelectorAll('[autofocus]')).toHaveLength(1);
      expect(primary[0].hasAttribute('autofocus')).toBe(true);
    });

    it.each([
      ['Apagar e Sair', true],
      ['Sair sem Apagar', false],
    ])('"%s" leaves with that choice', async (label, erase) => {
      const { el, logout, settle } = await open(GUEST, { unsent: 2 });
      leave(el).click();
      await settle();
      press(el, label);
      await settle();
      expect(logout).toHaveBeenCalledExactlyOnceWith({ eraseDeviceData: erase });
    });

    it('"Cancelar" and Esc stay on the page and give the focus back', async () => {
      const { el, logout, settle } = await open(GUEST, { unsent: 2 });
      document.body.append(el);
      const dismissals = [
        () => press(el, 'Cancelar'),
        () => sheet(el)!.dispatchEvent(new Event('cancel', { cancelable: true })),
      ];
      for (const dismiss of dismissals) {
        leave(el).focus();
        leave(el).click();
        await settle();
        dismiss();
        await settle();
        expect(sheet(el)).toBeNull();
        expect(logout).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(leave(el));
      }
    });
  });
});
