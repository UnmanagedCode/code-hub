// Opening an app on a device that can't reach it: what a tap on the main button does, and the question it may ask.

import { isUp } from './appView';
import type { App, FunnelPort, ShareKind, Way } from './types';

/** `start`: a plain start. `reach`: the server makes it openable here, by the remembered way. `ask`: how to share it. */
export type Tap = 'start' | 'reach' | 'ask';

const problemOf = (app: Pick<App, 'here'>, mode: ShareKind) => app.here.ways.find((w) => w.mode === mode)?.problem ?? null;

/** Whether the share that follows every start of the app gives a link that opens here. */
function autoShareOpensHere(app: App, funnelPorts: FunnelPort[]): boolean {
  const auto = app.settings.autoShare;
  if (!auto || app.isWorktree || app.tunnel || problemOf(app, auto.mode)) return false;
  const holder = auto.mode === 'tailscale' ? funnelPorts.find((p) => p.port === auto.funnelPort)?.holder ?? null : null;
  return holder === null || holder === app.id;
}

/** For an app whose main button is Start or Share, once this page knows whether it reaches it. */
export function onTap(app: App, funnelPorts: FunnelPort[]): Tap {
  const { direct, link, openVia } = app.here;
  const up = isUp(app.status);
  if (!up && (direct === 'yes' || link === 'paused' || autoShareOpensHere(app, funnelPorts))) return 'start';
  if (up && link === 'unanswered') return 'reach';
  if (app.tunnel) return 'ask';
  if (openVia && !problemOf(app, openVia.mode)) return 'reach';
  return !up && direct === 'unknown' ? 'start' : 'ask';
}

/** The question on screen: how to open the app now, or how the project's other devices do. `reason`: why the server asks. */
export interface Question {
  id: string;
  about: 'now' | 'project';
  reason?: string;
}

/** A way in a few words, for a sentence. */
export const WAY_NAME: Record<ShareKind, string> = {
  tailscale: 'a Tailscale link',
  tunnel: 'a Cloudflare link',
  lan: 'a link on this network',
};

export interface Choice {
  mode: ShareKind;
  title: string;
  text: string;
  /** Why it can't be chosen, or null. */
  problem: string | null;
}

export function choices(ways: Way[], about: Question['about'], funnelPorts: FunnelPort[], id: string): Choice[] {
  const free = funnelPorts.filter((p) => p.holder === null || p.holder === id).length;
  const says: Record<ShareKind, [title: string, text: string]> = {
    tailscale: ['Anyone with the link, same address each time', `Tailscale. ${free} of ${funnelPorts.length} addresses free. It keeps its own while that is free.`],
    tunnel: ['Anyone with the link, new address each time', 'Cloudflare. You need to send the link again after each stop.'],
    lan: ['Devices on this network', 'The browser warns about the certificate the first time.'],
  };
  return ways.map(({ mode, problem, forOthers }) => ({
    mode, title: says[mode][0], text: says[mode][1], problem: about === 'project' && forOthers ? null : problem,
  }));
}

/** Why the server asks, unless the rest says it; what a choice for now changes for others; and why the remembered way doesn't do. */
export function questionNotices(app: App, project: string, reason?: string): string[] {
  const { openVia, link } = app.here;
  const problem = openVia && problemOf(app, openVia.mode);
  const said = [];
  if (app.tunnel) {
    said.push(link === 'yes'
      ? `${app.name} has a link by now that opens here: ${app.tunnel.url}. Cancel to use it. Choosing here ends it for everyone who uses it.`
      : `${app.name} already has a link: ${app.tunnel.url}. Choosing here ends it for everyone who uses it.`);
  }
  if (openVia && (problem || app.tunnel)) {
    said.push(`${project} is set to ${WAY_NAME[openVia.mode]}${problem ? `, but ${problem}` : '.'} Your choice replaces that for the project and all its worktrees, on every device.`);
  }
  const told = !reason || said.some((n) => n.includes(reason)) || (app.tunnel && reason.includes(app.tunnel.url));
  return told ? said : [reason, ...said];
}
