// Which apps the page follows until they settle, and what it waits on for each.
// Pure: useApps does the I/O.

import type { App } from './types';

type Phase = Pick<App, 'id' | 'status' | 'autoShareStatus' | 'here'>;

/** One followed app: the server wait to open (null: none, only reload), and a key that changes when the app moves on. */
export interface Followed {
  wait: 'settled?until=started' | 'settled' | null;
  phase: string;
}

/**
 * The apps to follow for a listing: one mid-start (its wait ends with the start, not with the auto-share after it) or
 * with a link being made or checked. `watched` is the app of a direct link's page: it is also followed while its
 * readiness is unconfirmed, and while code-hub can't be reached (`failed`: the latest load did).
 */
export function appsToFollow(apps: Phase[] | null, failed: boolean, watched: string | null): Map<string, Followed> {
  const follow = new Map<string, Followed>();
  for (const { id, status, autoShareStatus, here } of apps ?? []) {
    if (status === 'starting') follow.set(id, { wait: 'settled?until=started', phase: status });
    else if (autoShareStatus === 'pending' || here.link === 'wait') follow.set(id, { wait: 'settled', phase: `${status}, sharing` });
    else if (id === watched && status === 'unconfirmed') follow.set(id, { wait: null, phase: status });
  }
  if (watched !== null && failed && !follow.has(watched)) follow.set(watched, { wait: null, phase: 'unreachable' });
  return follow;
}

export const FIRST_PAUSE_MS = 1000;
const MAX_PAUSE_MS = 10_000;

/** The pause after one of `ms`, when following an app got no further. */
export const nextPause = (ms: number): number => Math.min(ms * 2, MAX_PAUSE_MS);
