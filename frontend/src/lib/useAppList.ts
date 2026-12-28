import { useCallback, useMemo, useState } from 'react';
import { useHub } from '@/hub';
import { keepPlan, planList, sectionOf, type Plan } from './appList';
import { toggled } from './storedSet';

export interface AppListState {
  find: string;
  setFind: (text: string) => void;
  /** The sections as they are on screen; null until the first listing. */
  plan: Plan | null;
  /** The apps whose group shows all its links. */
  allLinks: ReadonlySet<string>;
  toggleLinks: (id: string) => void;
}

/**
 * The list's own state: the search, the order on screen and which groups are opened up. The order is worked out anew
 * when `hub.orderKey` or the search changes, and for as long as the pins are `reordering`; any other listing leaves every
 * row where it is, but that of an app started or stopped on this page. A start moves its row at once and unfolds the
 * section it goes to; `openSection` is called while rendering. `session`: the app id of the open session's worktree, whose
 * row is on top.
 */
export function useAppList(reordering: boolean, openSection: (id: string) => void, session: string | null): AppListState {
  const { data, loaded, actionError, orderKey, busy, acted } = useHub();
  const [find, setFind] = useState('');
  const [allLinks, setAllLinks] = useState<ReadonlySet<string>>(new Set());
  const [held, setHeld] = useState<{ plan: Plan; orderKey: number; find: string; loaded: number } | null>(null);
  const fresh = useMemo(() => {
    // Until a listing tells what came of it, a start counts as under way.
    const starting = (id: string) => busy[id] === 'start' && !(acted[id] < loaded);
    return data && planList(data.apps.map((a) => (starting(a.id) ? { ...a, status: 'starting' } : a)), data.pins, find, actionError, session);
  }, [data, loaded, find, actionError, busy, acted, session]);
  let plan: Plan | null = null;
  if (data && fresh) {
    const same = held && held.orderKey === orderKey && held.find === find;
    const starts = Object.keys(busy).filter((id) => busy[id] === 'start');
    const told = held ? Object.keys(acted).filter((id) => held.loaded <= acted[id] && acted[id] < loaded) : [];
    plan = same && !reordering ? keepPlan(held.plan, fresh, data.apps, [...starts, ...told]) : fresh;
    const isNew = (id: string) => sectionOf(plan!, id) === 'running' && sectionOf(held!.plan, id) !== 'running';
    if (same && starts.some(isNew)) openSection('running');
    if (!same || plan !== held.plan || held.loaded !== loaded) setHeld({ plan, orderKey, find, loaded });
  }
  const toggleLinks = useCallback((id: string) => setAllLinks((s) => toggled(s, id)), []);
  return { find, setFind, plan, allLinks, toggleLinks };
}
