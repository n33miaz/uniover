#!/usr/bin/env node
// Measures the TLS of a public address from outside: key exchange group, cipher and certificate signature.
// `node scripts/probe-tls.mjs [host[:port]] [--openssl <path>]` (or the OPENSSL variable). No dependencies, but it
// needs an OpenSSL that knows the hybrid post-quantum group (3.5 or later).
//
// Exit code: 0 measured (whatever the result), 1 the address could not be measured, 2 no usable OpenSSL or bad usage.

import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ADDRESS = 'uniover.onrender.com';
export const HYBRID_GROUP = 'X25519MLKEM768';
export const CLASSICAL_GROUP = 'X25519';
const TIMEOUT_MS = 20_000;

/** Runs OpenSSL with an empty input; never rejects. `missing` is true when the program does not exist. */
export function runOpenssl(program, args) {
  return new Promise((done) => {
    const child = execFile(program, args, { timeout: TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) =>
      done({ output: `${stdout}\n${stderr}`, missing: error?.code === 'ENOENT', timedOut: error?.killed === true }),
    );
    // A program that ends without reading its input closes the pipe first; that is not a failure.
    child.stdin?.on('error', () => {});
    child.stdin?.end();
  });
}

export function parseAddress(address) {
  const match = /^([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?$/i.exec(address);
  if (!match) throw new Error(`not a host or host:port: ${address}`);
  return { host: match[1], port: Number(match[2] ?? 443) };
}

/** What `openssl s_client` says about one connection, or `null` when the handshake did not finish. */
export function parseHandshake(output) {
  const session = /^New, (TLSv[\d.]+), Cipher is ([A-Z]\S+)/m.exec(output);
  if (!session) return null;
  const temporary = /^(?:Peer|Server) Temp Key: (?:ECDH, )?([^,\r\n]+)/m.exec(output)?.[1];
  const certificate = /^\s*a:PKEY: (.+?); sigalg: (\S+)/m.exec(output);
  return {
    version: session[1],
    cipher: session[2],
    group: /^Negotiated TLS1\.3 group: (\S+)/m.exec(output)?.[1] ?? temporary ?? 'not reported',
    handshakeSignature: /^Peer signature type: (\S+)/m.exec(output)?.[1] ?? 'not reported',
    certificateKey: certificate?.[1] ?? 'not reported',
    certificateSignature: certificate?.[2] ?? 'not reported',
    verification: /^Verification(?: error)?: (.+?)\r?$/m.exec(output)?.[1] ?? 'not reported',
  };
}

function outcome(result) {
  if (parseHandshake(result.output)) return 'accepted';
  if (/alert handshake failure|alert number 40\b/.test(result.output)) return 'refused';
  return `not measured (${reason(result)})`;
}

function reason(result) {
  if (result.timedOut) return `no answer in ${TIMEOUT_MS / 1000} s`;
  return result.output.split(/\r?\n/).find((line) => /error|errno|failed/i.test(line))?.trim() ?? 'no handshake';
}

/** Checks the OpenSSL, then makes the three connections at the same time. */
export async function probe(address, { program = 'openssl', run = runOpenssl } = {}) {
  const { host, port } = parseAddress(address);
  const [version, algorithms] = await Promise.all([
    run(program, ['version']),
    run(program, ['list', '-kem-algorithms']),
  ]);
  if (version.missing) {
    return { code: 2, lines: [`OpenSSL not found: ${program}. Install 3.5 or later, or pass --openssl <path>.`] };
  }
  const name = version.output.trim().split(/\r?\n/)[0].replace(/\s*\(Library:.*$/, '');
  if (!algorithms.output.includes(HYBRID_GROUP)) {
    return {
      code: 2,
      lines: [`${name} does not know the group ${HYBRID_GROUP}: nothing was measured. Use OpenSSL 3.5 or later.`],
    };
  }

  const connect = (...groups) =>
    run(program, [
      's_client',
      ...['-connect', `${host}:${port}`, '-servername', host, '-verify_hostname', host],
      ...groups,
    ]);
  const [usual, hybrid, classical] = await Promise.all([
    connect(),
    connect('-groups', HYBRID_GROUP),
    connect('-groups', CLASSICAL_GROUP),
  ]);
  const seen = parseHandshake(usual.output);
  if (!seen) return { code: 1, lines: [`${host}:${port} could not be measured: ${reason(usual)}`] };
  return {
    code: 0,
    lines: [
      `address: ${host}:${port}`,
      `client: ${name}`,
      `protocol: ${seen.version}`,
      `key exchange, default offer: ${seen.group}`,
      `key exchange, only ${HYBRID_GROUP}: ${outcome(hybrid)}`,
      `key exchange, only ${CLASSICAL_GROUP}: ${outcome(classical)}`,
      `cipher: ${seen.cipher}`,
      `handshake signature: ${seen.handshakeSignature}`,
      `certificate: key ${seen.certificateKey}, signed with ${seen.certificateSignature}`,
      `certificate verification: ${seen.verification}`,
    ],
  };
}

export function parseArguments(args, env = process.env) {
  const rest = [...args];
  let program = env.OPENSSL || 'openssl';
  const at = rest.indexOf('--openssl');
  if (at >= 0) {
    const [, path] = rest.splice(at, 2);
    if (!path) throw new Error('--openssl needs a path');
    program = path;
  }
  if (rest.length > 1 || rest[0]?.startsWith('-')) {
    throw new Error('usage: node scripts/probe-tls.mjs [host[:port]] [--openssl <path>]');
  }
  const address = rest[0] ?? DEFAULT_ADDRESS;
  parseAddress(address);
  return { address, program };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { address, program } = parseArguments(process.argv.slice(2));
    const { code, lines } = await probe(address, { program });
    (code === 0 ? console.log : console.error)(lines.join('\n'));
    process.exitCode = code;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
