import express from 'express';
import * as appManager from './appManager.js';
import * as hostRelay from './hostRelay.js';
import { relaySetup } from './relaySetup.js';
import * as mcp from './mcp.js';
import { pageHostOf } from './access.js';
import { refuseForeignWrites } from './requestOrigin.js';

// Thin HTTP layer over appManager. Error convention matches code-conductor:
// a thrown error with an optional `statusCode` becomes `{ error }`, plus `code`
// for the one the page acts on.
export function buildRoutes() {
  const r = express.Router();
  r.use(refuseForeignWrites);
  r.use(express.json({ limit: '256kb' }));

  const wrap = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { res.status(e.statusCode || 500).json({ error: e.message, ...(e.code === appManager.ASK && { code: e.code }) }); }
  };

  r.get('/health', wrap(() => ({ ok: true })));

  r.get('/apps', wrap((req) => appManager.list({ pageHost: pageHostOf(req.headers.host) })));
  r.post('/apps/:id/start', wrap((req) => appManager.start(req.params.id)));
  r.post('/apps/:id/reach', wrap((req) => appManager.reach(req.params.id, req.body, { pageHost: pageHostOf(req.headers.host) })));
  r.put('/apps/:id/open-via', wrap((req) => appManager.setOpenVia(req.params.id, req.body)));
  r.post('/apps/:id/stop', wrap((req) => appManager.stop(req.params.id)));
  r.post('/apps/:id/restart', wrap((req) => appManager.restart(req.params.id)));
  r.post('/apps/:id/share', wrap((req) => appManager.share(req.params.id, { mode: req.body?.mode, auth: req.body?.auth, tls: req.body?.tls, funnelPort: req.body?.funnelPort })));
  r.patch('/apps/:id/share/credentials', wrap((req) => appManager.updateShareCredentials(req.params.id, req.body)));
  r.patch('/apps/:id/share/auth', wrap((req) => appManager.setShareAuth(req.params.id, req.body?.enabled)));
  r.get('/apps/:id/settings', wrap((req) => appManager.getAppSettings(req.params.id)));
  r.put('/apps/:id/settings', wrap((req) => appManager.setAppSettings(req.params.id, req.body)));
  r.delete('/apps/:id/settings', wrap((req) => appManager.clearAppSettings(req.params.id)));
  r.get('/apps/:id/settled', wrap((req) => appManager.awaitSettled(req.params.id, { until: req.query.until })));
  r.get('/apps/:id/log', wrap((req) => appManager.readLog(req.params.id)));
  r.delete('/apps/:id/share', wrap((req) => appManager.unshare(req.params.id)));
  r.put('/apps/:id/pin', wrap((req) => appManager.pinApp(req.params.id)));
  r.delete('/apps/:id/pin', wrap((req) => appManager.unpinApp(req.params.id)));
  r.post('/apps/:id/pin/move', wrap((req) => appManager.movePin(req.params.id, req.body)));
  r.get('/relay', wrap(async () => ({ ...hostRelay.status(), setup: await relaySetup() })));
  r.put('/hub-settings', wrap((req) => appManager.setHubSettings(req.body)));

  // MCP tool-call bridge for code-conductor: unlike wrap()'s statusCode
  // convention, tool-level outcomes (unknown tool, bad args, already-running)
  // are normal MCP results, not transport failures -- see docs/protocol.md.
  r.post('/mcp', async (req, res) => {
    const { status, body } = await mcp.handle(req.body);
    res.status(status).json(body);
  });

  // Malformed JSON body -> 400 {error}, not Express's default HTML page.
  r.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({ error: 'invalid request body' });
    }
    next(err);
  });

  return r;
}
