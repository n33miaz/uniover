// `node --test scripts/probe-tls.test.mjs`: no network; OpenSSL is replaced by recorded output.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseAddress, parseArguments, parseHandshake, probe } from './probe-tls.mjs';

const handshake = (group) => `CONNECTED(000001C4)
 0 s:CN=example.test
   a:PKEY: EC, (prime256v1); sigalg: ecdsa-with-SHA256
 1 s:C=US, CN=Issuer
   a:PKEY: EC, (secp384r1); sigalg: sha256WithRSAEncryption
Peer signing digest: SHA256
Peer signature type: ecdsa_secp256r1_sha256
${group}
Verification: OK
New, TLSv1.3, Cipher is TLS_AES_256_GCM_SHA384
Verify return code: 0 (ok)
`;
const HYBRID = handshake('Negotiated TLS1.3 group: X25519MLKEM768');
const CLASSICAL = handshake('Peer Temp Key: X25519, 253 bits');
const REFUSED = `CONNECTED(000001C4)
error:0A000410:SSL routines:ssl3_read_bytes:ssl/tls alert handshake failure:SSL alert number 40
New, (NONE), Cipher is (NONE)
`;

/** An OpenSSL that answers each connection by the groups it was asked to offer. */
function fake({ usual = HYBRID, hybrid = HYBRID, classical = CLASSICAL, kems = 'X25519MLKEM768 @ default' } = {}) {
  const calls = [];
  const run = async (_program, args) => {
    calls.push(args);
    if (args[0] === 'version') return { output: 'OpenSSL 3.5.6 7 Apr 2026 (Library: OpenSSL 3.5.6)\n' };
    if (args[0] === 'list') return { output: kems };
    const group = args[args.indexOf('-groups') + 1];
    if (!args.includes('-groups')) return { output: usual };
    return { output: group === 'X25519' ? classical : hybrid };
  };
  return { run, calls };
}

describe('probe-tls', () => {
  it('reports the group, the cipher and both signatures', async () => {
    const { code, lines } = await probe('example.test', { run: fake().run });
    assert.equal(code, 0);
    assert.deepEqual(lines, [
      'address: example.test:443',
      'client: OpenSSL 3.5.6 7 Apr 2026',
      'protocol: TLSv1.3',
      'key exchange, default offer: X25519MLKEM768',
      'key exchange, only X25519MLKEM768: accepted',
      'key exchange, only X25519: accepted',
      'cipher: TLS_AES_256_GCM_SHA384',
      'handshake signature: ecdsa_secp256r1_sha256',
      'certificate: key EC, (prime256v1), signed with ecdsa-with-SHA256',
      'certificate verification: OK',
    ]);
  });

  it('says when the address refuses the hybrid group', async () => {
    const { code, lines } = await probe('example.test', { run: fake({ usual: CLASSICAL, hybrid: REFUSED }).run });
    assert.equal(code, 0);
    assert.ok(lines.includes('key exchange, default offer: X25519'));
    assert.ok(lines.includes('key exchange, only X25519MLKEM768: refused'));
  });

  it('does not call a network failure a refusal', async () => {
    const hybrid = 'connect:errno=10060\n';
    const { lines } = await probe('example.test', { run: fake({ hybrid }).run });
    assert.ok(lines.includes('key exchange, only X25519MLKEM768: not measured (connect:errno=10060)'));
  });

  it('fails when the address does not answer', async () => {
    const { code, lines } = await probe('example.test', { run: fake({ usual: 'connect:errno=111\n' }).run });
    assert.equal(code, 1);
    assert.match(lines[0], /example\.test:443 could not be measured: connect:errno=111/);
  });

  it('says that the OpenSSL is too old and connects to nothing', async () => {
    const { run, calls } = fake({ kems: 'X25519 @ default' });
    const { code, lines } = await probe('example.test', { run });
    assert.equal(code, 2);
    assert.match(lines[0], /does not know the group X25519MLKEM768: nothing was measured/);
    assert.equal(calls.some(([command]) => command === 's_client'), false);
  });

  it('says that the OpenSSL is missing', async () => {
    const { code, lines } = await probe('example.test', { program: 'no-such-openssl-program' });
    assert.equal(code, 2);
    assert.match(lines[0], /OpenSSL not found: no-such-openssl-program/);
  });

  it('reads the older temporary key lines and an unfinished handshake', () => {
    assert.equal(parseHandshake(handshake('Server Temp Key: ECDH, prime256v1, 256 bits')).group, 'prime256v1');
    assert.equal(parseHandshake(handshake('')).group, 'not reported');
    assert.equal(parseHandshake(REFUSED), null);
  });

  it('takes the address and the program from the command line', () => {
    assert.deepEqual(parseAddress('localhost:8443'), { host: 'localhost', port: 8443 });
    assert.deepEqual(parseArguments([], {}), { address: 'uniover.onrender.com', program: 'openssl' });
    assert.deepEqual(parseArguments(['a.test', '--openssl', 'C:/x/openssl.exe'], { OPENSSL: 'other' }), {
      address: 'a.test',
      program: 'C:/x/openssl.exe',
    });
    assert.throws(() => parseArguments(['--openssl'], {}), /needs a path/);
    assert.throws(() => parseArguments(['-connect'], {}), /usage/);
    assert.throws(() => parseArguments(['https://a.test/'], {}), /not a host/);
  });
});
