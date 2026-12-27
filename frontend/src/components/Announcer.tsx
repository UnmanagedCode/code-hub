import { useEffect, useRef, useState } from 'react';
import { useHub } from '@/hub';
import { announcement } from '@/lib/announce';
import type { App } from '@/lib/types';

/** The page's one live region for app states. It stays mounted, since a region added with its text may go unread. */
export function Announcer() {
  const { data } = useHub();
  const before = useRef<App[]>([]);
  const [text, setText] = useState('');
  useEffect(() => {
    if (!data) return;
    const said = announcement(before.current, data.apps);
    before.current = data.apps;
    if (said) setText(said);
  }, [data]);
  return <div aria-live="polite" className="sr-only">{text}</div>;
}
