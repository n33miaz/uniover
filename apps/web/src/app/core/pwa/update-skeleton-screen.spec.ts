import { screenMarkerFor, ScreenMarkerGate } from './update-skeleton-screen';

describe('screenMarkerFor', () => {
  it.each([
    ['/', 'home'],
    ['/index.html', 'home'],
    ['/qualquer-coisa', 'home'],
    ['/tv', 'tv'],
    ['/tv/', 'tv'],
    ['/tv/internet', 'tv-offline-guide'],
    ['/tv/configurar', 'tv-setup-guide'],
    ['/tv/qualquer-coisa', 'tv'],
    ['/compras', 'shopping'],
    ['/compras/lista', 'shopping'],
    ['/compras/mercado', 'shopping'],
    ['/compras/historico', 'shopping'],
    ['/compras/detalhes', 'shopping'],
    ['/compras/convite', 'shopping'],
    ['/pc', 'pc'],
    ['/pc/midia', 'pc'],
    ['/pc/atalhos', 'pc'],
    ['/treino', 'training'],
    ['/treino/rotinas', 'training'],
    ['/treino/sessao', 'training'],
    ['/treino/corpo', 'training'],
    ['/ajustes', 'settings'],
    ['/ajustes/perfil', 'settings-profile'],
    ['/ajustes/sistema', 'settings-data'],
    ['/ajustes/pessoas', 'settings-data'],
    ['/ajustes/auditoria', 'settings-data'],
    ['/ajustes/dispositivos', 'settings-data'],
    ['/ajustes/seguranca', 'detail'],
    ['/ajustes/sobre', 'detail'],
    ['/ajustes/creditos', 'detail'],
    ['/ajustes/seguranca/siri', 'detail'],
    ['/ajustes/tours', 'detail'],
    ['/ajustes/tv/1/historico', 'settings-tv-history'],
    ['/entrar', 'auth-login'],
    ['/conectar', 'devices-connect'],
    ['/tv?painel=apps#x', 'tv'],
    ['/ajustes/sistema?x=1', 'settings-data'],
  ])('mapeia %s para o marcador %s', (pathname, esperado) => {
    // Refs #723: o marcador vem do endereço do navegador, não do roteador.
    expect(screenMarkerFor(pathname)).toBe(esperado);
  });
});

describe('ScreenMarkerGate', () => {
  it('diz se o marcador da página atual já está no documento', () => {
    const doc = document.implementation.createHTMLDocument();
    const gate = new ScreenMarkerGate(doc, () => '/tv');
    expect(gate.hasMarker()).toBe(false);

    const pronto = doc.createElement('div');
    pronto.setAttribute('data-screen-ready', 'tv');
    doc.body.append(pronto);
    expect(gate.hasMarker()).toBe(true);
  });

  it('entende o marcador do esqueleto de tela (data-screen-skeleton)', () => {
    const doc = document.implementation.createHTMLDocument();
    const gate = new ScreenMarkerGate(doc, () => '/ajustes/sistema');
    expect(gate.hasMarker()).toBe(false);

    const esqueleto = doc.createElement('div');
    esqueleto.setAttribute('data-screen-skeleton', 'settings-data');
    doc.body.append(esqueleto);
    expect(gate.hasMarker()).toBe(true);
  });

  it('segue o endereço atual: o marcador de outra tela não conta', () => {
    const doc = document.implementation.createHTMLDocument();
    const gate = new ScreenMarkerGate(doc, () => '/tv');
    const pronto = doc.createElement('div');
    pronto.setAttribute('data-screen-ready', 'home');
    doc.body.append(pronto);
    expect(gate.hasMarker()).toBe(false);
  });

  it('avisa quando o marcador aparece enquanto observa, e para quando pedido', async () => {
    const doc = document.implementation.createHTMLDocument();
    const gate = new ScreenMarkerGate(doc, () => '/tv');
    let avisou = false;
    gate.watch(() => {
      avisou = true;
    });

    const pronto = doc.createElement('div');
    pronto.setAttribute('data-screen-ready', 'tv');
    doc.body.append(pronto);
    await vi.waitFor(() => expect(avisou).toBe(true));

    gate.stop();
    avisou = false;
    pronto.remove();
    doc.body.append(doc.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(avisou).toBe(false);
  });
});
