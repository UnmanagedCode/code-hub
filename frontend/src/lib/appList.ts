// The app list's decisions as pure functions: which apps are listed, in which section and order, and what a row says.

import type { ActionError, BusyAction } from '@/hub';
import { appLabel, canStart, failure, isUp, linkUnsure, relativeTime } from './appView';
import { visiblePins } from './pins';
import type { App, Route } from './types';

export type SectionId = 'session' | 'pinned' | 'running' | 'rest' | 'found';
/** Section ids in list order. `found` stands alone. */
const ORDER: SectionId[] = ['session', 'pinned', 'running', 'rest', 'found'];

/** A section and the ids of its apps, as they are on screen. */
export interface Section {
  id: SectionId;
  ids: string[];
}
export type Plan = Section[];

export type Errors = Record<string, ActionError>;
export type RowState = 'failed' | 'slow' | 'starting' | 'running' | 'stopped';

const firstLine = (text: string) => text.split('\n')[0];

/** Why the app is down when it shouldn't be: null while it is up or starting, and when it was simply stopped. */
function whyDown(app: App, error: ActionError | undefined): string | null {
  if (app.status === 'starting' || isUp(app.status)) return null;
  if (app.sourceMissing) return 'its source was removed';
  // The app's own path would fill a row that has room for a few words.
  if (app.manifestError) return firstLine(app.manifestError).replace(`${app.path}/`, '');
  if (error?.action === 'start' || error?.action === 'restart') return firstLine(error.text);
  if (app.status === 'crashed') return failure(app)?.reason ?? '';
  return app.autoStartError && firstLine(app.autoStartError);
}

function rowState(app: App, error: ActionError | undefined): RowState {
  if (whyDown(app, error) !== null) return 'failed';
  if (app.status === 'unconfirmed') return 'slow';
  if (app.status === 'starting') return 'starting';
  return isUp(app.status) ? 'running' : 'stopped';
}

const edited = (app: App) => (app.lastCommitAt ? Date.parse(app.lastCommitAt) : -Infinity);
/** Newest edit first, without a date last; the name breaks ties. */
const byEdit = (a: App, b: App) => (edited(a) === edited(b) ? 0 : edited(b) - edited(a)) || appLabel(a).localeCompare(appLabel(b));

const RANK: Record<RowState, number> = { failed: 0, slow: 1, starting: 2, running: 3, stopped: 4 };

/** What a search looks for; '' for none. */
const wanted = (find: string) => find.trim().toLowerCase();
const has = (text: string, want: string) => text.toLowerCase().includes(want);

/** The app's links whose name a search matches. */
export function linkHits(app: Pick<App, 'routes'>, find: string): Route[] {
  const want = wanted(find);
  return want ? app.routes.filter((r) => has(r.name, want)) : [];
}

/**
 * The list worked out from nothing but the listing, the search text, the refused starts and `session`, the app id of the
 * open session's worktree. That one is on top whatever its state; any other id there changes nothing.
 */
export function planList(apps: App[], pins: string[], find: string, errors: Errors, session: string | null = null): Plan {
  const pinned = visiblePins(apps, pins);
  const top = apps.filter((a) => a.isWorktree && a.id === session).map((a) => a.id);
  const others = apps.filter((a) => !pinned.includes(a.id) && !top.includes(a.id));
  // A broken manifest or a removed source is no event: such an app has its place among the rest.
  const live = others.filter((a) => a.status !== 'stopped' || errors[a.id]?.action === 'start' || errors[a.id]?.action === 'restart' || a.autoStartError);
  const rank = (a: App) => (a.alwaysOn ? 9 : RANK[rowState(a, errors[a.id])]);
  const mains = new Set(apps.filter((a) => !a.isWorktree).map((a) => a.project));
  const down = others.filter((a) => !live.includes(a)).sort(byEdit);
  const listed = (a: App) => !a.isWorktree || !mains.has(a.project);
  const plan: Plan = [
    { id: 'session', ids: top },
    { id: 'pinned', ids: pinned },
    { id: 'running', ids: live.sort((a, b) => rank(a) - rank(b) || byEdit(a, b)).map((a) => a.id) },
    { id: 'rest', ids: down.filter(listed).map((a) => a.id) },
  ];
  const want = wanted(find);
  if (!want) return plan.filter((s) => s.ids.length);
  const matches = new Set(apps
    .filter((a) => has(a.name, want) || has(a.branch ?? '', want) || has(rowTitle(a), want) || linkHits(a, find).length)
    .map((a) => a.id));
  const ids = [...plan.flatMap((s) => s.ids), ...down.filter((a) => !listed(a)).map((a) => a.id)].filter((id) => matches.has(id));
  return ids.length ? [{ id: 'found', ids }] : [];
}

const idsOf = (plan: Plan, section: SectionId) => plan.find((s) => s.id === section)?.ids ?? [];
export const sectionOf = (plan: Plan, id: string) => plan.find((s) => s.ids.includes(id))?.id;

/**
 * The plan on screen after a new listing: every app that is still there keeps its place, and one that `fresh` lists and
 * the plan doesn't goes last in its section. An app of `moved` leaves for the section that `fresh` has it in, if that is
 * another one: for its end, or among the rest for its place by last edit. So do the worktree of the session that was open
 * and that of the one open now. The same object when nothing changed.
 */
export function keepPlan(plan: Plan, fresh: Plan, apps: App[], moved: string[] = []): Plan {
  const there = new Set(apps.map((a) => a.id));
  const leaving = new Set([...moved, ...idsOf(plan, 'session'), ...idsOf(fresh, 'session')].filter((id) => sectionOf(plan, id) !== sectionOf(fresh, id)));
  const shown = new Set(plan.flatMap((s) => s.ids).filter((id) => !leaving.has(id)));
  const next = ORDER.flatMap((id): Plan => {
    const sorted = idsOf(fresh, id);
    const ids = idsOf(plan, id).filter((x) => there.has(x) && !leaving.has(x));
    const byPlace = id === 'rest' ? sorted.filter((x) => leaving.has(x)) : [];
    for (const x of byPlace) {
      // An app that `fresh` has elsewhere is out of place here, and tells nothing.
      const before = ids.findIndex((y) => sorted.indexOf(y) > sorted.indexOf(x));
      ids.splice(before < 0 ? ids.length : before, 0, x);
    }
    ids.push(...sorted.filter((x) => !shown.has(x) && !byPlace.includes(x)));
    return ids.length ? [{ id, ids }] : [];
  });
  return JSON.stringify(next) === JSON.stringify(plan) ? plan : next;
}

export interface SectionCounts {
  running: number;
  shared: number;
  failed: number;
}

/** What a section's heading says about its apps, folded or not. */
export function sectionCounts(apps: App[], errors: Errors): SectionCounts {
  return {
    running: apps.filter((a) => isUp(a.status)).length,
    shared: apps.filter((a) => a.tunnel).length,
    failed: apps.filter((a) => rowState(a, errors[a.id]) === 'failed').length,
  };
}

export function sectionTitle(plan: Plan, section: Section, failed: number): string {
  switch (section.id) {
    case 'session':
      return "This session's worktree";
    case 'pinned':
      return 'Pinned';
    case 'running':
      return `${plan.some((s) => s.id === 'pinned' || s.id === 'session') ? 'Also running' : 'Running now'}${failed ? ' or failed' : ''}`;
    case 'rest':
      return 'Other apps';
    case 'found':
      return 'Found';
  }
}

/** The prefix cc gives the branch of every worktree it makes. */
const CC_PREFIX = 'code-conductor/';

/** A row's name: a worktree goes by its branch, a detached one by its key. */
export function rowTitle(app: Pick<App, 'id' | 'name' | 'isWorktree' | 'branch'>): string {
  if (!app.isWorktree) return app.name;
  if (!app.branch) return app.id.slice(app.id.indexOf(':') + 1);
  return app.branch.startsWith(CC_PREFIX) ? app.branch.slice(CC_PREFIX.length) : app.branch;
}

/** A row's status: `mark` is the word that stands out, `text` the rest of the line. */
export interface RowStatus {
  state: RowState;
  mark: 'Failed' | 'Slow' | 'No link' | null;
  text: string;
  /** It must stay readable where the line is cut, so a worktree's app comes after it. */
  first?: boolean;
}

/** What a running app's link is to this device, in the words of its row. */
export const MAKING = 'Making link';
export const NOT_SHARED = 'Not shared';
export const NETWORK_ONLY = 'Network only';
export const UNSURE = 'Link not confirmed';
/** Of an app whose checkout has moved on since its start. */
export const OLDER = 'Older commit';

/** The seconds of a start are the caller's to add. */
export function rowStatus(app: App, { error, busy, now }: { error?: ActionError; busy?: BusyAction; now: number }): RowStatus {
  if (app.status === 'starting' || busy === 'start' || busy === 'restart') return { state: 'starting', mark: null, text: 'Starting' };
  const state = rowState(app, error);
  const say = (text: string, mark: RowStatus['mark'] = null): RowStatus => ({ state, mark, text });
  const first = (text: string, mark: RowStatus['mark'] = null): RowStatus => ({ ...say(text, mark), first: true });
  if (state === 'failed') return say(whyDown(app, error) ?? '', 'Failed');
  if (state === 'slow') return say(firstLine(app.error ?? 'no ready signal'), 'Slow');
  if (state === 'stopped') {
    if (app.tunnel) return say('Not running, shared');
    return say(app.lastCommitAt ? `Edited ${relativeTime(app.lastCommitAt, now)}` : 'Not running');
  }
  if (app.sourceMissing) return say('Running, source removed');
  // The word that matters first: a narrow row cuts the rest. The app's page tells how an outdated app is shared, and why there is no link.
  if (app.outOfDate) return first(`${OLDER}, running`);
  if (app.here.direct === 'no') {
    if (error?.action === 'share') return first('', 'No link');
    if (app.here.link === 'wait' || busy === 'share') return first(MAKING);
    if (app.here.linkError) return first('', 'No link');
    if (app.here.link === 'no') return first(`${app.tunnel?.kind === 'lan' ? NETWORK_ONLY : NOT_SHARED}, running`);
    if (linkUnsure(app)) return first(UNSURE);
  }
  if (app.autoShareStatus === 'pending') return first(MAKING);
  if (app.autoShareStatus === 'failed' && !app.tunnel) return first('', 'No link');
  return app.tunnel ? first('Shared, running') : say('Running');
}

/**
 * What a row's line says beside the status: a worktree's app, the links a search matched, and how many links a stopped
 * app has. A failure's reason, and a status that is `first`, come before the app's name. `unfolded`: the links have rows of their own.
 */
export function rowNotes(app: App, about: Parameters<typeof rowStatus>[1], find: string, unfolded: boolean): { before: string; after: string } {
  const { state, first } = rowStatus(app, about);
  const several = app.routes.length > 1 && !unfolded;
  const hits = several ? linkHits(app, find).map((r) => r.name).join(', ') : '';
  const project = app.isWorktree ? app.name : '';
  const count = several && !hits && state === 'stopped' && !app.tunnel ? `${app.routes.length} links` : '';
  const line = (...parts: string[]) => parts.filter(Boolean).join(' · ');
  return state === 'failed' || first ? { before: hits, after: project } : { before: line(hits, project), after: count };
}

/** Whether an app has a main button: not for an app that is down and can't be started. */
export const hasButton = (app: App): boolean => app.status === 'starting' || isUp(app.status) || canStart(app);

const ALL_SHOW = 4;
const FEW = 3;

/**
 * The links a running app's group shows: all up to four, else those a search matched or the first three, until `all`
 * is asked for. `more`: how many the group can hide, never just one.
 */
export function linksShown(app: Pick<App, 'routes'>, find: string, all: boolean): { links: Route[]; more: number } {
  const { routes } = app;
  if (routes.length <= ALL_SHOW) return { links: routes, more: 0 };
  const hits = linkHits(app, find);
  const few = hits.length ? hits : routes.slice(0, FEW);
  const more = routes.length - few.length;
  return more < 2 ? { links: routes, more: 0 } : { links: all ? routes : few, more };
}
