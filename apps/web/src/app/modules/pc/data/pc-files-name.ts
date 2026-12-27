/** The name cannot exist on Windows: the phone allows more than the PC does. */
const REFUSED_CHARS = /[\\/:*?"<>|\p{Cc}]/gu;
const RESERVED = /^(con(in\$|out\$)?|prn|aux|nul|(com|lpt)[0-9¹²³]) *(\.|$)/i;
const MAX_NAME = 255;

/** The closest name the PC accepts. The extension stays: it is what opens the file there. */
export function nameForPc(name: string): string {
  let clean = name
    .normalize('NFC')
    .replace(REFUSED_CHARS, '_')
    .replace(/[. ]+$/, '');
  if (clean === '') clean = '_';
  if (RESERVED.test(clean)) clean = `_${clean}`;
  if (clean.length <= MAX_NAME) return clean;
  const dot = clean.lastIndexOf('.');
  const extension = dot > 0 && clean.length - dot <= 20 ? clean.slice(dot) : '';
  // Half of a surrogate pair is not a character.
  return clean.slice(0, MAX_NAME - extension.length).replace(/[\ud800-\udbff]$/, '') + extension;
}
