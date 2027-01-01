When you run several dev servers, it is hard to see which ones are running. Code Hub lists your projects' apps in one place, with a button to start or open each.

![Example: the Hub list in its Pinned, Also running and Other apps sections.](images/apps.light.webp)

## Run a branch beside the main checkout

On an app's page, Versions lists the main checkout and each worktree. A worktree is a second checkout on its own branch, made by cc for a task. So you can test a branch while main keeps running.

![Example: an app's page, with its main checkout and a worktree both running.](images/versions.light.webp)

## Share an app, and see who can open it

Show your app to someone else. Cloudflare and Tailscale links are public: anyone with the link can reach the app over the internet. Lan stays on your local network; its login can be turned off. Agents that use Hub's tools can read a live share's password.

![Example: the ways to share an app. Cloudflare and Lan say who can open it; Tailscale is not available here.](images/share.light.webp)

## Open an app from your phone

Try your app on a real phone. If the phone cannot reach it, Hub asks how, once per project.

![Example: the Hub list on a phone.](images/apps-phone.light.webp)

## What it adds to cc

- A Hub page under Runtime & systems, and "Show app" in each worktree's menu.
- Agent tools to see, start, stop and register apps.

## Good to know

- A project with a `.hub.json` file appears in the list by itself, and an agent can register others. Start runs the project's command as your user, so check it first in code you did not write.
- Hub can also share cc itself. cc has no sign-in, so the share's login is the only protection: whoever gets in controls cc.
- Auto-share opens a link each time an app starts from its main checkout. With auto-start too, that happens when Hub starts, with no click. For cc itself, auto-share alone does that.
- In Docker with its own network, or in WSL 2, the host and other containers or WSL systems beside it can reach running apps with no login. Turning off "Bridge-address fallback" in Hub settings stops this, unless you set up a host relay.
- Turning Hub off or removing it leaves apps running. Shares end when Hub restarts.
