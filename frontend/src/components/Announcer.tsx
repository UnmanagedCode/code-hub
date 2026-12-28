import { useEffect, useRef, useState } from 'react';
import { useHub, type ActionError } from '@/hub';
import { announcement } from '@/lib/announce';
import { appLabel } from '@/lib/appView';
import type { App } from '@/lib/types';

/**
 * The page's one live region for app states, of every app or `only` one. It stays mounted, since a region added with
 * its text may go unread. With every app it also says which start was refused; the page of an app, `open` alone or beside the list, shows that as an alert.
 */
export function Announcer({ only = null, open = null }: { only?: string | null; open?: string | null }) {
  const { data, actionError } = useHub();
  const before = useRef<App[]>([]);
  const refusedBefore = useRef<ActionError[]>([]);
  const [text, setText] = useState('');
  useEffect(() => {
    if (!data) return;
    const now = data.apps.filter((a) => only === null || a.id === only);
    const said = announcement(before.current, now);
    before.current = now;
    if (said) setText(said);
  }, [data, only]);
  useEffect(() => {
    const refused = Object.entries(actionError).filter(([, e]) => e.action === 'start');
    const known = refusedBefore.current;
    refusedBefore.current = refused.map(([, e]) => e);
    // Emptied by the next try, so that the same reason is read again.
    if (known.some((e) => !refusedBefore.current.includes(e))) setText('');
    if (only !== null) return;
    const said = refused.flatMap(([id, e]) => {
      const app = known.includes(e) || id === open ? undefined : before.current.find((a) => a.id === id);
      return app ? [`${appLabel(app)} did not start: ${e.text.split('\n')[0]}`] : [];
    });
    if (said.length) setText(said.join('. '));
  }, [actionError, only, open]);
  return <div aria-live="polite" className="sr-only">{text}</div>;
}
