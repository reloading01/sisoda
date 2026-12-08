// Android sends no TLS SNI for "localhost", and Caddy refuses a handshake without one. This proxy
// listens on 127.0.0.1:<listen> with its own long-lived localhost certificate (dev-ca.crt, made on
// first run; a debug build trusts it via SISODA_DEV_CA, see README.md) and forwards to Caddy with
// SNI set. Caddy's local CA changes whenever the stack's volumes are recreated, this one does not.
// Usage: node scripts/local-proxy.mjs [container=sisoda-e2e-web-1] [target=8443] [listen=8444]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tls from 'node:tls';

const [container = 'sisoda-e2e-web-1', target = '8443', listen = '8444'] = process.argv.slice(2);
const certPath = fileURLToPath(new URL('../dev-ca.crt', import.meta.url));
const keyPath = fileURLToPath(new URL('../dev-ca.key', import.meta.url));

if (!existsSync(certPath) || !existsSync(keyPath)) {
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '3650',
    '-subj', '/CN=Sisoda local development', '-addext', 'subjectAltName=DNS:localhost',
    '-keyout', keyPath, '-out', certPath,
  ]);
}

// Caddy's root, read again after a verification failure: recreating the stack makes a new one.
const readCaddyRoot = () => execFileSync('docker', ['exec', container, 'cat', '/data/caddy/pki/authorities/local/root.crt']);
let caddyRoot = readCaddyRoot();

const server = tls.createServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, (client) => {
  const upstream = tls.connect({ host: '127.0.0.1', port: Number(target), servername: 'localhost', ca: caddyRoot });
  client.pipe(upstream).pipe(client);
  const close = (err) => {
    if (err) console.error(err.message);
    if (err?.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || err?.code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY') {
      try {
        caddyRoot = readCaddyRoot();
      } catch (readErr) {
        console.error(`Reading Caddy's root failed: ${readErr.message}`);
      }
    }
    client.destroy();
    upstream.destroy();
  };
  client.on('error', close);
  upstream.on('error', close);
});
server.listen(Number(listen), '127.0.0.1', () => console.log(`Proxy ready: 127.0.0.1:${listen} -> localhost:${target} (${container})`));
