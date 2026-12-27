/** In the address of the install page: it was opened to replace an old installation of the web app. */
export const REINSTALL_PARAM = 'trocar';
/** Inside an installed app on Android this address never leaves it, not even as an `intent:` to its own browser (ADR 0052). */
export const REINSTALL_PATH = `/instalar?${REINSTALL_PARAM}`;
