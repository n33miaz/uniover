import type { DeviceCount, HomeStatus } from '../../core/status/home-status.port';

const NONE: DeviceCount = { online: 0, total: 0 };

function onlineText(pcs: number, tvs: number): string {
  if (pcs + tvs === 0) return $localize`:@@home.devices.remembered:Conectado na última leitura`;
  if (pcs + tvs === 1) {
    return pcs === 1
      ? $localize`:@@home.devices.one-pc-on:1 computador conectado`
      : $localize`:@@home.devices.one-tv-on:1 TV conectada`;
  }
  if (tvs === 0) return $localize`:@@home.devices.pcs-on:${pcs}:count: computadores conectados`;
  if (pcs === 0) return $localize`:@@home.devices.tvs-on:${tvs}:count: TVs conectadas`;
  const pcsText =
    pcs === 1
      ? $localize`:@@home.devices.one-pc:1 computador`
      : $localize`:@@home.devices.pcs:${pcs}:count: computadores`;
  const tvsText =
    tvs === 1
      ? $localize`:@@home.devices.one-tv:1 TV`
      : $localize`:@@home.devices.tvs:${tvs}:count: TVs`;
  return $localize`:@@home.devices.both-on:${pcsText}:pcs: e ${tvsText}:tvs: conectados`;
}

/** What is connected, for who does not see the icon. It only names the kinds of device the account has. */
export function devicesLabel(status: HomeStatus): string {
  const { agent, serviceDown, pcs = NONE, tvs = NONE } = status;
  if (agent === 'online') return onlineText(pcs.online, tvs.online);
  if (serviceDown) return $localize`:@@home.devices.service-down:Serviço sem resposta`;
  if (agent === 'unknown') {
    return $localize`:@@home.devices.unknown:Estado dos computadores e TVs ainda não conhecido`;
  }
  if (tvs.total === 0) return $localize`:@@home.devices.no-pc:Nenhum computador conectado`;
  if (pcs.total === 0) return $localize`:@@home.devices.no-tv:Nenhuma TV conectada`;
  return $localize`:@@home.devices.none:Nenhum computador ou TV conectado`;
}
