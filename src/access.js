// Whether the device that shows a page of code-hub can open an app, and through
// what. Pure: appManager supplies the facts and the connection test, and both
// the listing and a reach decide by these rules.

// The host name a page was opened at, from its request's Host header (IPv6 in
// brackets, as in a URL), or null.
export function pageHostOf(hostHeader) {
  try { return new URL(`http://${hostHeader}`).hostname || null; } catch { return null; }
}

export const isLoopbackHost = (host) => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);

// Whether this device reaches the app's own address:
//   'yes'      it does
//   'check'    only the page can tell, by a request to the bridge address
//   'unknown'  not before the app is up
//   'no'       not known to
// The page's host is all code-hub knows of the device. It is compared with
// `ownIps` first: one of these can be a loopback address.
//   up          the app is past `starting`; else the answer is a prediction
//   ownShare    the app's own LAN share holds its port on the LAN addresses
//   mirrored    the host relay mirrors the app, or will
//   bridged     the app is offered at the bridge address, or will be
//   canCheck    the bridge check listens
//   bridgeOnly  code-hub's addresses are internal to its container
//   connects    (ip) → whether the app's port accepts a connection there
export async function directAccess({ pageHost, alwaysOn, up, ownShare, ownIps, env, mirrored, bridged, canCheck, bridgeOnly, connects }) {
  if (alwaysOn) return 'yes'; // the page came through it
  if (!pageHost) return 'no';
  if (ownIps.includes(pageHost)) {
    if (!up) return 'unknown';
    return !ownShare && await connects(pageHost) ? 'yes' : 'no';
  }
  if (!isLoopbackHost(pageHost)) return 'no';
  if (env === 'host' || mirrored) return 'yes';
  if (bridged) return canCheck ? 'check' : 'no';
  return env === 'container' && bridgeOnly ? 'no' : 'yes';
}

// Whether a share's link opens on this device: a public one everywhere, a LAN
// one where the page itself was opened at one of its addresses.
export const opensHere = (tunnel, pageHost) =>
  tunnel.kind !== 'lan' || (tunnel.urls ?? []).some((u) => new URL(u).hostname === pageHost);

// What the app's link is to this device:
//   'yes'         it opens the app
//   'wait'        it is being made or checked
//   'paused'      it will, once the app is up
//   'unanswered'  it was made, and its address doesn't answer
//   'no'          there is none, or none that opens here
// `checked` is linkCheck's state of a cloudflared link.
export function linkAccess({ tunnel, pageHost, making, serving, checked }) {
  if (making) return 'wait';
  if (!tunnel || !opensHere(tunnel, pageHost)) return 'no';
  if (!serving) return 'paused';
  if (tunnel.kind !== 'tunnel' || checked === 'works') return 'yes';
  return checked === 'wait' ? 'wait' : 'unanswered';
}

export const NOT_THIS_NETWORK = "code-hub can't tell whether this device is on its network: this page wasn't opened over it.";
const NEVER = {
  container: "code-hub runs in a container without the host relay, so no other device can reach it this way.",
  wsl: "code-hub runs in WSL 2 without the host relay, so no other device can reach it this way.",
};

// The ways to share an app with this device, the steadiest first. `problem`: why
// one can't be used now, or null. Each reads on after a "but", so it starts with
// a name. `forOthers`: the problem is this page's alone, so the way can still be
// chosen for the project's other devices.
//   freePorts  the Funnel ports this app could take
//   lanIps     the addresses a LAN share would get now
export function shareWays({ pageHost, tailscale, cloudflared, freePorts, lanIps, lanInternal, env }) {
  const lan = lanIps.includes(pageHost) ? null : lanInternal ? NEVER[env] : NOT_THIS_NETWORK;
  return [
    { mode: 'tailscale', problem: !tailscale ? "Tailscale isn't running or not logged in on code-hub's machine." : freePorts.length ? null : 'Tailscale has no free address: other apps use all of them.' },
    { mode: 'tunnel', problem: cloudflared ? null : "cloudflared isn't installed on code-hub's machine." },
    { mode: 'lan', problem: lan },
  ].map((way) => ({ ...way, forOthers: way.problem === NOT_THIS_NETWORK }));
}

// The Funnel ports a share by the remembered way tries, in order: the project's
// own first for its main checkout, last for a worktree, which would take it away.
export function funnelPortOrder(freePorts, own, isWorktree) {
  const others = freePorts.filter((p) => p !== own);
  if (!freePorts.includes(own)) return others;
  return isWorktree ? [...others, own] : [own, ...others];
}
