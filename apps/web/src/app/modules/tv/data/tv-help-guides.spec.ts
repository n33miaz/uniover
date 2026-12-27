import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { TV_TOUR } from '../tour/tv-tour';
import { TvAccess } from './tv-access';
import { TV_OFFLINE_GUIDE_ROUTE, TV_SETUP_ROUTE, TvHelpGuides } from './tv-help-guides';
import { TvStore, type TvStatus } from './tv-store';

describe('TvHelpGuides', () => {
  const offline = { route: '/tv/internet', label: 'Se a Internet Cair' };
  const setUp = { route: '/tv/configurar', label: 'Ajuda para Configurar', admin: true };

  function create({ guest = false, control = true, status = 'hot' as TvStatus } = {}) {
    const state = {
      isGuest: signal(guest),
      control: signal(control),
      status: signal<TvStatus>(status),
    };
    const available = vi.fn().mockReturnValue(false);
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionState, useValue: { isGuest: state.isGuest } },
        { provide: TvAccess, useValue: { control: state.control } },
        { provide: TvStore, useValue: { status: state.status } },
        { provide: TourService, useValue: { available } },
      ],
    });
    return { guides: TestBed.inject(TvHelpGuides), available, ...state };
  }

  it('publishes the routes of both guides', () => {
    expect(TV_OFFLINE_GUIDE_ROUTE).toBe(offline.route);
    expect(TV_SETUP_ROUTE).toBe(setUp.route);
  });

  it.each([
    ['the owner with control', false, true, [offline, setUp]],
    ['the owner without control', false, false, [offline, setUp]],
    ['a guest with control', true, true, [offline]],
    ['a guest without control', true, false, []],
  ])('lists the guides of %s', (_name, guest, control, expected) => {
    const { guides } = create({ guest, control });

    expect(guides.list()).toEqual(expected);
  });

  it('leaves the setup guide out only while the TV is not configured', () => {
    const { guides, status } = create({ status: 'unconfigured' });

    expect(guides.list()).toEqual([offline]);

    status.set('loading');
    expect(guides.list()).toEqual([offline, setUp]);
  });

  it('follows changes of the account and of its permissions', () => {
    const { guides, isGuest, control } = create();

    isGuest.set(true);
    expect(guides.list()).toEqual([offline]);

    control.set(false);
    expect(guides.list()).toEqual([]);

    isGuest.set(false);
    expect(guides.list()).toEqual([offline, setUp]);
  });

  it('asks the tour service about the TV tour on every call', () => {
    const { guides, available } = create();

    expect(guides.hasTour()).toBe(false);

    available.mockReturnValue(true);
    expect(guides.hasTour()).toBe(true);
    expect(available).toHaveBeenLastCalledWith(TV_TOUR);
  });
});
