import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { pointerUp } from './pointer';
import { appsToFollow, FIRST_PAUSE_MS, nextPause } from './transitions';
import type { AppsResponse } from './types';

export interface AppsFeed {
  /** The latest listing, kept through later failures. */
  data: AppsResponse | null;
  /** The latest load's failure, cleared by the next success. */
  error: string | null;
  updatedAt: Date | null;
  fetching: boolean;
  /** Load now. Waits out a load already in flight, so the result reflects everything done before the call. Whether a listing arrived. */
  refresh: () => Promise<boolean>;
  /** Which load brought `data`, by the count of `loads`. */
  loaded: number;
  /** How many loads were sent so far: a listing from a later one is newer than anything known now. */
  loads: () => number;
}

/** An app being followed. */
interface Follower {
  /** As last listed. */
  phase: string;
  /** How long its next pause lasts. */
  pause: number;
  /** Ends the current pause; null while waiting on the server. */
  wake: (() => void) | null;
}

// Loads `api/apps` on events: on mount, on refresh() (each action, the list's Refresh), and when the tab becomes
// visible again. An app the listing shows mid-way (see `appsToFollow`) is followed until it settles: wait on the
// server, reload, and while that brought it no further, pause and repeat. With nothing to follow there is no timer
// and no request. `watched`: a direct link's app, followed in more states than the others.
export function useApps(watched: string | null = null): AppsFeed {
  const [data, setData] = useState<AppsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [fetching, setFetching] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const sent = useRef(0);
  const flight = useRef<Promise<boolean> | null>(null);
  // As of the latest load, ahead of the render that shows it.
  const latest = useRef<{ data: AppsResponse | null; failed: boolean }>({ data: null, failed: false });
  const watchedRef = useRef(watched);
  watchedRef.current = watched;
  const followers = useRef(new Map<string, Follower>());
  const mounted = useRef(true);

  const load = useCallback(() => {
    const n = ++sent.current;
    const p: Promise<boolean> = (async () => {
      setFetching(true);
      try {
        const next = await api<AppsResponse>('api/apps', { cache: 'no-store' });
        const at = new Date();
        await pointerUp();
        latest.current = { data: next, failed: false };
        setData(next);
        setLoaded(n);
        setError(null);
        setUpdatedAt(at);
        return true;
      } catch (e) {
        await pointerUp();
        latest.current = { ...latest.current, failed: true };
        setError(e instanceof Error ? e.message : String(e));
        return false;
      }
    })().finally(() => {
      if (flight.current !== p) return;
      flight.current = null;
      setFetching(false);
    });
    flight.current = p;
    return p;
  }, []);

  const refresh = useCallback(async () => {
    if (flight.current) await flight.current;
    return load();
  }, [load]);
  const loads = useCallback(() => sent.current, []);

  useEffect(() => {
    mounted.current = true;
    if (!flight.current) void load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', onVisible);
      for (const f of followers.current.values()) f.wake?.();
    };
  }, [load, refresh]);

  const toFollow = useCallback(() => appsToFollow(latest.current.data?.apps ?? null, latest.current.failed, watchedRef.current), []);

  const follow = useCallback(async (id: string, f: Follower) => {
    const next = () => (mounted.current ? toFollow().get(id) : undefined);
    for (let step = next(); step; step = next()) {
      if (step.wait) {
        // A failed or cut wait counts as one that answered: the reload tells how things are.
        await api(`api/apps/${encodeURIComponent(id)}/${step.wait}`, { cache: 'no-store' }).catch(() => {});
        if (!mounted.current) break;
        await refresh();
        const now = next();
        if (!now) break;
        if (now.phase !== step.phase) {
          f.pause = FIRST_PAUSE_MS;
          continue;
        }
      }
      const ms = f.pause;
      f.pause = nextPause(ms);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        f.wake = () => { clearTimeout(timer); resolve(); };
      });
      f.wake = null;
      if (!step.wait && next()?.wait === null) await refresh();
    }
    followers.current.delete(id);
  }, [refresh, toFollow]);

  // An app already followed that has moved on (started again while its follower paused) is taken up at once.
  useEffect(() => {
    for (const [id, { phase }] of toFollow()) {
      const f = followers.current.get(id);
      if (!f) {
        const started: Follower = { phase, pause: FIRST_PAUSE_MS, wake: null };
        followers.current.set(id, started);
        void follow(id, started);
      } else if (f.phase !== phase) {
        f.phase = phase;
        f.pause = FIRST_PAUSE_MS;
        f.wake?.();
      }
    }
  }, [data, error, watched, follow, toFollow]);

  return { data, error, updatedAt, fetching, refresh, loaded, loads };
}
