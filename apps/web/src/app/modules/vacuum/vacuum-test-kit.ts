import type { UniOverVacuumControl } from '../../core/native/native-plugins';

const words = (all: Readonly<Record<string, string>>) =>
  Object.entries(all).map(([id, label]) => ({ id, label }));

/** What the app says of a robot in its base; `values` takes only what differs, and `undefined` takes the control away. */
export function robotControls(
  values: Readonly<Record<string, boolean | string | number | null | undefined>> = {},
): UniOverVacuumControl[] {
  const all: UniOverVacuumControl[] = [
    { id: 'cleaning', kind: 'switch', place: 'main', label: 'Limpar', value: false },
    { id: 'dock', kind: 'action', place: 'main', label: 'Voltar à Base' },
    {
      id: 'state',
      kind: 'info',
      place: 'main',
      label: 'Estado',
      value: 'charging',
      options: words({
        standby: 'Parado',
        cleaning: 'Limpando',
        rooms: 'Limpando Cômodos',
        paused: 'Em Pausa',
        returning: 'Voltando à Base',
        charging: 'Carregando',
        charged: 'Carregado',
        lost: 'Não Achou o Ponto',
      }),
    },
    { id: 'battery', kind: 'info', place: 'main', label: 'Bateria', value: 82, unit: '%' },
    { id: 'locate', kind: 'action', place: 'main', label: 'Achar o Robô' },
    {
      id: 'suction',
      kind: 'choice',
      place: 'comfort',
      label: 'Sucção',
      value: 'medium',
      options: words({ off: 'Desligada', low: 'Baixa', medium: 'Média', high: 'Alta' }),
    },
    {
      id: 'water',
      kind: 'choice',
      place: 'comfort',
      label: 'Água',
      value: 'low',
      options: words({ off: 'Desligada', low: 'Pouca', medium: 'Média', high: 'Muita' }),
    },
    {
      id: 'error',
      kind: 'info',
      place: 'main',
      label: 'Erro',
      value: 'none',
      options: words({ none: 'Nenhum', leftWheelUp: 'Roda Esquerda no Ar', other: 'Outro erro' }),
    },
    {
      id: 'minutes',
      kind: 'info',
      place: 'info',
      label: 'Tempo de Limpeza',
      value: 34,
      unit: 'min',
    },
    { id: 'area', kind: 'info', place: 'info', label: 'Área Limpa', value: 21, unit: 'm²' },
  ];
  return all
    .filter(({ id }) => !(id in values && values[id] === undefined))
    .map((control) => (control.id in values ? { ...control, value: values[control.id] } : control));
}

export const CLEANING = { cleaning: true, state: 'cleaning', battery: 64 } as const;

/** A PC of the account with the key of the robot, as the API tells it. */
export const PC = {
  agentId: 'pc-sala',
  name: 'Sala',
  since: '2027-01-01T10:00:00Z',
  state: 'ready',
} as const;
/** A robot of the account; its hash is the one of the robot `n1` of the phone. */
export const ROBOT = {
  id: 'r1',
  name: 'Robô da Sala',
  owned: true,
  hash: 'h-n1',
  carriers: [PC],
} as const;

/** The account that shares the received robot. */
export const HOLDER = '00000000-0000-4000-8000-000000000103';
/** A robot received from the family, as the API tells it: without hash and without the PCs of the holder. */
export const RECEIVED = { id: 'r9', name: 'Robô da Bia', owned: false, sharedBy: HOLDER } as const;
/** The families of the account: the holder of the received robot is the owner of one. */
export const FAMILIES = {
  own: null,
  others: [
    {
      members: [
        { userId: 'a', displayName: 'Ana', isOwner: false },
        { userId: HOLDER, displayName: 'Bia', isOwner: true },
      ],
    },
  ],
} as const;
