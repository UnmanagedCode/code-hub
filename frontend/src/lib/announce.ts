// What changed between two listings, in words for a screen reader.

import { MAKING, NETWORK_ONLY, NOT_SHARED, OLDER, UNSURE } from './appList';
import { appLabel, failure, isUp, linkUnsure } from './appView';
import type { App } from './types';

function words(app: App): string | null {
  const name = appLabel(app);
  if (app.status === 'starting') return `${name} is starting`;
  if (app.status === 'unconfirmed') return `${name} is slow: ${app.error}`;
  if (isUp(app.status)) {
    const { direct, link, linkError } = app.here;
    if (direct === 'no' && linkError) return `${name} has no link: ${linkError.split('\n')[0]}`;
    // Spoken words aren't cut, so an outdated app's link is told as well.
    const its = direct !== 'no' ? null : link === 'wait' ? MAKING : link === 'no' ? (app.tunnel?.kind === 'lan' ? NETWORK_ONLY : NOT_SHARED) : linkUnsure(app) ? UNSURE : null;
    const more = [app.outOfDate && OLDER, its].filter(Boolean).join(', ').toLowerCase();
    return `${name} is running${more && `: ${more}`}`;
  }
  const failed = failure(app);
  return failed && `${name} crashed: ${failed.reason}`;
}

/** The apps that started, came up, got or lost a link, fell behind their checkout, turned slow or crashed since `before`; '' when none did. */
export function announcement(before: App[], now: App[]): string {
  const was = new Map(before.map((a) => [a.id, a]));
  return now.flatMap((a) => {
    const old = was.get(a.id);
    const said = old && words(a);
    return said && said !== words(old) ? [said] : [];
  }).join('. ');
}
