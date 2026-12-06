// Test-only `--import` preload for a real `node server.js` subprocess
// (tests/processGuard.test.mjs). Loaded before server.js, so argv[1] is still
// server.js and the genuine direct-run branch executes.
//
// - FAKE_HUB_BRIDGE_IP=<ip>: pretend to be a container whose only local IPv4
//   is <ip>, via the src/net.js probe seams (the same module instances
//   server.js imports).
// - stdin lines, each acting on the next tick of the hub's own process:
//     reject <token>  → an unhandled rejection of Error(<token>)
//     throw <token>   → an uncaught exception of Error(<token>)
//     write-stderr <token> / write-stdout <token>
//                     → a direct process.stderr / process.stdout write (unlike
//                       console.*, which swallows stream errors, a direct write
//                       to a closed peer emits an unhandled stream 'error')
// Stdin commands are read only when FAKE_HUB_STDIN_COMMANDS is set.
import readline from 'node:readline';
import { _setEnvironmentProbe, _setLocalIPv4sProbe, _setBridgeProbe } from '../../src/net.js';

const ip = process.env.FAKE_HUB_BRIDGE_IP;
if (ip) {
  _setEnvironmentProbe(() => 'container');
  _setLocalIPv4sProbe(() => [ip]);
  _setBridgeProbe((ips) => ips[0] ?? null);
}

if (process.env.FAKE_HUB_STDIN_COMMANDS) {
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const [cmd, token] = line.split(' ');
    if (cmd === 'reject') Promise.reject(new Error(token));
    else if (cmd === 'write-stderr') process.stderr.write(token);
    else if (cmd === 'write-stdout') process.stdout.write(token);
    else if (cmd === 'throw') setImmediate(() => { throw new Error(token); });
  });
}
