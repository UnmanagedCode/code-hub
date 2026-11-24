// Process-level error policy for a direct `node server.js` run.
import { recordHubError, errorLogFile } from './errorLog.js';

const where = () => { try { return errorLogFile(); } catch { return 'no data dir'; } };

export function installProcessGuards() {
  // Losing our own console is not state corruption: record the first error per
  // stream, swallow it and every later one, and keep running. The stream is NOT
  // destroyed by the error, so every later direct write emits another 'error':
  // the listener must stay on (`on`, not `once`) or the next one is unhandled,
  // and `seen` keeps those repeats out of the record. Never writes to the
  // console: it has just failed.
  for (const stream of ['stdout', 'stderr']) {
    let seen = false;
    process[stream].on('error', (error) => {
      if (seen) return;
      seen = true;
      recordHubError({ kind: 'stdioError', action: 'continue', stream, error });
    });
  }

  // A rejection unwinds only its own async chain; Node's default (rethrow as
  // uncaught, exit) is how one missing .catch becomes an outage.
  process.on('unhandledRejection', (error) => {
    recordHubError({ kind: 'unhandledRejection', action: 'continue', error });
    console.error(`[code-hub] unhandled rejection (recorded in ${where()}, continuing):`, error);
  });

  // A throw unwound a synchronous stack midway, and the hub's correctness rests
  // on cross-map invariants (funnelSlots / proxies / rec.tunnel must agree), so
  // continuing could strand a live public funnel. Exit; the host restarts the
  // backend and init() reconciles. Record first, synchronously.
  process.on('uncaughtException', (error) => {
    recordHubError({ kind: 'uncaughtException', action: 'exit', error });
    console.error(`[code-hub] uncaught exception (recorded in ${where()}, exiting):`, error);
    process.exit(1);
  });
}
