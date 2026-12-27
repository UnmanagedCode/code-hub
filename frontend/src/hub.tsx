// App-level UI state and the actions that change it. Every map is keyed by app
// id (worktree lists by project), at this level so it survives refreshes,
// re-sorting and a collapsed worktree list.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { refusal } from '@/lib/appView';
import { applyCredSave, planCredSave, stepRequest, type SaveStep } from '@/lib/shareSave';
import { credDraftFor, pruneDrafts } from '@/lib/shareState';
import type { HubSettingsPatch } from '@/lib/hubSettingsForm';
import type { SettingsPatch } from '@/lib/settingsForm';
import { dropMove, visiblePins, withMove, type PinPlace } from '@/lib/pins';
import { useApps, type AppsFeed } from '@/lib/useApps';
import { useExpandedCards } from '@/lib/useExpandedCards';
import type { CredDraft, ShareKind, ShareState, Tunnel } from '@/lib/types';

/** The control an app's in-flight action belongs to (its button shows the spinner; the pin buttons only dim). */
export type BusyAction = 'start' | 'stop' | 'restart' | 'unshare' | 'save' | 'pin';

/** Why the server refused an app's last action, and which one it was. */
export interface ActionError {
  action: BusyAction;
  text: string;
}

/** A pinned card being moved: by pointer, by keyboard, or dropped and not yet in a listing. */
export type OpenPinMove = PinPlace & { phase: 'drag' | 'keys' | 'saving' };

export interface Hub extends AppsFeed {
  share: Record<string, ShareState>;
  credEdit: Record<string, CredDraft>;
  /** Worktree lists that are open, keyed by project. */
  worktreesOpen: ReadonlySet<string>;
  /** The stored per-app expansion preference, keyed by app id; persisted in localStorage. */
  expandedCards: ReadonlySet<string>;
  busy: Record<string, BusyAction>;
  actionError: Record<string, ActionError>;
  start: (id: string) => Promise<void>;
  stop: (id: string) => Promise<void>;
  restart: (id: string) => Promise<void>;
  pin: (id: string) => Promise<void>;
  unpin: (id: string) => Promise<void>;
  pinMove: OpenPinMove | null;
  /** The pinned cards on screen, in the order to show: the listing's, with the open move on top. */
  pinOrder: string[];
  /** Opens a move, or takes the open one to another place. Nothing is sent. */
  placePin: (id: string, to: number, phase: 'drag' | 'keys') => void;
  /** Ends the open move; the listing's order shows again. */
  cancelPin: () => void;
  /** Drops a pinned card at a place and closes the move once the new listing is in; false when the server refused it. */
  movePin: (id: string, to: number) => Promise<boolean>;
  chooseShare: (id: string) => void;
  /** Opens the picker's Funnel port row (tailscale picked, port not yet). */
  chooseFunnelPort: (id: string) => void;
  cancelShare: (id: string) => void;
  /** `funnelPort` is sent for a tailscale share; without it the server shares on its default port. */
  doShare: (id: string, mode: ShareKind, funnelPort?: number) => Promise<void>;
  unshare: (id: string) => Promise<void>;
  beginEdit: (id: string, shared: Tunnel, kind: ShareKind) => void;
  updateDraft: (id: string, patch: Partial<CredDraft>) => void;
  cancelEdit: (id: string) => void;
  saveEdit: (id: string, shared: Tunnel, kind: ShareKind) => Promise<void>;
  /** PUTs the app's settings, then reloads the listing. Throws to its caller, which shows the error in place. */
  saveSettings: (id: string, body: SettingsPatch) => Promise<void>;
  /** PUTs the hub-wide settings, then reloads the listing. Throws to its caller, like `saveSettings`. */
  saveHubSettings: (body: HubSettingsPatch) => Promise<void>;
  dismissError: (id: string) => void;
  toggleWorktrees: (project: string) => void;
  toggleCard: (id: string) => void;
  expandCard: (id: string) => void;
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

/** `watched`: the app the page is about, when it shows only one (`useApps`). */
export function HubProvider({ watched = null, children }: { watched?: string | null; children: ReactNode }) {
  const feed = useApps(watched);
  const { data, refresh } = feed;
  const [share, setShare] = useState<Record<string, ShareState>>({});
  const [credEdit, setCredEdit] = useState<Record<string, CredDraft>>({});
  const [worktreesOpen, setWorktreesOpen] = useState<ReadonlySet<string>>(new Set());
  const { expandedCards, toggleCard, expandCard } = useExpandedCards(data?.apps.map((a) => a.id) ?? []);
  const [busy, setBusy] = useState<Record<string, BusyAction>>({});
  const [actionError, setActionError] = useState<Record<string, ActionError>>({});
  const [pinMove, setPinMove] = useState<OpenPinMove | null>(null);
  const storedPins = useMemo(() => (data ? visiblePins(data.apps, data.pins) : []), [data]);
  // Another tab was first, and the app came up after all.
  const moot = data?.apps.filter((a) => actionError[a.id] && !refusal(a, actionError[a.id])) ?? [];
  if (moot.length) setActionError(moot.reduce((m, a) => omit(m, a.id), actionError));
  // The moved card was unpinned, or left the listing.
  if (pinMove && !storedPins.includes(pinMove.id)) setPinMove(null);
  // The stored order as of the last render, for a drop to start from.
  const storedPinsRef = useRef(storedPins);
  storedPinsRef.current = storedPins;
  // The share state and drafts as of the last render, for Save to start from.
  const shareRef = useRef(share);
  shareRef.current = share;
  const credEditRef = useRef(credEdit);
  credEditRef.current = credEdit;

  useEffect(() => {
    if (!data) return;
    setCredEdit((drafts) => {
      const next = { ...drafts };
      pruneDrafts(next, data.apps);
      return Object.keys(next).length === Object.keys(drafts).length ? drafts : next;
    });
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

  // A failure shows inline on the app's card until its next action or a dismiss.
  // The card stays busy until the post-action listing is in: clearing it sooner
  // re-enables controls drawn from the pre-action listing (a second Stop on a
  // stopped app).
  const action = useCallback(async (id: string, kind: BusyAction, run: () => Promise<void>) => {
    setBusy((m) => ({ ...m, [id]: kind }));
    setActionError((m) => omit(m, id));
    try {
      await run();
    } catch (e) {
      setActionError((m) => ({ ...m, [id]: { action: kind, text: message(e) } }));
    } finally {
      await refresh();
      setBusy((m) => omit(m, id));
    }
  }, [refresh]);

  const actions = useMemo(() => ({
    start: (id: string) => action(id, 'start', async () => {
      await api(appPath(id, 'start'), json('POST'));
    }),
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
      // A listing without the card has ended this move already, and another may be open.
      setPinMove((m) => (m?.id === id && m.phase === 'saving' ? null : m));
      return made;
    },
    chooseShare: (id: string) => setShareFor(id, { choosing: true }),
    chooseFunnelPort: (id: string) => setShareFor(id, { choosing: true, funnel: true }),
    cancelShare: (id: string) => setShareFor(id, undefined),
    doShare: async (id: string, mode: ShareKind, funnelPort?: number) => {
      setShareFor(id, 'loading');
      try {
        setShareFor(id, await api<Tunnel>(appPath(id, 'share'), json('POST', { mode, ...(funnelPort ? { funnelPort } : {}) })));
        expandCard(id);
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
    saveSettings: async (id: string, body: SettingsPatch) => {
      await api(appPath(id, 'settings'), json('PUT', body));
      await refresh();
    },
    saveHubSettings: async (body: HubSettingsPatch) => {
      await api('api/hub-settings', json('PUT', body));
      await refresh();
    },
    dismissError: (id: string) => setActionError((m) => omit(m, id)),
    toggleWorktrees: (project: string) => setWorktreesOpen((s) => {
      const next = new Set(s);
      if (!next.delete(project)) next.add(project);
      return next;
    }),
  }), [action, clearShare, expandCard, refresh, setShareFor]);

  const pinOrder = pinMove ? withMove(storedPins, pinMove) : storedPins;
  const hub: Hub = { ...feed, share, credEdit, worktreesOpen, expandedCards, busy, actionError, pinMove, pinOrder, toggleCard, expandCard, ...actions };
  return <HubContext.Provider value={hub}>{children}</HubContext.Provider>;
}
