import { useEffect, useRef, useState } from 'react';
import { useHub } from '@/hub';
import { announcement } from '@/lib/announce';
import type { App } from '@/lib/types';

/** The page's one live region for app states, of every app or `only` one. It stays mounted, since a region added with its text may go unread. */
export function Announcer({ only = null }: { only?: string | null }) {
  const { data } = useHub();
  const before = useRef<App[]>([]);
  const [text, setText] = useState('');
  useEffect(() => {
    if (!data) return;
    const now = data.apps.filter((a) => only === null || a.id === only);
    const said = announcement(before.current, now);
    before.current = now;
    if (said) setText(said);
  }, [data, only]);
  return <div aria-live="polite" className="sr-only">{text}</div>;
}
