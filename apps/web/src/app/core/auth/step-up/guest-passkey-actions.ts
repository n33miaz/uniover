/**
 * Ações que uma conta que não é de administrador confirma com a passkey (ADR 0042). Espelha a lista fechada
 * `GuestPasskeyActions` da API; um teste lê a de lá e cobra que as duas sejam iguais. `devices.pair-self` fica de
 * fora: o convidado confirma essa com a senha.
 */
export const GUEST_PASSKEY_ACTIONS: readonly string[] = [
  'devices.pc-unlock',
  'devices.pc-files',
  'devices.pc-prelogon',
  'identity.passkey-remove',
  'identity.qr-login-approve',
];

/** O que quem administra pessoas também confirma com a própria passkey (ADR 0051). Espelha `StepUpActions.IsForPeopleManager` da API. */
export const PEOPLE_MANAGER_ACTIONS: readonly string[] = [
  'identity.guest-invite',
  'identity.permissions-change',
];
