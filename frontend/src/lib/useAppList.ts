import { useCallback, useMemo, useState } from 'react';
import { useHub } from '@/hub';
import { keepPlan, planList, type Plan } from './appList';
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
 * row where it is.
 */
export function useAppList(reordering: boolean): AppListState {
  const { data, actionError, orderKey } = useHub();
  const [find, setFind] = useState('');
  const [allLinks, setAllLinks] = useState<ReadonlySet<string>>(new Set());
  const [held, setHeld] = useState<{ plan: Plan; orderKey: number; find: string } | null>(null);
  const fresh = useMemo(() => data && planList(data.apps, data.pins, find, actionError), [data, find, actionError]);
  let plan: Plan | null = null;
  if (data && fresh) {
    const same = held && held.orderKey === orderKey && held.find === find;
    plan = same && !reordering ? keepPlan(held.plan, fresh, data.apps) : fresh;
    if (!same || plan !== held.plan) setHeld({ plan, orderKey, find });
  }
  const toggleLinks = useCallback((id: string) => setAllLinks((s) => toggled(s, id)), []);
  return { find, setFind, plan, allLinks, toggleLinks };
}
