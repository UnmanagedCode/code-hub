import { useEffect, useState } from 'react';

/** Whole seconds since a start was asked for: `forMs` as of the listing loaded `at`, counted on from there. Null while nothing is starting. */
export function useElapsed(forMs: number | null, at: Date | null): number | null {
  const [now, setNow] = useState(Date.now);
  const since = at?.getTime() ?? now;
  useEffect(() => {
    if (forMs === null) return;
    const age = Math.max(0, Date.now() - since) + forMs;
    const timer = setTimeout(() => setNow(Date.now()), 1000 - (age % 1000));
    return () => clearTimeout(timer);
  }, [forMs, since, now]);
  return forMs === null ? null : Math.floor((Math.max(0, now - since) + forMs) / 1000);
}
