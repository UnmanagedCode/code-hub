// What a page on localhost asks to learn whether its browser reaches the bridge
// address that apps are opened at (see bridgeForward.js): native Linux Docker
// routes it, Docker Desktop doesn't, and code-hub can't tell the two apart. A
// listener on that one address that answers every request with nothing.
import http from 'node:http';
import { bridgeIPv4 } from './net.js';

let server = null;
let origin = null;

// Listen, where there is a bridge address. A failed bind means "no check": the
// page then takes the address for one it can't reach.
export async function init() {
  stop();
  const host = bridgeIPv4();
  if (!host) return;
  const s = http.createServer((req, res) => { req.resume(); res.writeHead(204, { 'Cache-Control': 'no-store' }).end(); });
  server = s;
  await new Promise((resolve) => {
    s.on('error', (e) => {
      console.error(`[bridgeCheck] ${host}: ${e.message} — a page on localhost can't check whether it reaches the apps`);
      if (server === s) stop();
      resolve();
    });
    s.listen(0, host, () => {
      if (server === s) origin = `http://${host}:${s.address().port}`;
      resolve();
    });
  });
  s.unref();
}

export function stop() {
  server?.close();
  server?.closeAllConnections();
  server = null;
  origin = null;
}

// The listener's origin while it is up, else null.
export const url = () => origin;
