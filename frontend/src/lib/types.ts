// The shapes `GET api/apps` and the share endpoints answer with (src/appManager.js `list()`, `share()`,
// `updateShareCredentials()`, `setShareAuth()`); docs/protocol.md is the contract.

/** `unconfirmed`: the process is alive but readiness was not confirmed. `crashed`: it exited or never spawned. */
export type AppStatus = 'stopped' | 'starting' | 'ready' | 'running' | 'unconfirmed' | 'crashed';
export type ShareKind = 'lan' | 'tunnel' | 'tailscale';

export interface Route {
  name: string;
  path: string;
  urls: string[];
}

/** A LAN share's host-relay forward (code-hub in a container or WSL 2); null when no relay is configured. */
export interface RelayInfo {
  state: 'up' | 'down' | 'failed';
  error: string | null;
  port: number | null;
  requestedPort: number | null;
  portFallback: boolean;
  /** While `down`: what code-hub is waiting on — reconnect attempts, a change of the relay's host.json, or the relay binding the port. */
  recovery?: 'retrying' | 'relay-file' | 'binding' | null;
}

/** One route's addresses on a share: `urls` without the sign-in token, `openUrl` the link to hand out. */
export interface ShareLink {
  name: string;
  path: string;
  urls: string[];
  openUrl: string;
  qrSvg: string;
}

/** A share: `app.tunnel` from the listing, or the one-time `POST …/share` response. */
export interface Tunnel {
  url: string;
  /** The app isn't serving, so the share answers visitors with a "not running" page; its link and login stay valid. Listing only. */
  paused?: boolean;
  kind?: ShareKind;
  urls?: string[] | null;
  proxyPort?: number | null;
  /** The public Funnel port a tailscale share runs on; null for other kinds. */
  funnelPort?: number | null;
  fixedPortFallback?: boolean;
  fixedPortHolder?: 'app' | 'other' | 'unknown' | null;
  relay?: RelayInfo | null;
  /** The share's addresses are internal to code-hub's container or WSL 2 VM (LAN only). */
  containerInternal?: boolean;
  auth?: boolean;
  tls?: boolean;
  username?: string | null;
  password?: string | null;
  passwordIsDefault?: boolean;
  /** One per route of the app, in the manifest's order. */
  links: ShareLink[];
}

/** A stored auto-share config: the options the share is made with (`tls` LAN only, `funnelPort` tailscale only). */
export interface AutoShare {
  mode: ShareKind;
  auth: boolean;
  tls?: boolean;
  funnelPort?: number;
}

/** An app's stored settings (`app.settings`); never carries the password itself. */
export interface AppSettings {
  username: string | null;
  hasPassword: boolean;
  autoStart: boolean;
  autoShare: AutoShare | null;
  port: number | null;
}

/** How a project's apps are shared with a device that can't reach them; `funnelPort`: the main checkout's own. */
export interface OpenVia {
  mode: ShareKind;
  funnelPort?: number;
}

/** A way to share an app with this device. */
export interface Way {
  mode: ShareKind;
  /** Why it can't be used now, or null. */
  problem: string | null;
  /** The problem is this page's alone: other devices of the project may use it. */
  forOthers: boolean;
}

/** What an app is to the device that shows this page (src/access.js). */
export interface Here {
  /** Whether the app's own address opens here. `check`: this page has to find out (lib/bridgeCheck.ts). `unknown`: not before it is up. */
  direct: 'yes' | 'check' | 'unknown' | 'no';
  /** Its share's link here. `wait`: being made or checked. `paused`: once the app is up. */
  link: 'yes' | 'wait' | 'paused' | 'no';
  /** The link is `yes`, but code-hub didn't see it answer. */
  linkUnsure: boolean;
  /** Why there is no link to open. */
  linkError: string | null;
  /** The project's remembered way; null: ask. */
  openVia: OpenVia | null;
  ways: Way[];
}

export interface App {
  id: string;
  project: string;
  name: string;
  path?: string;
  isWorktree: boolean;
  branch: string | null;
  status: AppStatus;
  /** While `starting`: ms since the start or restart was asked for, as of the listing. Else null. */
  startingForMs: number | null;
  port?: number;
  urls?: string[];
  startedSha?: string;
  currentSha: string | null;
  lastCommitAt: string | null;
  outOfDate: boolean;
  sourceMissing: boolean;
  routes: Route[];
  settings: AppSettings;
  /** The manifest/registration `port`, what a blank Settings port falls back to; null for a worktree. */
  manifestPort: number | null;
  source: 'manifest' | 'registry' | 'memory';
  /** The auto-share after the latest start: in flight, failed (see `autoShareError`), or nothing to report. */
  autoShareStatus: 'pending' | 'failed' | null;
  autoShareError: string | null;
  /** Why the boot auto-start of this app failed, until its next start or stop. */
  autoStartError: string | null;
  tunnel: Tunnel | null;
  error: string | null;
  manifestError: string | null;
  alwaysOn: boolean;
  here: Here;
}

/** Hub-wide settings (`PUT api/hub-settings`). */
export interface HubSettings {
  /** Open each running app at the container's bridge address (or the WSL 2 VM's address) when no host relay mirrors it. */
  bridgeFallback: boolean;
}

/** One public Tailscale Funnel port and the app whose share holds it (a share still coming up included), or null when free. */
export interface FunnelPort {
  port: number;
  holder: string | null;
}

/** Where code-hub runs: a container, a WSL 2 VM with NAT networking, or a plain host. */
export type HubEnvironment = 'container' | 'wsl' | 'host';

export interface AppsResponse {
  cloudflaredAvailable: boolean;
  tailscaleAvailable: boolean;
  /** Every Funnel port, in the server's order. */
  funnelPorts: FunnelPort[];
  hubSettings: HubSettings;
  environment: HubEnvironment;
  /** Pinned app ids in pin order, those with no app included (see lib/pins.ts). */
  pins: string[];
  /** What a page on localhost asks to learn whether it reaches the bridge address; null: no such check. */
  bridgeCheckUrl: string | null;
  apps: App[];
}

/** A credentials or auth PATCH response, folded into the share state by `mergeSharePatch`. */
export interface SharePatch {
  auth?: boolean;
  username?: string | null;
  password?: string | null;
  passwordIsDefault?: boolean;
}

/** The end of an app's output (`GET api/apps/:id/log`); `cut`: there is more in its file. */
export interface AppLog {
  text: string;
  cut: boolean;
}

/** The UI's per-app log, once asked for: the last one that came, and why the latest load failed. */
export interface LogState {
  loading: boolean;
  log: AppLog | null;
  error: string | null;
}

/** The UI's per-app share state: the Funnel ports unfolded, a share in flight, its failure, or the share response. */
export type ShareState = { funnel: true } | 'loading' | { error: string } | Tunnel;

/** An open Edit form. `auth`/`tls` exist only for a LAN share. */
export interface CredDraft {
  username: string;
  password: string;
  auth?: boolean;
  tls?: boolean;
}

export interface RelayCommand {
  platform: 'posix' | 'windows';
  command: string;
}

/** How to start the host relay (src/relaySetup.js). `problem`: why there is no command. `folder`: where to run it, as code-hub sees it; null: anywhere. */
export interface RelaySetup {
  python: string;
  projectsRoot: string;
  checkout: string;
  dataDir: string;
  expectedDataDir: string;
  problem: null | 'data-dir' | 'outside';
  folder: string | null;
  commands: RelayCommand[];
}

/** `GET api/relay`; `setup` is null on a plain host. */
export interface RelayStatus {
  state: 'off' | 'absent' | 'connecting' | 'retrying' | 'waiting' | 'up';
  error: string | null;
  addresses: string[];
  setup: RelaySetup | null;
}
