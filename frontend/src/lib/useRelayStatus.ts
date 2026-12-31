import { useEffect, useState } from 'react';
import { api } from './api';
import { pointerUp } from './pointer';
import type { RelayStatus } from './types';

/** The pause between an answer and the next request. */
export const RELAY_POLL_MS = 2000;

/**
 * Follows `GET api/relay` while mounted, one request at a time and none from a hidden tab. A failed request keeps the
 * last answer and names the failure. An answer shows once no finger is down, so that nothing moves under a press.
 */
export function useRelayStatus(): { status: RelayStatus | null; failure: string | null } {
  const [status, setStatus] = useState<RelayStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let asking = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hidden = () => document.visibilityState === 'hidden';
    const ask = async () => {
      clearTimeout(timer);
      if (asking || hidden()) return;
      asking = true;
      let next: RelayStatus | null = null;
      let why: string | null = null;
      try {
        next = await api<RelayStatus>('api/relay', { cache: 'no-store' });
      } catch (e) {
        why = e instanceof Error ? e.message : String(e);
      }
      await pointerUp();
      asking = false;
      if (!live) return;
      if (next) setStatus(next);
      setFailure(why);
      if (!hidden()) timer = setTimeout(ask, RELAY_POLL_MS);
    };
    const onVisibility = () => {
      if (hidden()) clearTimeout(timer);
      else void ask();
    };
    document.addEventListener('visibilitychange', onVisibility);
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  return { status, failure };
}
