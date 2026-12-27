// What the pinned list means for the cards, and what a move of one of them means for the list, as pure functions.

import type { App } from './types';

/** Whether a card can be pinned: a project's main checkout, and not the always-on host. */
export const canPin = (app: App): boolean => !app.isWorktree && !app.alwaysOn;

/** The ids of the pinned cards on screen, in pin order. */
export function visiblePins(apps: App[], pins: string[]): string[] {
  return pins.filter((id) => apps.some((a) => a.id === id && canPin(a)));
}

/** The body of a move request: next to which other pin the card goes. */
export type PinMove = { before: string } | { after: string };

/** A card and the index it is to have among the pinned cards on screen. */
export interface PinPlace {
  id: string;
  to: number;
}

/** `order` with the card at its place; a place past the end is the last one. Unchanged when the card is not in it. */
export function withMove(order: string[], { id, to }: PinPlace): string[] {
  if (!order.includes(id)) return order;
  const next = order.filter((x) => x !== id);
  next.splice(to, 0, id);
  return next;
}

/**
 * The request that takes the stored visible `order` to `withMove(order, place)`; null when nothing moves. It names the
 * last card passed, so a pin with no card on screen keeps its place among the cards that stay.
 */
export function dropMove(order: string[], place: PinPlace): PinMove | null {
  const from = order.indexOf(place.id);
  const to = withMove(order, place).indexOf(place.id);
  if (from === to) return null;
  return to > from ? { after: order[to] } : { before: order[to] };
}

/** What a screen reader hears about a move; `to` is the card's index. */
export const moveStatus = (label: string, to: number, count: number, saving: boolean): string =>
  `${label}${saving ? ' dropped at' : ':'} place ${to + 1} of ${count}`;
