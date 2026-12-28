// What an app's state means for what is shown of it, as pure functions of the listing.

import type { ActionError } from '@/hub';
import type { App, AppStatus } from './types';

export const shortSha = (sha: string | null | undefined): string => (sha ? sha.slice(0, 7) : '');
/** The app's process is up and past `starting`: it can be opened, shared and stopped. */
export const isUp = (s: AppStatus): boolean => s === 'ready' || s === 'running' || s === 'unconfirmed';

// "34m ago" style relative label; '' for null/unparseable.
export function relativeTime(iso: string | null | undefined, now: number): string {
  if (!iso) return '';
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  const mo = Math.round(d / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.round(mo / 12)}y ago`;
}

/** Whether the app could be started: its source is there and its manifest is valid. */
export const canStart = (app: Pick<App, 'manifestError' | 'sourceMissing'>): boolean => !app.manifestError && !app.sourceMissing;

export interface Control {
  disabled: boolean;
}
export interface Controls {
  stop: Control | null;
  restart: Control | null;
  /** Only while the app isn't shared. */
  share: Control | null;
}

// The controls beside the main button (`mainAction`); null: not shown.
// Stop and Restart are absent on an always-on app (the host conductor). Share
// waits while the app is starting — it isn't listening yet, so a share would
// hand out a dead link — and while its auto-share is running: the backend runs
// one share operation per app at a time, and the auto-share is about to be it.
export function controlsFor(app: App, busy: boolean): Controls {
  const starting = app.status === 'starting';
  if (!starting && !isUp(app.status)) return { stop: null, restart: null, share: null };
  return {
    stop: app.alwaysOn ? null : { disabled: busy },
    restart: app.alwaysOn ? null : { disabled: busy || app.sourceMissing },
    share: app.tunnel ? null : { disabled: busy || starting || app.autoShareStatus === 'pending' },
  };
}

export type MetaKind = 'branch' | 'alwaysOn' | 'id' | 'sha' | 'edited' | 'sourceMissing';
export interface MetaItem {
  kind: MetaKind;
  text: string;
  title?: string;
}

export function metaItems(app: App, now: number): MetaItem[] {
  const items: MetaItem[] = [];
  if (app.isWorktree && app.branch) items.push({ kind: 'branch', text: app.branch });
  if (app.alwaysOn) items.push({ kind: 'alwaysOn', text: 'always on' });
  if (app.id !== app.name) items.push({ kind: 'id', text: app.id });
  if (app.currentSha) items.push({ kind: 'sha', text: shortSha(app.currentSha) });
  if (app.lastCommitAt) {
    items.push({ kind: 'edited', text: `edited ${relativeTime(app.lastCommitAt, now)}`, title: new Date(app.lastCommitAt).toLocaleString() });
  }
  if (app.sourceMissing) items.push({ kind: 'sourceMissing', text: 'source removed' });
  return items;
}

/** An app's name in full. A worktree usually inherits its project's name, so it is told apart by branch (else id). */
export const appLabel = (app: Pick<App, 'isWorktree' | 'name' | 'branch' | 'id'>): string =>
  (app.isWorktree ? `${app.name} — ${app.branch || app.id}` : app.name);

/** The notice for a live app whose readiness was not confirmed, or null. */
export function readinessNotice(app: Pick<App, 'status' | 'error'>): string | null {
  return app.status === 'unconfirmed' ? `Slow: ${app.error}. It is running and may still work.` : null;
}

/** Why a crashed app ended, apart from the output it left; null for any other. */
export function failure(app: Pick<App, 'status' | 'error'>): { reason: string; log: string | null } | null {
  if (app.status !== 'crashed' || !app.error) return null;
  const [reason, ...log] = app.error.split('\n');
  return { reason, log: log.join('\n').trim() || null };
}

/** Whether an app's action error no longer matters, by a listing newer than it: a refused start of an app that is on its way or up, a refused share of one that opens here. */
export const isMoot = (app: Pick<App, 'status' | 'here'>, error: ActionError): boolean =>
  (error.action === 'start' && (app.status === 'starting' || isUp(app.status)))
  || (error.action === 'share' && (app.here.direct === 'yes' || app.here.link === 'yes' || app.here.link === 'wait'));

/** Whether this device opens the app by a new link that code-hub didn't see answer. */
export const linkUnsure = (app: Pick<App, 'here'>): boolean => app.here.direct === 'no' && app.here.linkUnsure;

/** What Stop must say before it ends a share, or null when the app isn't shared. */
export function stopWarning(app: Pick<App, 'tunnel'>): string | null {
  return app.tunnel ? `This also ends its share: ${app.tunnel.url} stops working for everyone who has it.` : null;
}

export type ListState = 'loading' | 'error' | 'empty' | 'list';

// `loaded`: a listing has arrived at least once. `error`: the latest load failed.
export function listView({ loaded, error, apps }: { loaded: boolean; error: string | null; apps: App[] }): ListState {
  if (!loaded) return error ? 'error' : 'loading';
  return apps.length ? 'list' : 'empty';
}
