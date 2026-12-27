// What the pinned list means for the cards, as pure functions of the listing.

import type { App } from './types';

/** The ids of the pinned cards on screen, in pin order: project cards only, the always-on host's excluded. */
export function visiblePins(apps: App[], pins: string[]): string[] {
  return pins.filter((id) => apps.some((a) => a.id === id && !a.isWorktree && !a.alwaysOn));
}

export type PinMove = { before: string } | { after: string };

export interface PinControlState {
  pinned: boolean;
  /** The move one place earlier or later among the pinned cards on screen; null when there is none. */
  up: PinMove | null;
  down: PinMove | null;
}

/** A card's pin controls; null for a card that can't be pinned (a worktree, the always-on host). */
export function pinControls(app: App, apps: App[], pins: string[]): PinControlState | null {
  if (app.isWorktree || app.alwaysOn) return null;
  const shown = visiblePins(apps, pins);
  const at = shown.indexOf(app.id);
  return {
    pinned: pins.includes(app.id),
    up: at > 0 ? { before: shown[at - 1] } : null,
    down: at >= 0 && at < shown.length - 1 ? { after: shown[at + 1] } : null,
  };
}
