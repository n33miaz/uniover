import { drawingFor } from './update-skeleton-drawing';

describe('drawingFor', () => {
  it('draws training variants with the training shell', () => {
    expect(drawingFor('training-library')).toBe('training');
  });

  it('draws settings, pc, shopping and videos screens with the detail shell', () => {
    expect(drawingFor('settings-profile')).toBe('detail');
    expect(drawingFor('pc-media')).toBe('detail');
    expect(drawingFor('shopping')).toBe('detail');
    expect(drawingFor('videos')).toBe('detail');
  });

  it('draws auth, shopping invite and device connection screens with the plain shell', () => {
    expect(drawingFor('auth-login')).toBe('plain');
    expect(drawingFor('invite-shopping')).toBe('plain');
    expect(drawingFor('devices-connect')).toBe('plain');
  });

  it('keeps a variant that has its own drawing', () => {
    expect(drawingFor('home')).toBe('home');
    expect(drawingFor('tv')).toBe('tv');
    expect(drawingFor('pc')).toBe('pc');
    expect(drawingFor('settings')).toBe('settings');
  });
});
