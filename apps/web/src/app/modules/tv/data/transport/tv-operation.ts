/**
 * The header with the id of one touch. The browser may send a request again by itself when the connection ends without an
 * answer: both carry the same id, and the PC of the TV does the command once. Each call is a new touch.
 */
export function touchHeaders(): { readonly 'X-Operation-Id': string } {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return {
    'X-Operation-Id': Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''),
  };
}
