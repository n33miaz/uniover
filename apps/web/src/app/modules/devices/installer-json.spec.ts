import published from '../../../../public/conectar/instalador.json';
import { readInstallerOffer } from './installer-offer';

// O arquivo que o site publica: o instalador guiado sai do próprio site, copiado na imagem de um release fixo e conferido.
describe('published installer offer', () => {
  const offer = readInstallerOffer(published);

  it('offers the guided installer, not the connector script', () => {
    expect(offer.kind).toBe('exe');
    expect(offer.file).toBe('uniover.exe');
  });

  it('is downloaded from the site itself, never from GitHub', () => {
    expect(offer.url).toBe('/conectar/uniover.exe');
  });

  it('copies one versioned release, never the moving latest one', () => {
    expect(published.windows.source).toMatch(
      /^https:\/\/github\.com\/n33miaz\/uniover\/releases\/download\/v\d+\.\d+\.\d+\/uniover(?:-[0-9a-f]{9})?\.exe$/,
    );
  });

  it('carries the 64-digit SHA-256 of that file', () => {
    expect(offer.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
