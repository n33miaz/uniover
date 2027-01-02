import { TestBed } from '@angular/core/testing';
import { DirectScreenSign } from '../../../core/direct/direct-screen-sign';
import {
  restoreScreenStubs,
  setup,
  stubScreenImage,
} from './screen-page-test-kit';

describe('Tela do PC (página)', () => {
  beforeEach(() => {
    stubScreenImage();
  });
  afterEach(restoreScreenStubs);

  describe('the time of the last image, for the direct channel', () => {
    async function heard() {
      vi.useFakeTimers();
      const harness = setup();
      await harness.open();
      const lastHeard = () => TestBed.inject(DirectScreenSign).lastHeard('sessao-pc');
      expect(lastHeard()).toBe(Date.now());
      return { ...harness, lastHeard };
    }

    it('is forgotten when the view closes', async () => {
      const { stop, lastHeard } = await heard();
      stop();
      expect(lastHeard()).toBe(0);
    });

    it('is forgotten when the page goes away', async () => {
      const { fixture, lastHeard } = await heard();
      fixture.destroy();
      expect(lastHeard()).toBe(0);
    });

    it('is forgotten when the owner stops the view on the PC', async () => {
      const { peer, lastHeard } = await heard();
      peer.channel.receive(JSON.stringify({ k: 's.state', state: 'stopped' }));
      expect(lastHeard()).toBe(0);
    });

    it('stays when the screen drops by itself', async () => {
      const { peer, lastHeard } = await heard();
      peer.channel.dispatchEvent(new Event('close'));
      expect(peer.close).toHaveBeenCalledOnce();
      expect(lastHeard()).toBe(Date.now());
    });
  });
});
