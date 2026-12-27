import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { ConnectLink } from './connect-link';
import { ConnectVisit } from './connect-visit';
import { ConnectHandOver } from './connect.page.hand-over';

const STATE = 's'.repeat(32);
const PROGRAM = { port: 47831, state: STATE };

describe('ConnectHandOver', () => {
  const link = { handOver: vi.fn() };
  const visit = { installing: vi.fn() };
  const router = { navigate: vi.fn() };
  let route: { snapshot: { fragment: string | null } };

  beforeEach(() => {
    link.handOver.mockReset().mockResolvedValue(undefined);
    visit.installing.mockReset();
    router.navigate.mockReset().mockResolvedValue(true);
    route = { snapshot: { fragment: `pc=${PROGRAM.port}.${STATE}` } };
  });

  function create(): ConnectHandOver {
    TestBed.configureTestingModule({
      providers: [
        ConnectHandOver,
        { provide: ConnectLink, useValue: link },
        { provide: ConnectVisit, useValue: visit },
        { provide: Router, useValue: router },
        { provide: ActivatedRoute, useValue: route },
      ],
    });
    return TestBed.inject(ConnectHandOver);
  }

  /** Uma entrega que o teste recusa na hora que escolher. */
  function pending(): (error: Error) => void {
    let refuse!: (error: Error) => void;
    link.handOver.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    return (error) => refuse(error);
  }

  it('keeps the program of the address and clears the address', () => {
    const handOver = create();

    handOver.takeProgram();

    expect(handOver.program()).toEqual(PROGRAM);
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith([], {
      relativeTo: route,
      replaceUrl: true,
    });
  });

  it('leaves the address alone when no program opened the page', () => {
    route.snapshot.fragment = null;
    const handOver = create();

    handOver.takeProgram();

    expect(handOver.program()).toBeNull();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('marks the visit as installing only when the tab leaves for the program', async () => {
    const handOver = create();

    await handOver.handOver('owner-1', PROGRAM);

    expect(link.handOver).toHaveBeenCalledExactlyOnceWith('owner-1', PROGRAM, expect.any(Function));
    expect(handOver.linking()).toBe(true);
    expect(visit.installing).not.toHaveBeenCalled();
    link.handOver.mock.calls[0][2]();
    expect(visit.installing).toHaveBeenCalledOnce();
  });

  it('makes one hand over at a time', () => {
    pending();
    const handOver = create();

    void handOver.handOver('owner-1', PROGRAM);
    void handOver.handOver('owner-1', PROGRAM);

    expect(link.handOver).toHaveBeenCalledOnce();
  });

  it('shows the failure and clears it on the next try', async () => {
    const refuse = pending();
    const handOver = create();
    const first = handOver.handOver('owner-1', PROGRAM);
    refuse(new Error('offline'));
    await first;
    expect(handOver.linking()).toBe(false);
    expect(handOver.linkFailed()).toBe(true);

    void handOver.handOver('owner-1', PROGRAM);

    expect(handOver.linking()).toBe(true);
    expect(handOver.linkFailed()).toBe(false);
  });

  it('keeps the program after a reset and ignores the late failure of the previous account', async () => {
    const refuse = pending();
    const handOver = create();
    handOver.takeProgram();
    const first = handOver.handOver('owner-1', PROGRAM);

    handOver.reset();
    expect(handOver.linking()).toBe(false);
    expect(handOver.program()).toEqual(PROGRAM);

    pending();
    void handOver.handOver('owner-2', PROGRAM);
    refuse(new Error('offline'));
    await first;

    expect(handOver.linking()).toBe(true);
    expect(handOver.linkFailed()).toBe(false);
  });
});
