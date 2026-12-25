import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { PeopleApi } from './people-api';
import { PeoplePage } from './people.page';

describe('PeoplePage', () => {
  const api = { refresh: vi.fn(), me: vi.fn(), guestInvites: vi.fn(), guests: vi.fn() };
  const people = { usage: vi.fn(), tvs: vi.fn() };

  beforeEach(() => {
    localStorage.clear();
    for (const fn of [...Object.values(api), ...Object.values(people)]) fn.mockReset();
    api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    api.guestInvites.mockResolvedValue([]);
    api.guests.mockResolvedValue([]);
    people.usage.mockResolvedValue([]);
    people.tvs.mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthApi, useValue: api },
        { provide: PeopleApi, useValue: people },
      ],
    });
  });

  afterEach(() => localStorage.clear());

  async function render(role: 'owner' | 'guest') {
    api.me.mockResolvedValue({ id: '1', email: 'a@b.c', displayName: 'A', role });
    await TestBed.inject(AuthService).init();
    const fixture = TestBed.createComponent(PeoplePage);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('shows the guests section and marks the screen as ready for its data', async () => {
    const { el } = await render('owner');
    expect(el.getAttribute('data-screen-ready')).toBe('settings-data');
    expect(el.querySelector('app-guests-section')).not.toBeNull();
    await vi.waitFor(() => expect(api.guests).toHaveBeenCalled());
  });

  it('does not ask for the guest lists for a guest account', async () => {
    await render('guest');
    expect(api.guestInvites).not.toHaveBeenCalled();
    expect(api.guests).not.toHaveBeenCalled();
  });

  it('stays on screen and says so when the lists fail to load', async () => {
    api.guestInvites.mockRejectedValue(new Error('offline'));
    api.guests.mockRejectedValue(new Error('offline'));
    const { fixture, el } = await render('owner');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.failed [role="alert"]')).not.toBeNull();
    });
    expect(el.querySelector('app-guests-section')).not.toBeNull();
    expect(el.getAttribute('data-screen-ready')).toBe('settings-data');
  });
});
