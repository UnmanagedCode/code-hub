// The app list's and cards' decisions, as pure functions of the listing.

import type { ActionError } from '@/hub';
import { visiblePins } from './pins';
import type { App, AppStatus, SortKey } from './types';

export const shortSha = (sha: string | null | undefined): string => (sha ? sha.slice(0, 7) : '');
/** The app's process is up and past `starting`: it can be opened, shared and stopped. */
export const isUp = (s: AppStatus): boolean => s === 'ready' || s === 'running' || s === 'unconfirmed';

export function statusWord(s: AppStatus): string {
  if (s === 'unconfirmed') return 'slow';
  return s === 'ready' ? 'running' : s;
}

export type StatusTone = 'success' | 'warning' | 'destructive' | 'muted';
export function statusTone(s: AppStatus): StatusTone {
  if (s === 'running' || s === 'ready') return 'success';
  if (s === 'starting' || s === 'unconfirmed') return 'warning';
  if (s === 'crashed') return 'destructive';
  return 'muted';
}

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

function statusRank(s: AppStatus): number {
  if (isUp(s)) return 0;
  if (s === 'starting') return 1;
  if (s === 'crashed') return 2;
  return 3;
}

const byName = (a: App, b: App) => (a.name || a.id).localeCompare(b.name || b.id);

export function sortApps(apps: App[], sort: SortKey): App[] {
  const list = [...apps];
  if (sort === 'name') list.sort(byName);
  else if (sort === 'status') list.sort((a, b) => statusRank(a.status) - statusRank(b.status) || byName(a, b));
  else list.sort((a, b) => {
    const ta = a.lastCommitAt ? Date.parse(a.lastCommitAt) : -Infinity;
    const tb = b.lastCommitAt ? Date.parse(b.lastCommitAt) : -Infinity;
    return tb - ta || byName(a, b);
  });
  return list;
}

// The always-on host conductor's card leads the list under every sort, then the pinned cards in pin order; the
// rest keep their sorted order.
function placeFirst(sorted: App[], pinned: string[]): App[] {
  return [
    ...sorted.filter((a) => a.alwaysOn),
    ...pinned.flatMap((id) => sorted.filter((a) => a.id === id)),
    ...sorted.filter((a) => !a.alwaysOn && !pinned.includes(a.id)),
  ];
}

export type AppGroup =
  | { kind: 'app'; app: App; worktrees: App[] }
  /** Worktrees whose main checkout isn't in the listing (no manifest source, not discovered). */
  | { kind: 'orphan'; project: string; worktrees: App[] };

// Worktrees nest under their parent project rather than showing as top-level
// cards. The sort applies to the top-level (main) cards only, below the
// always-on host's group and the pinned ones; orphan groups follow every main.
export function groupApps(apps: App[], sort: SortKey, pins: string[]): AppGroup[] {
  const byProject = new Map<string, App[]>();
  for (const w of apps) {
    if (!w.isWorktree) continue;
    if (!byProject.has(w.project)) byProject.set(w.project, []);
    byProject.get(w.project)!.push(w);
  }
  for (const list of byProject.values()) list.sort((a, b) => (a.branch || a.id).localeCompare(b.branch || b.id));
  const groups: AppGroup[] = [];
  const seen = new Set<string>();
  for (const app of placeFirst(sortApps(apps.filter((a) => !a.isWorktree), sort), visiblePins(apps, pins))) {
    seen.add(app.project);
    groups.push({ kind: 'app', app, worktrees: byProject.get(app.project) ?? [] });
  }
  for (const [project, worktrees] of byProject) if (!seen.has(project)) groups.push({ kind: 'orphan', project, worktrees });
  return groups;
}

/** Whether the app could be started: its source is there and its manifest is valid. */
export const canStart = (app: Pick<App, 'manifestError' | 'sourceMissing'>): boolean => !app.manifestError && !app.sourceMissing;

export interface Control {
  disabled: boolean;
}
export interface Controls {
  stop: Control | null;
  restart: Control | null;
  share: (Control & { label: 'Share' | 'Shared' }) | null;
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
    share: {
      label: app.tunnel ? 'Shared' : 'Share',
      disabled: busy || !!app.tunnel || starting || app.autoShareStatus === 'pending',
    },
  };
}

export interface RouteRow {
  /** Shown only when the app has several routes. */
  name: string | null;
  path: string;
  primary: string | null;
  /** The route's further URLs (LAN addresses). */
  rest: string[];
}

export function routeRows(app: App): RouteRow[] | null {
  if (!isUp(app.status) || !app.routes?.length) return null;
  const single = app.routes.length === 1;
  return app.routes.map((r) => {
    const [primary = null, ...rest] = r.urls;
    return { name: single ? null : r.name, path: r.path, primary, rest };
  });
}

export interface OpenAction {
  key: string;
  label: string;
  url: string;
}

/** An Open button per route after the first, which is the main button's; only for those with a primary URL. */
export function openActions(app: App): OpenAction[] {
  return (routeRows(app) ?? []).slice(1).flatMap((r) => (r.primary
    ? [{ key: `${r.name}\u0000${r.path}`, label: `Open ${r.name}`, url: r.primary }]
    : []));
}

export type MetaKind = 'branch' | 'alwaysOn' | 'id' | 'sha' | 'outdated' | 'edited' | 'sourceMissing';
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
  if (app.outOfDate) items.push({ kind: 'outdated', text: 'outdated' });
  if (app.lastCommitAt) {
    items.push({ kind: 'edited', text: `edited ${relativeTime(app.lastCommitAt, now)}`, title: new Date(app.lastCommitAt).toLocaleString() });
  }
  if (app.sourceMissing) items.push({ kind: 'sourceMissing', text: 'source removed' });
  return items;
}

/** A card's accessible name. A worktree usually inherits its project's name, so it is told apart by branch (else id). */
export const appLabel = (app: Pick<App, 'isWorktree' | 'name' | 'branch' | 'id'>): string =>
  (app.isWorktree ? `${app.name} — ${app.branch || app.id}` : app.name);

/** The card's notice for a failed boot auto-start, or null. */
export function autoStartNotice(app: Pick<App, 'autoStartError'>): string | null {
  return app.autoStartError ? `Auto-start failed: ${app.autoStartError}` : null;
}

/** The notice for a live app whose readiness was not confirmed, or null. */
export function readinessNotice(app: Pick<App, 'status' | 'error'>): string | null {
  return app.status === 'unconfirmed' ? `Slow: ${app.error}. It is running and may still work.` : null;
}

/** The card's error text. An unconfirmed app's `error` is its reason, which the notice already says. */
export function errorText(app: Pick<App, 'status' | 'error' | 'manifestError'>): string | null {
  return app.status === 'unconfirmed' ? app.manifestError : app.error;
}

/** Why a crashed app ended, apart from the output it left; null for any other. */
export function failure(app: Pick<App, 'status' | 'error'>): { reason: string; log: string | null } | null {
  if (app.status !== 'crashed' || !app.error) return null;
  const [reason, ...log] = app.error.split('\n');
  return { reason, log: log.join('\n').trim() || null };
}

/** The app's action error while it still matters: a refused start of an app that is on its way or up doesn't. */
export function refusal(app: Pick<App, 'status'>, error: ActionError | undefined): ActionError | null {
  return !error || (error.action === 'start' && (app.status === 'starting' || isUp(app.status))) ? null : error;
}

/** What Stop must say before it ends a share, or null when the app isn't shared. */
export function stopWarning(app: Pick<App, 'tunnel'>): string | null {
  return app.tunnel ? `This also ends its share: ${app.tunnel.url} stops working for everyone who has it.` : null;
}

export type ListState = 'loading' | 'error' | 'empty' | 'list';

// `loaded`: a listing has arrived at least once. `error`: the latest load failed.
export function listView({ loaded, error, apps }: { loaded: boolean; error: string | null; apps: App[] }): { state: ListState; stale: boolean } {
  if (!loaded) return { state: error ? 'error' : 'loading', stale: false };
  return { state: apps.length ? 'list' : 'empty', stale: !!error };
}
