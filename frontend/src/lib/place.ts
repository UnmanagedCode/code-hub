// Which of code-hub's pages shows, as read from the address and the history entry. `usePlace` does the moving.

import { parseDirectLink, type DirectLink } from './directLink';

export type Place =
  | { kind: 'link'; link: DirectLink }
  /** An app's page. */
  | { kind: 'app'; id: string }
  /** The list with its pins being reordered. */
  | { kind: 'reorder' }
  | { kind: 'list' };

/** Marks an entry that lies directly over the list's own, so that going back once shows the list. */
export const OVER_LIST = { overList: true } as const;
export const REORDER = { reorder: true } as const;

const marked = (state: unknown, key: 'overList' | 'reorder') =>
  typeof state === 'object' && state !== null && (state as Record<string, unknown>)[key] === true;

export const liesOverList = (state: unknown): boolean => marked(state, 'overList');

export function readPlace(search: string, state: unknown): Place {
  const link = parseDirectLink(search);
  if (link) return { kind: 'link', link };
  const id = new URLSearchParams(search).get('app');
  if (id) return { kind: 'app', id };
  return marked(state, 'reorder') ? { kind: 'reorder' } : { kind: 'list' };
}

/** The address of a place on the page at `pathname`. */
export const placeUrl = (pathname: string, place: Exclude<Place, { kind: 'link' }>): string =>
  (place.kind === 'app' ? `${pathname}?${new URLSearchParams({ app: place.id })}` : pathname);
