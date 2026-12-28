// App-level UI state and the actions that change it. Every map is keyed by app id, at this level so it survives
// refreshes and going from the list to an app's page and back.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '@/lib/api';
import { isMoot, isUp } from '@/lib/appView';
import { applyCredSave, planCredSave, stepRequest, type SaveStep } from '@/lib/shareSave';
import { credDraftFor, pruneDrafts } from '@/lib/shareState';
import type { HubSettingsPatch } from '@/lib/hubSettingsForm';
import { settingsDraftFor, settingsPatch, type SettingsDraft } from '@/lib/settingsForm';
import { dropMove, visiblePins, withMove, type PinPlace } from '@/lib/pins';
import { reachesBridge, useBridgeChecked } from '@/lib/bridgeCheck';
import type { PaneName } from '@/lib/pane';
import { onTap, type Question } from '@/lib/shareQuestion';
import { useApps, type AppsFeed } from '@/lib/useApps';
import type { App, AppLog, CredDraft, LogState, ShareKind, ShareState, Tunnel } from '@/lib/types';

/** The control an app's in-flight action belongs to (its button shows the spinner; the pin controls only dim). */
export type BusyAction = 'start' | 'stop' | 'restart' | 'share' | 'unshare' | 'save' | 'pin';

/** Why the server refused an app's last action, and which one it was. */
export interface ActionError {
  action: BusyAction;
  text: string;
}

/** A pinned app being moved: by pointer, by keyboard, or dropped and not yet in a listing. */
export type OpenPinMove = PinPlace & { phase: 'drag' | 'keys' | 'saving' };

/** An app's settings being edited: what is typed, the stored ones that it started from, whether it is being saved, and why the last save was refused. */
export interface SettingsEdit {
  from: App['settings'];
  draft: SettingsDraft;
  saving: boolean;
  error: string | null;
}

export interface Hub extends AppsFeed {
  share: Record<string, ShareState>;
  credEdit: Record<string, CredDraft>;
  /** The route whose link and QR code an app's share shows, by its key (`PanelLink`). */
  shareRoute: Record<string, string>;
  chooseShareRoute: (id: string, key: string) => void;
  /** The apps whose page shows the direct links of its several links. */
  directLinks: Record<string, true>;
  toggleDirectLinks: (id: string) => void;
  /** The logs asked for on the apps' pages. */
  logs: Record<string, LogState>;
  /** Loads the end of an app's log, once: nothing follows it. */
  loadLog: (id: string) => Promise<void>;
  /** Changes when the list's order is to be worked out anew. */
  orderKey: number;
  /** Loads the listing and then, if one arrived, has the list's order worked out anew. */
  reload: () => Promise<void>;
  busy: Record<string, BusyAction>;
  /** The loads sent by the time an app's last start or stop from this page was answered: the first listing from a later one decides its section. None while one is on its way. */
  acted: Record<string, number>;
  actionError: Record<string, ActionError>;
  start: (id: string) => Promise<void>;
  /** The main button's Start or Share: starts the app, makes it openable on this device, or asks how to share it. `pane`: where the button is, here and below. */
  press: (id: string, pane: PaneName | null) => Promise<void>;
  /** The question on screen, if any. */
  question: Question | null;
  ask: (id: string, about: Question['about'], pane: PaneName | null) => void;
  closeQuestion: () => void;
  /** Shares the app this way, starting it first when it is down; the project remembers it. `ends`: the URL of the app's link that the question said this ends. */
  choose: (id: string, mode: ShareKind, ends: string | null, pane: PaneName | null) => Promise<void>;
  /** Sets how the project's other devices open it; null: ask. Throws to its caller, which shows the error in place. */
  setOpenVia: (id: string, mode: ShareKind | null) => Promise<void>;
  stop: (id: string) => Promise<void>;
  restart: (id: string) => Promise<void>;
  pin: (id: string) => Promise<void>;
  unpin: (id: string) => Promise<void>;
  pinMove: OpenPinMove | null;
  /** The pinned apps on screen, in the order to show: the listing's, with the open move on top. */
  pinOrder: string[];
  /** Opens a move, or takes the open one to another place. Nothing is sent. */
  placePin: (id: string, to: number, phase: 'drag' | 'keys') => void;
  /** Ends the open move; the listing's order shows again. */
  cancelPin: () => void;
  /** Drops a pinned app at a place and closes the move once the new listing is in; false when the server refused it. */
  movePin: (id: string, to: number) => Promise<boolean>;
  /** Unfolds the Funnel ports to share on, or folds them. */
  toggleFunnelPorts: (id: string) => void;
  /** `funnelPort` is sent for a tailscale share; without it the server shares on its default port. */
  doShare: (id: string, mode: ShareKind, funnelPort?: number) => Promise<void>;
  unshare: (id: string) => Promise<void>;
  beginEdit: (id: string, shared: Tunnel, kind: ShareKind) => void;
  updateDraft: (id: string, patch: Partial<CredDraft>) => void;
  cancelEdit: (id: string) => void;
  saveEdit: (id: string, shared: Tunnel, kind: ShareKind) => Promise<void>;
  /** The open settings forms. */
  settingsEdit: Record<string, SettingsEdit>;
  /** Opens an app's settings form, seeded with what is stored now. */
  editSettings: (id: string) => void;
  updateSettings: (id: string, patch: Partial<SettingsDraft>) => void;
  cancelSettings: (id: string) => void;
  /** PUTs what the draft changed, reloads the listing and closes the form; a refused save keeps it open. */
  saveSettings: (id: string) => Promise<void>;
  /** PUTs the hub-wide settings, then reloads the listing. Throws to its caller, like `setOpenVia`. */
  saveHubSettings: (body: HubSettingsPatch) => Promise<void>;
  dismissError: (id: string) => void;
}

const HubContext = createContext<Hub | null>(null);

export function useHub(): Hub {
  const hub = useContext(HubContext);
  if (!hub) throw new Error('useHub outside HubProvider');
  return hub;
}

const omit = <T,>(m: Record<string, T>, id: string): Record<string, T> => {
  if (!(id in m)) return m;
  const next = { ...m };
  delete next[id];
  return next;
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const json = (method: string, body?: unknown): RequestInit =>
  body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
const appPath = (id: string, suffix: string) => `api/apps/${encodeURIComponent(id)}/${suffix}`;

/** `watched`: the app of a direct link's page (`useApps`). */
export function HubProvider({ watched = null, children }: { watched?: string | null; children: ReactNode }) {
  const feed = useApps(watched);
  const { refresh, loaded, loads } = feed;
  const data = useBridgeChecked(feed.data);
  const dataRef = useRef(data);
  dataRef.current = data;
  const [question, setQuestion] = useState<Question | null>(null);
  const [share, setShare] = useState<Record<string, ShareState>>({});
  const [credEdit, setCredEdit] = useState<Record<string, CredDraft>>({});
  const [shareRoute, setShareRoute] = useState<Record<string, string>>({});
  const [settingsEdit, setSettingsEdit] = useState<Record<string, SettingsEdit>>({});
  const [directLinks, setDirectLinks] = useState<Record<string, true>>({});
  const [logs, setLogs] = useState<Record<string, LogState>>({});
  const [orderKey, setOrderKey] = useState(0);
  // Set by a pin action: the first load after this many sorts the list, whichever brings a listing.
  const [sortAfter, setSortAfter] = useState<number | null>(null);
  const [busy, setBusy] = useState<Record<string, BusyAction>>({});
  const [acted, setActed] = useState<Record<string, number>>({});
  // `after`: the loads sent by then, which tell nothing about it.
  const [actionError, setActionError] = useState<Record<string, ActionError & { after: number }>>({});
  const [pinMove, setPinMove] = useState<OpenPinMove | null>(null);
  const storedPins = useMemo(() => (data ? visiblePins(data.apps, data.pins) : []), [data]);
  if (sortAfter !== null && loaded > sortAfter) {
    setSortAfter(null);
    setOrderKey((k) => k + 1);
  }
  // Another tab was first, and the app came up after all.
  const moot = data?.apps.filter((a) => actionError[a.id] && loaded > actionError[a.id].after && isMoot(a, actionError[a.id])) ?? [];
  if (moot.length) setActionError(moot.reduce((m, a) => omit(m, a.id), actionError));
  // The moved app was unpinned, or left the listing.
  if (pinMove && !storedPins.includes(pinMove.id)) setPinMove(null);
  if (question && data && !data.apps.some((a) => a.id === question.id)) setQuestion(null);
  // The stored order as of the last render, for a drop to start from.
  const storedPinsRef = useRef(storedPins);
  storedPinsRef.current = storedPins;
  // The share state and drafts as of the last render, for Save to start from.
  const shareRef = useRef(share);
  shareRef.current = share;
  const credEditRef = useRef(credEdit);
  credEditRef.current = credEdit;
  const settingsEditRef = useRef(settingsEdit);
  settingsEditRef.current = settingsEdit;

  useEffect(() => {
    if (!data) return;
    const pruned = <T,>(drafts: Record<string, T>) => {
      const next = { ...drafts };
      pruneDrafts(next, data.apps);
      return Object.keys(next).length === Object.keys(drafts).length ? drafts : next;
    };
    setCredEdit(pruned);
    setShareRoute(pruned);
    setDirectLinks(pruned);
    setLogs(pruned);
    setSettingsEdit(pruned);
  }, [data]);

  // A share response stands in for the listing only until the listing has the
  // share. Dropped then, so it can't bring the share back once a later listing
  // lacks it (unshared elsewhere, a hub restart). `share` is a dependency: a
  // response can land while the listing already has the app's share.
  useEffect(() => {
    if (!data) return;
    const listed = data.apps.filter((a) => a.tunnel).map((a) => a.id);
    setShare((m) => listed.reduce((next, id) => {
      const s = next[id];
      return typeof s === 'object' && 'url' in s ? omit(next, id) : next;
    }, m));
  }, [data, share]);

  const setShareFor = useCallback((id: string, s: ShareState | undefined) => {
    setShare((m) => (s === undefined ? omit(m, id) : { ...m, [id]: s }));
  }, []);
  const clearShare = useCallback((id: string) => {
    setShare((m) => omit(m, id));
    setCredEdit((m) => omit(m, id));
  }, []);

  // A failure shows until the app's next action or a dismiss.
  // The app stays busy until the post-action listing is in: clearing it sooner
  // re-enables controls drawn from the pre-action listing (a second Stop on a
  // stopped app).
  const action = useCallback(async (id: string, kind: BusyAction, run: () => Promise<void>) => {
    setBusy((m) => ({ ...m, [id]: kind }));
    setActed((m) => omit(m, id));
    setActionError((m) => omit(m, id));
    try {
      await run();
    } catch (e) {
      const error = { action: kind, text: message(e), after: loads() };
      setActionError((m) => ({ ...m, [id]: error }));
    } finally {
      if (kind === 'pin') setSortAfter(loads());
      if (kind === 'start' || kind === 'stop') {
        const after = loads();
        setActed((m) => ({ ...m, [id]: after }));
      }
      await refresh();
      setBusy((m) => omit(m, id));
    }
  }, [loads, refresh]);

  const reload = useCallback(async () => {
    if (await refresh()) setOrderKey((k) => k + 1);
  }, [refresh]);

  const start = useCallback((id: string) => action(id, 'start', async () => {
    await api(appPath(id, 'start'), json('POST'));
  }), [action]);
  // One request, so that a phone that goes to sleep leaves nothing half done.
  const reach = useCallback(async (id: string, pane: PaneName | null, choice?: { mode: ShareKind; ends: string | null }) => {
    const app = dataRef.current?.apps.find((a) => a.id === id);
    let asks: Question | null = null;
    await action(id, app && isUp(app.status) ? 'share' : 'start', async () => {
      try {
        await api(appPath(id, 'reach'), json('POST', choice ?? {}));
        setShareFor(id, undefined);
      } catch (e) {
        if (!(e instanceof ApiError && e.code === 'ASK')) throw e;
        asks = { id, about: 'now', reason: e.message, pane };
      }
    });
    // By the listing that came since, which may show what stood in the way.
    if (asks) setQuestion(asks);
  }, [action, setShareFor]);
  const press = useCallback(async (id: string, pane: PaneName | null) => {
    const find = () => dataRef.current?.apps.find((a) => a.id === id);
    let app = find();
    const check = dataRef.current?.bridgeCheckUrl;
    if (app?.here.direct === 'check' && check) {
      setBusy((m) => ({ ...m, [id]: 'start' }));
      const direct = await reachesBridge(check) ? 'yes' : 'no';
      setBusy((m) => omit(m, id));
      app = find();
      if (app) app = { ...app, here: { ...app.here, direct } };
    }
    if (!app) return;
    const tap = onTap(app, dataRef.current!.funnelPorts);
    if (tap === 'ask') setQuestion({ id, about: 'now', pane });
    else await (tap === 'start' ? start(id) : reach(id, pane));
  }, [start, reach]);

  const actions = useMemo(() => ({
    start,
    press,
    ask: (id: string, about: Question['about'], pane: PaneName | null) => setQuestion({ id, about, pane }),
    closeQuestion: () => setQuestion(null),
    choose: (id: string, mode: ShareKind, ends: string | null, pane: PaneName | null) => reach(id, pane, { mode, ends }),
    setOpenVia: async (id: string, mode: ShareKind | null) => {
      await api(appPath(id, 'open-via'), json('PUT', { mode }));
      await refresh();
    },
    // Stop ends any share server-side; clear it here too, or the panel would keep
    // showing the defunct URL until a re-share overwrites it.
    stop: (id: string) => action(id, 'stop', async () => {
      await api(appPath(id, 'stop'), json('POST'));
      clearShare(id);
    }),
    restart: (id: string) => action(id, 'restart', async () => {
      await api(appPath(id, 'restart'), json('POST'));
      // The share is kept, or gone if it was still coming up: the listing decides, not a held reply.
      setShareFor(id, undefined);
    }),
    pin: (id: string) => action(id, 'pin', async () => {
      await api(appPath(id, 'pin'), json('PUT'));
    }),
    unpin: (id: string) => action(id, 'pin', async () => {
      await api(appPath(id, 'pin'), json('DELETE'));
    }),
    placePin: (id: string, to: number, phase: 'drag' | 'keys') => setPinMove({ id, to, phase }),
    cancelPin: () => setPinMove(null),
    movePin: async (id: string, to: number) => {
      const move = dropMove(storedPinsRef.current, { id, to });
      if (!move) {
        setPinMove(null);
        return true;
      }
      setPinMove({ id, to, phase: 'saving' });
      let made = false;
      await action(id, 'pin', async () => {
        await api(appPath(id, 'pin/move'), json('POST', move));
        made = true;
      });
      // A listing without the app has ended this move already, and another may be open.
      setPinMove((m) => (m?.id === id && m.phase === 'saving' ? null : m));
      return made;
    },
    toggleFunnelPorts: (id: string) => {
      const s = shareRef.current[id];
      setShareFor(id, typeof s === 'object' && 'funnel' in s ? undefined : { funnel: true });
    },
    chooseShareRoute: (id: string, key: string) => setShareRoute((m) => ({ ...m, [id]: key })),
    toggleDirectLinks: (id: string) => setDirectLinks((m) => (m[id] ? omit(m, id) : { ...m, [id]: true })),
    doShare: async (id: string, mode: ShareKind, funnelPort?: number) => {
      setShareFor(id, 'loading');
      try {
        setShareFor(id, await api<Tunnel>(appPath(id, 'share'), json('POST', { mode, ...(funnelPort ? { funnelPort } : {}) })));
      } catch (e) {
        setShareFor(id, { error: message(e) });
      }
      await refresh();
    },
    unshare: (id: string) => action(id, 'unshare', async () => {
      await api(appPath(id, 'share'), json('DELETE'));
      clearShare(id);
    }),
    beginEdit: (id: string, shared: Tunnel, kind: ShareKind) => setCredEdit((m) => ({ ...m, [id]: credDraftFor(shared, kind) })),
    updateDraft: (id: string, patch: Partial<CredDraft>) =>
      setCredEdit((m) => (m[id] ? { ...m, [id]: { ...m[id], ...patch } } : m)),
    cancelEdit: (id: string) => setCredEdit((m) => omit(m, id)),
    saveEdit: (id: string, shared: Tunnel, kind: ShareKind) => action(id, 'save', async () => {
      const draft = credEditRef.current[id];
      if (!draft) return;
      const call = (step: SaveStep) => {
        const req = stepRequest(id, step);
        return api(req.path, json(req.method, req.body));
      };
      const result = await applyCredSave(planCredSave(draft, shared, kind), call, shareRef.current[id]);
      setShareFor(id, result.share);
      if (result.error) throw result.error;
      setCredEdit((m) => omit(m, id));
    }),
    loadLog: async (id: string) => {
      setLogs((m) => ({ ...m, [id]: { loading: true, log: m[id]?.log ?? null, error: null } }));
      // An app that left the listing meanwhile stays forgotten.
      const done = (over: Partial<LogState>) => setLogs((m) => (m[id] ? { ...m, [id]: { ...m[id], loading: false, ...over } } : m));
      try {
        done({ log: await api<AppLog>(appPath(id, 'log'), { cache: 'no-store' }) });
      } catch (e) {
        done({ error: message(e) });
      }
    },
    editSettings: (id: string) => {
      const app = dataRef.current?.apps.find((a) => a.id === id);
      if (app) setSettingsEdit((m) => ({ ...m, [id]: { draft: settingsDraftFor(app), from: app.settings, saving: false, error: null } }));
    },
    updateSettings: (id: string, patch: Partial<SettingsDraft>) =>
      setSettingsEdit((m) => (m[id] ? { ...m, [id]: { ...m[id], draft: { ...m[id].draft, ...patch } } } : m)),
    cancelSettings: (id: string) => setSettingsEdit((m) => omit(m, id)),
    saveSettings: async (id: string) => {
      const app = dataRef.current?.apps.find((a) => a.id === id);
      const edit = settingsEditRef.current[id];
      if (!app || !edit || edit.saving) return;
      const now = (over: Partial<SettingsEdit>) => setSettingsEdit((m) => (m[id] ? { ...m, [id]: { ...m[id], ...over } } : m));
      // Against what the form was filled with: a field that another device has changed since, and that nobody touched here, is not sent back. Whether there is a password to forget is as it is now.
      const body = settingsPatch(edit.draft, { ...app, settings: { ...edit.from, hasPassword: app.settings.hasPassword } });
      if (body) {
        now({ saving: true, error: null });
        try {
          await api(appPath(id, 'settings'), json('PUT', body));
        } catch (e) {
          now({ saving: false, error: message(e) });
          return;
        }
        await refresh();
      }
      setSettingsEdit((m) => omit(m, id));
    },
    saveHubSettings: async (body: HubSettingsPatch) => {
      await api('api/hub-settings', json('PUT', body));
      await refresh();
    },
    dismissError: (id: string) => setActionError((m) => omit(m, id)),
  }), [action, clearShare, press, reach, refresh, setShareFor, start]);

  const pinOrder = pinMove ? withMove(storedPins, pinMove) : storedPins;
  const hub: Hub = { ...feed, data, question, share, credEdit, shareRoute, directLinks, logs, settingsEdit, orderKey, reload, busy, acted, actionError, pinMove, pinOrder, ...actions };
  return <HubContext.Provider value={hub}>{children}</HubContext.Provider>;
}
