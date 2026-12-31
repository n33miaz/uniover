import { HttpErrorResponse } from '@angular/common/http';
import type { AddPc } from './tv-add-api';
import { TvAddCreations } from './tv-add-flow-creations';

const pc = (slug: string, shared = false): AddPc => ({ slug, name: slug, online: true, shared });

const takenError = () => new HttpErrorResponse({ status: 409 });

function setup(listed: string[] = []) {
  const api = { create: vi.fn<(slug: string, name: string) => Promise<{ id: string }>>() };
  const taken = new Set<string | null>(listed);
  const onRefused = vi.fn<(slug: string) => void>();
  const creations = new TvAddCreations(api, () => taken, onRefused);
  return { api, taken, onRefused, creations };
}

describe('TvAddCreations', () => {
  describe('once', () => {
    it('creates one TV per PC and gives back the same promise', async () => {
      const { api, creations } = setup();
      api.create.mockImplementation(async (slug) => ({ id: `tv-${slug}` }));
      expect(creations.has('a')).toBe(false);

      const first = creations.once(pc('a'), 'Living room');
      expect(creations.once(pc('a'), 'Bedroom')).toBe(first);
      await expect(first).resolves.toEqual({ id: 'tv-a' });
      expect(creations.once(pc('a'), 'Kitchen')).toBe(first);
      await expect(creations.once(pc('b'), 'Office')).resolves.toEqual({ id: 'tv-b' });

      expect(api.create.mock.calls).toEqual([
        ['a', 'Living room'],
        ['b', 'Office'],
      ]);
      expect(creations.has('a')).toBe(true);
    });

    it('tries again after a failure', async () => {
      const { api, creations } = setup();
      api.create.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ id: 'tv-a' });

      const failed = creations.once(pc('a'), 'Living room');
      await expect(failed).rejects.toThrow('boom');
      expect(creations.has('a')).toBe(false);

      await expect(creations.once(pc('a'), 'Living room')).resolves.toEqual({ id: 'tv-a' });
      expect(api.create).toHaveBeenCalledTimes(2);
    });
  });

  describe('refusal', () => {
    it.each([
      { title: 'a PC not listed as taken', shared: false, listed: [] },
      { title: 'a shared PC not listed as taken', shared: true, listed: [] },
      { title: 'a shared PC already listed as taken', shared: true, listed: ['a'] },
    ])('refuses $title when the API says it has a TV', async ({ shared, listed }) => {
      const { api, creations, onRefused } = setup(listed);
      api.create.mockRejectedValue(takenError());
      const refusedOnCall: string[][] = [];
      onRefused.mockImplementation(() => refusedOnCall.push([...creations.refused()]));

      await expect(creations.once(pc('a', shared), 'Living room')).rejects.toBeInstanceOf(
        HttpErrorResponse,
      );

      expect([...creations.refused()]).toEqual(['a']);
      expect(onRefused.mock.calls).toEqual([['a']]);
      expect(refusedOnCall).toEqual([['a']]);
    });

    it('keeps the PCs refused before', async () => {
      const { api, creations } = setup();
      api.create.mockRejectedValue(takenError());

      await expect(creations.once(pc('a'), 'Living room')).rejects.toBeTruthy();
      await expect(creations.once(pc('b'), 'Office')).rejects.toBeTruthy();

      expect([...creations.refused()]).toEqual(['a', 'b']);
    });

    it('does not refuse an own PC that is listed as taken by the time the API answers', async () => {
      const { api, taken, creations, onRefused } = setup();
      api.create.mockRejectedValue(takenError());

      const request = creations.once(pc('a'), 'Living room');
      taken.add('a');
      await expect(request).rejects.toBeInstanceOf(HttpErrorResponse);

      expect(creations.refused().size).toBe(0);
      expect(onRefused).not.toHaveBeenCalled();
      expect(creations.has('a')).toBe(false);
    });

    it.each([
      { title: 'a server error', error: new HttpErrorResponse({ status: 500 }) },
      {
        title: 'an unconfirmed passkey',
        error: new HttpErrorResponse({ status: 403, error: { code: 'step_up_required' } }),
      },
      { title: 'an unknown error', error: new Error('boom') },
    ])('does not refuse the PC after $title', async ({ error }) => {
      const { api, creations, onRefused } = setup();
      api.create.mockRejectedValue(error);

      await expect(creations.once(pc('a', true), 'Living room')).rejects.toBe(error);

      expect(creations.refused().size).toBe(0);
      expect(onRefused).not.toHaveBeenCalled();
    });
  });
});
