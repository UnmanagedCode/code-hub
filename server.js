import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRoutes } from './src/routes.js';
import { DEFAULT_DIST, mountUi, securityHeaders, terminalHandlers } from './src/webui.js';
import * as appManager from './src/appManager.js';
import * as bridgeCheck from './src/bridgeCheck.js';
import * as hostRelay from './src/hostRelay.js';
import { migrateLegacyStore } from './src/migrateStore.js';
import { installProcessGuards } from './src/processGuard.js';

// `distDir` is a test seam: the built UI to serve.
export function createServer({ distDir = DEFAULT_DIST } = {}) {
  const app = express();
  app.use(securityHeaders);
  app.use('/api', buildRoutes());
  mountUi(app, distDir);
  terminalHandlers(app);
  return http.createServer(app);
}

// listen with retry-on-EADDRINUSE — mirrors code-conductor: a just-restarted
// instance may find the old listening socket lingering for a moment.
function listenWithRetry(server, port, host, { tries = 40, delayMs = 100 } = {}) {
  return new Promise((resolve, reject) => {
    const attempt = (left) => {
      const onErr = (e) => {
        server.off('listening', onOk);
        if (e.code === 'EADDRINUSE' && left > 0) setTimeout(() => attempt(left - 1), delayMs);
        else reject(e);
      };
      const onOk = () => { server.off('error', onErr); resolve(); };
      server.once('error', onErr);
      server.once('listening', onOk);
      server.listen(port, host);
    };
    attempt(tries);
  });
}

export async function start({ port = Number(process.env.PORT) || 7000, host = process.env.HOST || '127.0.0.1' } = {}) {
  // Must stay the first statement: it moves the legacy store into the data dir
  // before anything below reads or writes the store (refusals abort boot).
  await migrateLegacyStore();
  await appManager.init(); // reconcile persisted running-apps against live pids
  await hostRelay.init(); // in a container or WSL 2 (NAT): find and dial the host relay, in the background
  await bridgeCheck.init(); // before the first page: its origin is part of the CSP
  const server = createServer();
  await listenWithRetry(server, port, host);
  const addr = server.address();
  // eslint-disable-next-line no-console
  console.log(`code-hub listening on http://${host}:${addr.port}`);
  // In the background, once listening: a slow or failing share or app start
  // must neither delay nor block the hub's own boot, nor each other.
  appManager.autoShareAlwaysOn().catch((e) => console.error('[code-hub] always-on auto-share failed:', e));
  appManager.autoStartAll().catch((e) => console.error('[code-hub] auto-start failed:', e));
  return server;
}

// Direct-run guard: only auto-start (and install the process guards, which
// tests importing start() must not get) when invoked as `node server.js`.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installProcessGuards();
  start().catch((e) => { console.error(e); process.exit(1); });
}
