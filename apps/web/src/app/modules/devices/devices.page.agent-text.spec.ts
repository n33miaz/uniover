import type { DeviceAgent } from './devices-api';
import {
  connection,
  lastSeen,
  pairedAt,
  platform,
  showsLastSeen,
  tv,
  tvSummary,
  updateWarning,
  uptime,
  version,
} from './devices.page.agent-text';

const NOW = new Date(2026, 9, 20, 12, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const PC: DeviceAgent = {
  id: 'a1',
  slug: 'agent:pc-de-teste',
  name: 'PC de teste',
  platform: 'windows',
  createdAt: new Date(2026, 9, 18, 12, 0).toISOString(),
  revoked: false,
  lastSeenAt: ago(HOUR),
  connected: false,
  agentVersion: '0.1.0',
  agentBuild: null,
  os: 'Windows 11',
  tvKind: null,
  tvHost: null,
  canReadLogs: true,
  canMaintain: true,
  canRollback: false,
};

type Presence = NonNullable<DeviceAgent['presence']>;

const withPresence = (presence: Pick<Presence, 'session' | 'agent'>): DeviceAgent => ({
  ...PC,
  presence: presence as Presence,
});

describe('agent text', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => vi.useRealTimers());

  it('says when the computer was added', () => {
    expect(pairedAt(PC)).toBe('Adicionado em 18 de out. de 2026');
  });

  it.each([
    [null, 'Sem contato registrado'],
    [ago(-MINUTE), 'Visto agora'],
    [ago(MINUTE - 1), 'Visto agora'],
    [ago(MINUTE), 'Visto há 1 min'],
    [ago(HOUR - 1), 'Visto há 59 min'],
    [ago(HOUR), 'Visto há 1 h'],
    [ago(DAY - 1), 'Visto há 23 h'],
    [ago(DAY), 'Visto há 1 dia'],
    [ago(2 * DAY), 'Visto há 2 dias'],
  ])('tells the last contact at %s as "%s"', (lastSeenAt, text) => {
    expect(lastSeen({ ...PC, lastSeenAt })).toBe(text);
  });

  it('shows the last contact only when the summary does not tell it', () => {
    const present = withPresence({ session: 'none', agent: 'stopped' });
    expect(showsLastSeen(PC)).toBe(false);
    expect(showsLastSeen({ ...PC, connected: true })).toBe(false);
    expect(showsLastSeen({ ...PC, revoked: true })).toBe(true);
    expect(showsLastSeen({ ...PC, lastSeenAt: null })).toBe(true);
    expect(showsLastSeen(present)).toBe(true);
  });

  it.each([
    [ago(MINUTE - 1), 'Ligado agora mesmo (desde 20/10, 11:59)'],
    [ago(5 * MINUTE), 'Ligado há 5 min (desde 20/10, 11:55)'],
    [ago(3 * HOUR), 'Ligado há 3 h (desde 20/10, 09:00)'],
    [ago(DAY), 'Ligado há 1 dia (desde 19/10, 12:00)'],
    [ago(2 * DAY), 'Ligado há 2 dias (desde 18/10, 12:00)'],
  ])('tells the uptime since %s as "%s"', (bootedAt, text) => {
    expect(uptime({ ...PC, connected: true, bootedAt })).toBe(text);
  });

  it('tells the uptime only with the computer on and the start known', () => {
    const bootedAt = ago(HOUR);
    const present = withPresence({ session: 'none', agent: 'stopped' });
    expect(uptime({ ...PC, bootedAt })).toBeNull();
    expect(uptime({ ...PC, connected: true })).toBeNull();
    expect(uptime({ ...present, bootedAt })).toBe('Ligado há 1 h (desde 20/10, 11:00)');
  });

  it('prefers the system the agent reported over the platform', () => {
    expect(platform(PC)).toBe('Sistema: Windows 11');
    expect(platform({ ...PC, os: null })).toBe('Sistema: windows');
  });

  it('tells the version only when it is known', () => {
    expect(version(PC)).toBe('Versão 0.1.0');
    expect(version({ ...PC, agentVersion: null })).toBeNull();
  });

  it.each([
    ['samsung', 'Samsung'],
    ['roku', 'Roku'],
    ['android', 'Android TV'],
    ['generic', 'TV'],
  ] as const)('names the %s tv with and without its address', (tvKind, name) => {
    expect(tv({ ...PC, tvKind })).toBe(name);
    expect(tv({ ...PC, tvKind, tvHost: '192.0.2.10' })).toBe(`${name} · 192.0.2.10`);
  });

  it('says when no tv is linked', () => {
    expect(tv(PC)).toBeNull();
    expect(tvSummary(PC)).toBe('Sem TV vinculada');
    expect(tvSummary({ ...PC, tvHost: '192.0.2.10' })).toBe('TV · 192.0.2.10');
  });

  it('tells the connection from the agent or its last contact', () => {
    expect(connection({ ...PC, connected: true })).toBe('Conectado agora');
    expect(connection(PC)).toBe('Sem contato desde 20/10, 11:00');
    expect(connection({ ...PC, lastSeenAt: null })).toBe('Desconectado');
  });

  it.each([
    [{ session: 'none', agent: 'stopped' }, 'Ligado, sem sessão'],
    [{ session: 'locked', agent: 'running' }, 'Ligado, tela bloqueada'],
    [{ session: 'open', agent: 'running' }, 'Ligado, programa sem conexão'],
    [{ session: 'open', agent: 'unknown' }, 'Ligado, estado do programa desconhecido'],
    [{ session: 'open', agent: 'stopped' }, 'Ligado, programa fechado'],
  ] as const)('tells the presence %o as "%s"', (presence, text) => {
    expect(connection(withPresence(presence))).toBe(text);
  });

  it.each([
    ['failed', 'Falha de Atualização', 'bad'],
    ['blocked', 'Versão nova bloqueada: ela caiu repetidamente', 'bad'],
    ['pending', 'Atualização pendente', 'warn'],
    ['rolled_back', 'Voltou para a versão anterior', 'warn'],
  ] as const)('warns about an update that is %s', (state, text, tone) => {
    const update = { state } as DeviceAgent['update'];
    expect(updateWarning({ ...PC, update })).toEqual({ text, tone });
    expect(updateWarning({ ...PC, update, revoked: true })).toBeNull();
  });

  it('warns about a program too old to tell its update, and about nothing else', () => {
    expect(updateWarning({ ...PC, update: null })?.text).toBe(
      'Versão desconhecida: atualize o programa',
    );
    expect(updateWarning({ ...PC, update: null, agentVersion: null })).toBeNull();
    for (const state of ['current', 'updating', 'unchecked'] as const) {
      expect(updateWarning({ ...PC, update: { state } as DeviceAgent['update'] })).toBeNull();
    }
  });
});
