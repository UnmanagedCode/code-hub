import { useEffect, useRef, useState } from 'react';

/** Wide enough for an app's page beside the list. In rem, so that large text gets one column. */
export const WIDE = '(min-width: 56.25rem)';

/** Whether the window is wide. `leaving` is called before that may change, with the old layout still there. */
export function useWide(leaving: () => void): boolean {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  const before = useRef(leaving);
  before.current = leaving;
  useEffect(() => {
    const query = window.matchMedia(WIDE);
    const changed = () => {
      // A frame that code-conductor hides has no width, which says nothing about the one it comes back with.
      if (window.innerWidth === 0) return;
      before.current();
      setWide(query.matches);
    };
    // `resize` too: a frame that comes back narrower than it was hidden changes the query while it has no width.
    query.addEventListener('change', changed);
    window.addEventListener('resize', changed);
    return () => {
      query.removeEventListener('change', changed);
      window.removeEventListener('resize', changed);
    };
  }, []);
  return wide;
}
