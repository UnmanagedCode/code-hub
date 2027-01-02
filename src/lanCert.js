import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { storeRoot } from './projects.js';
import { writePrivate } from './privateFile.js';
import { generateSelfSigned } from './selfsigned.js';

// Each app's own certificate for its LAN shares over TLS, kept in the data dir
// so that its fingerprint stays the same across shares and code-hub restarts
// (docs/protocol.md, "LAN certificates").
export const LAN_CERTS_DIRNAME = 'lan-certs';

export function lanCertFile(id) {
  return path.join(storeRoot(), LAN_CERTS_DIRNAME, `${encodeURIComponent(id)}.pem`);
}

function usable(pem) {
  try { return new crypto.X509Certificate(pem).checkPrivateKey(crypto.createPrivateKey(pem)); } catch { return false; }
}

// { key, cert } for `tls` options. `ipAddresses` name a certificate made now; a
// stored one is served whatever it names.
export async function lanCert(id, ipAddresses) {
  const file = lanCertFile(id);
  const stored = await fs.readFile(file, 'utf8').catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
  if (stored !== null && usable(stored)) return { key: stored, cert: stored };
  // The content isn't logged: it may hold a key.
  if (stored !== null) console.warn(`[code-hub] ${file}: not a usable key and certificate, replaced — whoever accepted the old one is asked again`);
  const { key, cert } = generateSelfSigned({ ipAddresses, dnsNames: ['localhost'] });
  await writePrivate(file, key + cert);
  return { key, cert };
}
