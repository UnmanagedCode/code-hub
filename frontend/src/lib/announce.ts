// What changed between two listings, in words for a screen reader.

import { cardLabel, failure, isUp } from './appView';
import type { App } from './types';

function words(app: App): string | null {
  const name = cardLabel(app);
  if (app.status === 'starting') return `${name} is starting`;
  if (app.status === 'unconfirmed') return `${name} is slow: ${app.error}`;
  if (isUp(app.status)) return `${name} is running`;
  const failed = failure(app);
  return failed && `${name} crashed: ${failed.reason}`;
}

/** The apps that started, came up, turned slow or crashed since `before`; '' when none did. */
export function announcement(before: App[], now: App[]): string {
  const was = new Map(before.map((a) => [a.id, a]));
  return now.flatMap((a) => {
    const old = was.get(a.id);
    const said = old && words(a);
    return said && said !== words(old) ? [said] : [];
  }).join('. ');
}
