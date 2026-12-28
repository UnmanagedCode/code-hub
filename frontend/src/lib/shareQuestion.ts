// Opening an app on a device that can't reach it: what a tap on the main button does, and the question it may ask.

import type { PaneName } from './pane';
import { isUp } from './appView';
import type { App, FunnelPort, ShareKind, Tunnel, Way } from './types';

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
  if (app.tunnel) return 'ask';
  if (openVia && !problemOf(app, openVia.mode)) return 'reach';
  return !up && direct === 'unknown' ? 'start' : 'ask';
}

/** The question on screen: how to open the app now, or how the project's other devices do. `reason`: why the server asks. */
export interface Question {
  id: string;
  about: 'now' | 'project';
  reason?: string;
  /** Where it was asked from. */
  pane: PaneName | null;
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

interface WayWords {
  /** Who can open such a share. */
  who: string;
  /** Whether the next one has the same address, in the words of a title, and what that hangs on. */
  address: string;
  as?: string;
}
/** `ownPort`: a network share on the app's own fixed port. `login`: whether the share asks for one. */
function wayWords(mode: ShareKind, { ownPort = false, login = true } = {}): WayWords {
  switch (mode) {
    case 'tailscale':
      return { who: 'Anyone with the link', address: 'same address each time', as: 'on this Funnel port' };
    case 'tunnel':
      return { who: 'Anyone with the link', address: 'new address each time' };
    case 'lan':
      return {
        who: login ? 'Devices on this network' : 'Anyone on this network, without a login',
        ...(ownPort ? { address: 'same address each time', as: 'while this computer keeps its network address' } : { address: 'new address each time' }),
      };
  }
}

/** What a live share means for the people it is for: who can open it, whether its address lasts, and whether its link does. */
export function shareFacts(app: Pick<App, 'isWorktree' | 'settings' | 'manifestPort'>, shared: Pick<Tunnel, 'kind' | 'auth' | 'proxyPort' | 'relay'>): { who: string; address: string; link: string | null } {
  const login = shared.auth !== false;
  const fixed = app.isWorktree ? null : app.settings.port ?? app.manifestPort;
  const ownPort = fixed !== null && shared.proxyPort === fixed && !shared.relay?.portFallback;
  const { who, address, as } = wayWords(shared.kind ?? 'tunnel', { ownPort, login });
  return {
    who,
    address: `${address[0].toUpperCase()}${address.slice(1)}${as ? ` ${as}` : ''}.`,
    link: login ? 'The link signs people in until the share ends. After that they need the new link.' : null,
  };
}

/** What to know about a way before choosing it: its title and one line. */
export function wayText(mode: ShareKind, funnelPorts: FunnelPort[], id: string): { title: string; text: string } {
  const { who, address } = wayWords(mode);
  const free = funnelPorts.filter((p) => p.holder === null || p.holder === id).length;
  return {
    title: mode === 'lan' ? who : `${who}, ${address}`,
    text: {
      tailscale: `Tailscale. ${free} of ${funnelPorts.length} addresses free.`,
      tunnel: 'Cloudflare. You need to send the link again after each stop.',
      lan: 'The browser warns about the certificate the first time.',
    }[mode],
  };
}

export function choices(ways: Way[], about: Question['about'], funnelPorts: FunnelPort[], id: string): Choice[] {
  return ways.map(({ mode, problem, forOthers }) => {
    const { title, text } = wayText(mode, funnelPorts, id);
    return {
      mode, title, text: mode === 'tailscale' ? `${text} It keeps its own while that is free.` : text, problem: about === 'project' && forOthers ? null : problem,
    };
  });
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
