import { useEffect, useState } from 'react';
import { worktreeAppId } from './place';
import { pointerUp } from './pointer';

/** The session open in code-conductor; `worktree` is null for one in the project's main checkout. */
export interface CcSession {
  project: string;
  worktree: string | null;
}

declare global {
  interface Window {
    /** What code-hub uses of code-conductor's `pluginBridge.js`. Absent standalone, and parts of it in an older code-conductor. */
    ccBridge?: {
      /** Undefined until code-conductor has told, null with no session open. */
      readonly session?: CcSession | null;
      /** Calls `fn` on every change, and at once when there is something to tell. Returns the unsubscribe. */
      onSession?: (fn: () => void) => () => void;
    };
  }
}

const read = () => {
  const session = window.ccBridge?.session;
  return session?.worktree ? worktreeAppId(session.project, session.worktree) : null;
};

/** The app id of the worktree that the session open in code-conductor works in, if any. A change waits until no pointer is down. */
export function useSessionWorktree(): string | null {
  const [id, setId] = useState<string | null>(null);
  // Read after the wait, so that of several changes the last one counts.
  useEffect(() => window.ccBridge?.onSession?.(() => void pointerUp().then(() => setId(read()))), []);
  return id;
}
