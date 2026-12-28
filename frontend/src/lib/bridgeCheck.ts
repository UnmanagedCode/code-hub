// Whether this browser reaches the bridge address that apps are opened at (src/bridgeCheck.js). A request to it is the
// only way to know, so a page on localhost makes one, at most once per load and only when an app needs it.

import { useEffect, useMemo, useState } from 'react';
import type { AppsResponse } from './types';

const LIMIT_MS = 1500;

let asked: Promise<boolean> | null = null;

export function reachesBridge(url: string): Promise<boolean> {
  asked ??= fetch(url, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(LIMIT_MS) }).then(() => true, () => false);
  return asked;
}

/** For tests: a new page load. */
export function forgetBridge() { asked = null; }

const needsCheck = (data: AppsResponse | null) => !!data?.apps.some((a) => a.here.direct === 'check');

/** The listing with `check` answered, once it is; the same object while there is nothing to answer. */
export function useBridgeChecked(data: AppsResponse | null): AppsResponse | null {
  const [reaches, setReaches] = useState<boolean | null>(null);
  const url = needsCheck(data) ? data!.bridgeCheckUrl : null;
  useEffect(() => {
    if (!url) return;
    let gone = false;
    void reachesBridge(url).then((yes) => { if (!gone) setReaches(yes); });
    return () => { gone = true; };
  }, [url]);
  return useMemo(() => {
    if (reaches === null || !needsCheck(data)) return data;
    const direct = reaches ? 'yes' : 'no';
    return { ...data!, apps: data!.apps.map((a) => (a.here.direct === 'check' ? { ...a, here: { ...a.here, direct } } : a)) };
  }, [data, reaches]);
}
