export interface ClimateBrand {
  readonly name: string;
  /** The brand connects today; the others are only shown as coming. */
  readonly ready: boolean;
}

/** The brands of air conditioner sold in Brazil, in the order the first step shows them. */
export const CLIMATE_BRANDS: readonly ClimateBrand[] = [
  { name: 'LG', ready: true },
  { name: 'Samsung', ready: false },
  { name: 'Midea', ready: false },
  { name: 'Springer', ready: false },
  { name: 'Gree', ready: false },
  { name: 'Electrolux', ready: false },
  { name: 'Daikin', ready: false },
  { name: 'Fujitsu', ready: false },
  { name: 'Elgin', ready: false },
  { name: 'Consul', ready: false },
  { name: 'Philco', ready: false },
  { name: 'TCL', ready: false },
  { name: 'Hisense', ready: false },
];

/** The site where LG gives the token, and its labels as they are written there: it has no Portuguese. */
export const LG_SITE = {
  url: 'https://connect-pat.lgthinq.com',
  english: 'USA / English',
  korea: 'Korea',
  brazil: 'Brazil',
  login: 'Log in',
  code: 'With a one-time number or QR code',
  newToken: 'Create new token',
  all: 'Select all',
  create: 'Create Token',
  copy: 'Token Copy',
} as const;
