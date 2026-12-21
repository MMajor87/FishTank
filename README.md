# FishTank

FishTank is a self-hosted watch party app for friends. Open a **Tank**, load a video in
its shared Firefox browser, and invite the group. Everyone sees the same playback over
WebRTC, so one person can pause, seek or switch videos for the whole room.

Each Tank runs in its own disposable Docker container using [Neko](https://github.com/m1k1o/neko).
Closing it removes the browser history, cookies and logins. Saved recordings have their
own [access and retention settings](#recording-optional).

**What can we watch?** Try YouTube, Twitch, Jellyfin, Plex or other sources that work in
Firefox without Widevine DRM. Netflix, Disney+ and Prime Video are unsupported.

| I want to... | Start here |
| --- | --- |
| Join or host a session | [Using a Tank](#using-a-tank) |
| Plan a watch party | [Schedules, reminders and Discord webhooks](#watch-parties-and-discord-webhooks) |
| Try the account and admin screens locally | [Quick start](#quick-start-local-trial) |
| Host Tanks for friends | [Requirements](#requirements) and [production setup](#production-setup) |
| Configure streaming | [Custom viewer](#viewer-diagnostics-optional), [adaptive quality](#adaptive-live-video), [NVIDIA encoding](#nvidia-hardware-encoding-optional) and [TURN](#optional-turn-relay) |
| Record or save clips | [Recording setup and permissions](#recording-optional) |
| Maintain a server | [Configuration](#configuration-reference), [updates](#updating), [backups](#backups) and [troubleshooting](#troubleshooting) |
| Explore the code | [Architecture](#how-it-works), [security model](#security-model), [development](#development) and [project layout](#project-layout) |

## Using a Tank

1. **Join the group.** Use a `FISH-` sign-up code to create a permanent account.
   A `TANK-` link lets someone without an account join one room as a temporary guest.
   Guests can watch, vote and answer ready checks. They cannot control Firefox.
2. **Open a room.** Choose **New Tank** for an immediate session or **Schedule party**
   to invite friends for later. Scheduled parties support weekly dates, reminders and
   automatic opening. Discord announcements are optional.
3. **Invite friends.** Send a direct invitation or share a Tank link. Friends can
   also join from your status when you enable drop-in for the room.
4. **Choose what to watch.** Run a poll for a group vote or open the spinning wheel
   for a random pick. Start a ready check before pressing play.
5. **Finish the session.** Drain the Tank to close it for everyone, or transfer
   ownership if the group wants to keep watching. Idle and maximum lifetime limits
   still apply.

### Friend groups

On the home page, open **Friends** and expand **Friend groups**. Choose **New group**,
name the list, select up to 50 friends and choose **Save group**. You can keep up to
50 private groups on your account across devices. Saving a list sends no invitations.

- When scheduling a party, choose **Add** beside a group to select its members.
  You can combine groups and uncheck individual friends before saving the schedule.
- In a live Tank, hosts and co-hosts can use their own groups under **Invite**.
  Review the usernames and confirm to send. The list skips members already in the
  Tank and friends shown as invited.

Choose **Edit** to rename a group, change its members or delete it. Removing or
blocking a friend removes them from your groups. Editing a group leaves existing
invitations and scheduled guest lists unchanged.

### Tank presets and ownership

Open **Tank settings and presets** under New Tank. Enter a Tank name, optionally set
an HTTP or HTTPS starting address, choose a resolution and frame rate, and set friend
drop-in. Choose **Save preset** to remember these settings on this browser for this
account. Selecting a preset fills the form. **New Tank** starts the session. The
server rejects settings above `TANK_SCREEN`. Local presets survive draining a Tank
and signing out. Avoid putting sensitive links in them and use **Forget** to remove one.

Under **In this Tank**, the host can choose **Make co-host** beside a signed-in
member. Co-hosts can invite their own friends, manage polls and ready checks, and
remove regular viewers, including temporary guests. They cannot remove the host or other co-hosts. The role grants
no additional browser, recording, invite-link or Discord privileges. The host
keeps control of drop-in settings, ownership and co-host assignments.

Choose **Revoke co-host** to remove those permissions without interrupting
playback. Leaving the Tank clears that member's assignment. Transferring ownership
clears all co-host assignments. Invitations already sent remain valid. The admin
activity log records assignments, revocations and removals.

The host can choose **Make host** beside another account in an open Tank. Temporary
guests and members at their hosting limit are ineligible. Both accounts reconnect to
Neko with new permissions. The browser, recording, expiry time and existing invitations
stay in place. Friend drop-in turns off until the new host enables it. Legacy Tanks
with shared passwords must be drained and recreated before using this feature.

### Spinning wheel

Open **Spinning wheel** from the shared Firefox start page or bookmarks bar.
Whoever controls Firefox can enter 2 to 12 distinct choices, one per line, and
select **Spin the wheel**. Everyone watches the same spin through the Tank stream.
The page works offline and displays the winner until you edit the list or spin again.

### Polls and ready checks

Hosts and co-hosts can run one poll and one ready check at the same time from the room panel. Everyone watching, including guests, can respond.

- **New poll** accepts two to six choices. Viewers can change their vote until the poll closes. Everyone sees live totals and their own choice. Final totals stay visible until the next poll.
- **Start ready check** shows who is ready, waiting or needs more time. Leaving the room clears your readiness. Playback stays under manual control.

Polls and ready checks are temporary. Closing the Tank or restarting the server clears both.

### Privacy shutter

In a Tank using the [custom viewer](#viewer-diagnostics-optional), take browser control
and select the **Close shutter** eye icon beside the volume slider in the bottom toolbar. Stop any active recording first.
**Wait for the viewer to confirm that the shutter is closed before typing.**
If confirmation fails, keep sensitive information off screen.

The viewer server stops sending audio and video to every other session, including
admins and new arrivals. It also blocks screen previews, recording starts and
control handoffs. The controller can keep using Firefox. Clear sensitive fields,
dismiss password prompts and select **Resume sharing** when ready. Confirm to
restore the stream. There is no automatic timeout. If the controlling session
is lost and cannot reconnect, drain the Tank and open a new one.

The shutter hides the live stream. Anyone who later controls Firefox may still
access signed-in accounts. Avoid saving passwords or pasting secrets into a
shared clipboard. Sign out before handing off control. The server operator
still has access to the container.

### Theater mode and picture-in-picture

Use **Theater mode** beside the room panel toggle to fill the browser window
with the Tank. The recording badge stays visible. Press Escape or choose
**Exit theater mode** at the top to restore your previous panel layout.

With the [custom viewer](#viewer-diagnostics-optional) and a supported browser,
choose **Picture-in-Picture** in the viewer's lower
right corner to float video above other applications. Keep the Tank tab open.
Use **Return video to Tank** or the floating window's close control to return.
The floating window shows only the video. Room controls and recording status
stay in the FishTank tab.

## Quick start (local trial)

Install Docker with Compose v2 first. This runs the app, accounts, friends and admin UI on your own machine without a domain.
**Tanks need the reverse-proxy setup in [Production setup](#production-setup)**, because they
are served from a separate origin through Caddy.

```sh
git clone https://github.com/MMajor87/FishTank.git
cd FishTank
cp .env.example .env
```

Edit `.env` for local HTTP:

```ini
APP_ORIGIN=http://localhost:3080
COOKIE_SECURE=false
```

Start it and get the first admin code:

```sh
docker compose up -d --build
docker logs fishtank-app        # look for "No accounts exist yet ... one-time code"
```

Open <http://localhost:3080>, choose **Create account**, and use that code as the
**Sign-up code**. The first account becomes the admin. The bootstrap code is valid for 24
hours and is printed again (as a new code) on every restart until an account exists.

---

## How it works

```text
                        ┌──────────────────────── Docker host ────────────────────────┐
 Browser ──HTTPS 443──► │ Caddy ──fishtank.example.com──► fishtank-app :3000          │
                        │   │                               │  API, web UI, WebSocket,  │
                        │   │                               │  orchestrator, SQLite     │
                        │   │                               ▼                          │
                        │   │                      fishtank-docker-gate (allowlist)    │
                        │   │                               │                          │
                        │   │                               ▼  /var/run/docker.sock    │
                        │   └─tanks.example.com/<id>/──► tank-<id> (Neko + Firefox)    │
                        │        forward_auth → app          ▲                          │
 Browser ──UDP 590xx──────────────────────────────────────────┘  WebRTC media          │
                        │ fishtank-egress: iptables rules keeping Tanks off the LAN    │
                        └──────────────────────────────────────────────────────────────┘
```

| Component | What it does |
| --- | --- |
| **fishtank-app** | Node 24 + TypeScript (Fastify) API, the React web UI, live WebSocket notifications, and the orchestrator that starts, watches and reaps Tanks. Data lives in SQLite (`node:sqlite`) on the `fishtank-data` volume. |
| **fishtank-docker-gate** | The app's only route to Docker. A small proxy (`docker-gate/policy.mjs`) that only creates containers matching a strict Tank template and only touches containers labelled as Tanks. Exec, volumes, networks, builds and other containers are refused. |
| **fishtank-egress** | Runs in the host network namespace and adds `DOCKER-USER` iptables rules so Tanks reach the internet and DNS, but not private addresses (LAN, router, Docker host, other containers) except an explicit allowlist. |
| **fishtank-recorder** (optional) | MediaMTX receives RTMP streams from Tanks. FFmpeg prepares seekable MP4 files for playback through the app. Enable the [recording profile](#recording-optional) to use it. |
| **tank-\<id\>** | A [Neko](https://github.com/m1k1o/neko) browser container per room, created on demand. Not in the compose file. |
| **Caddy** (yours) | TLS termination and routing. Serves the app on one hostname and the Tanks on a second hostname, checking every Tank request with the app (`forward_auth`) first. |

**Docker networks** (created by the compose file with fixed subnets):

| Network | Subnet | Members |
| --- | --- | --- |
| `fishtank-edge` | `10.88.1.0/24` | app, Caddy |
| `fishtank-tanks` | `10.88.2.0/24` | app (`.2`), Caddy (`.3`), Tanks (`10.88.2.128/25`) |
| `fishtank-internal` | `10.88.3.0/24`, internal | app, docker-gate |

**Tank lifecycle:** the host names a Tank. The app checks quotas, takes a free UDP port from
the pool and starts `tank-<uuid>` through the gate, with CPU, memory and PID limits, no
volumes and dropped capabilities. Members open it in an iframe on the Tank origin. Each
person gets their own Neko login with their own permissions (the host is the Neko admin,
guests can never take control), and passwords never reach the browser. A Tank closes when
the host drains it, when nobody has been connected for `TANK_IDLE_MINUTES`, after
`TANK_MAX_HOURS`, or when an admin closes it. On startup the app reconciles Docker against
the database and removes orphaned Tanks.

A fuller design write-up, including past security reviews, is in [docs/PLAN.md](docs/PLAN.md).

---

## Requirements

- **Docker** with Compose v2: Docker Desktop on Windows or macOS, or Docker Engine on Linux.
  The egress firewall uses `iptables-nft` inside the Docker host, which is what Docker
  Desktop's VM and most current Linux distributions use. See [Troubleshooting](#troubleshooting)
  if your host uses legacy iptables.
- **CPU.** The default viewer uses software VP8 encoding. Budget about **6 CPU threads and 3 GB RAM
  per Tank** at 720p30; 2 CPUs gave choppy video and dropped audio in testing. A 16-thread
  machine runs 2–3 Tanks comfortably.
- **A public IPv4 address** (not CGNAT) or another way to receive inbound UDP. WebRTC media goes
  straight to the host on one UDP port per Tank.
- **A domain name** with two hostnames pointing at your public IP: one for the app and one for
  the Tank browsers (a wildcard record covers both). Dynamic DNS is fine.
- **Caddy v2 running in Docker** (or another reverse proxy that supports `forward_auth`-style
  subrequests and WebSockets, which you'd configure yourself).
- For development only: Node.js 24+.

---

## Production setup

### 1. DNS

Create records pointing at your public IP, for example:

| Record | Value |
| --- | --- |
| `fishtank.example.com` | your public IP (the app) |
| `tanks.example.com` | your public IP (Tank browsers) |

A wildcard `*.example.com` works too. If your IP changes, run a dynamic DNS updater.

### 2. Router port forwards

Forward to the Docker host:

| Port | Protocol | Purpose |
| --- | --- | --- |
| 80, 443 | TCP | Caddy (HTTPS + Let's Encrypt) |
| 59000–59009 | UDP | WebRTC media, one port per Tank (`TANK_UDP_PORTS`) |

The UDP range must be at least `MAX_TANKS` ports wide.

### 3. Host firewall

Allow the same ports inbound on the host's firewall.

**Windows (Docker Desktop):** Docker Desktop's automatic firewall rules may only cover the
*Public* profile. If your network is set to *Private*, add a rule yourself in an
**elevated** PowerShell:

```powershell
New-NetFirewallRule -DisplayName "FishTank Tanks UDP 59000-59009" -Direction Inbound `
  -Protocol UDP -LocalPort 59000-59009 -Action Allow -Profile Any
```

Connections from the host machine itself skip the firewall, so test from a phone on mobile
data or from another network.

### 4. Configure FishTank

```sh
cp .env.example .env
```

At minimum, set:

```ini
APP_ORIGIN=https://fishtank.example.com
TANK_ORIGIN=https://tanks.example.com
TANK_PUBLIC_HOST=example.com          # any name/IP that resolves to your public IPv4
TZ=America/New_York                   # logs + backup filenames
TANK_TIMEZONE=America/New_York        # Tank browser clock; match your IP's location
```

If Tanks should reach media servers on your LAN (Jellyfin, Plex…), allow them explicitly and,
optionally, add start-page tiles for them:

```ini
TANK_ALLOW_DESTINATIONS=192.168.1.50:8096 192.168.1.50:32400
TANK_START_TILES=[{"title":"YouTube","url":"https://www.youtube.com/"},{"title":"Jellyfin","url":"http://192.168.1.50:8096/"}]
```

Use **LAN IP addresses** in both, not hostnames that resolve to public addresses. Everything
else in private address space stays blocked.

See the full [Configuration reference](#configuration-reference).

### 5. Start the stack

```sh
docker compose up -d --build
docker compose ps                 # app should become "healthy"
docker logs fishtank-app          # first-run admin code
```

This creates the `fishtank-edge`, `fishtank-tanks` and `fishtank-internal` networks, which
Caddy joins in the next step. The app pulls the Neko image on startup (and again daily), so
the first start can take a minute.

> **Subnet clash?** If `10.88.1.0/24`–`10.88.3.0/24` are already in use, change them in
> `docker-compose.yml` and keep these in sync: `TRUST_PROXY` (the edge subnet), the app's
> `ipv4_address` and `ip_range` on the Tank network, the egress `TANK_SOURCE_RANGE`, and
> Caddy's fixed address.

### 6. Reverse proxy (Caddy)

1. Attach your Caddy container to the FishTank networks. In **Caddy's** compose file:

   ```yaml
   services:
     caddy:
       networks:
         default: {}
         fishtank-edge: {}
         fishtank-tanks:
           ipv4_address: 10.88.2.3   # outside the Tank range 10.88.2.128/25
   networks:
     fishtank-edge:
       external: true
     fishtank-tanks:
       external: true
   ```

2. Add the two site blocks from [`caddy/fishtank.caddy`](caddy/fishtank.caddy) to your
   Caddyfile, replacing `fishtank.example.com` and `tanks.example.com` with your own names
   (also in the `frame-ancestors` header).

3. Validate and reload:

   ```sh
   docker exec <caddy-container> caddy validate --config /etc/caddy/Caddyfile
   docker compose up -d          # in Caddy's project, to join the networks
   docker exec <caddy-container> caddy reload --config /etc/caddy/Caddyfile
   ```

What the blocks do:

- **App site:** proxies everything to `fishtank-app:3000`, except `/auth/*`, which returns 404.
  That endpoint is for Caddy's internal subrequests only.
- **Tank site:** only accepts `/<uuid>/...` paths. Each request first goes to
  `forward_auth fishtank-app:3000 /auth/tank/<uuid>`, which checks the per-Tank pass cookie,
  membership and that the Tank is open. Only then is it proxied to `tank-<uuid>:8080`.
  `Connection`/`Upgrade` headers are stripped from the auth subrequest so WebSockets work.

### 7. Create the admin account

Open `https://fishtank.example.com`, choose **Create account** and use the one-time code from
`docker logs fishtank-app`. Then:

- Turn on **2FA** for the admin account (Account page). It's strongly recommended.
- Make `FISH-` sign-up codes for friends from the home page (members get 5 active codes;
  admins have no limit).
- Start a Tank, then check that video plays for someone **outside** your network.

---

## Configuration reference

All settings go in `.env`. Defaults apply when a variable is unset.

### App

| Variable | Default | Description |
| --- | --- | --- |
| `APP_ORIGIN` | `http://localhost:5173,http://localhost:3000` | Comma-separated origins allowed to make state-changing requests (CSRF guard). The first is used in invite links. Set it to your public HTTPS URL. |
| `TRUST_PROXY` | off | CIDR(s) of the reverse proxy, so the app trusts `X-Forwarded-For` (real client IPs for rate limits and sessions). `10.88.1.0/24` with the default compose file. |
| `SESSION_DAYS` | `30` | Sliding session lifetime. |
| `COOKIE_SECURE` | `true` | Set to `false` only for plain-HTTP local tests. |
| `TZ` | `UTC` | Time zone for logs and backup filenames (read by `docker-compose.yml`). |
| `BACKUP_DIR` | unset (off) | Directory for nightly SQLite backups. The compose file mounts `./backups` at `/backups`. |
| `BACKUP_KEEP` | `14` | Number of backups to keep. |

### Tanks

| Variable | Default | Description |
| --- | --- | --- |
| `TANK_ORIGIN` | `http://localhost:8081` | Public origin for Tank browsers. **Must be a different hostname from the app**, which keeps Tank pages away from app cookies. |
| `TANK_PUBLIC_HOST` | `127.0.0.1` | Hostname or IP viewers use for WebRTC media. Resolved to a single IPv4 address when each Tank starts (Neko's NAT 1:1 mapping needs one IP), so DDNS names work. |
| `TANK_UDP_PORTS` | `59000-59009` | UDP port pool, one port per Tank. Also passed to the Docker gate, which refuses any other port. |
| `MAX_TANKS` | `4` | Concurrent Tanks across the server. |
| `TANKS_PER_HOST` | `1` | Concurrent Tanks one user can host. |
| `TANK_CPUS` | `6` | CPU limit per Tank (the gate caps it at 8). |
| `TANK_MEMORY_GB` | `3` | Memory limit per Tank (the gate caps it at 6). |
| `TANK_SCREEN` | `1280x720@30` | Neko desktop resolution and frame rate. 1080p roughly doubles the CPU cost. |
| `TANK_IMAGE` | `ghcr.io/m1k1o/neko/firefox:3` | Neko image. The start page, bookmarks and browser tweaks are written for Firefox. |
| `TANK_IDLE_MINUTES` | `15` | Close a Tank after this long with no one connected. |
| `TANK_MAX_HOURS` | `8` | Maximum Tank lifetime. |
| `TANK_PREVIEW_MINUTES` | `10` | How often to refresh each Tank's home-page screenshot (`0` = off). Kept in memory only. |
| `TANK_ALLOW_DESTINATIONS` | empty | Space-separated `ip:port` (TCP) LAN services Tanks may reach. All other private addresses are blocked. Applied by the egress container. |
| `TANK_START_TILES` | YouTube only | JSON array of `{"title","url"}` shown on the Tank start page and bookmarks bar. |
| `TANK_TRUSTED_SITES` | empty | Space-separated domains where Firefox tracking protection and uBlock Origin are disabled (Twitch's login needs this). |
| `TANK_WEBGL_GPU` | an NVIDIA string | `vendor\|renderer` the Tank's Firefox reports through WebGL instead of the software renderer, which some login bot checks reject. Empty = report the real one. |
| `TANK_TIMEZONE` | `TZ` | Tank browser time zone. Match it to your public IP's location, because some sites flag mismatches. |

Changing `TANK_ALLOW_DESTINATIONS` or `TANK_UDP_PORTS` needs the services that read them
recreated:

```sh
docker compose up -d app docker-gate egress
```

### Watch parties and Discord webhooks

Choose **Schedule party** on the home page. Enter the date in your browser's local time
zone, duration, message and optional saved Tank preset. Weekly scheduling creates up to
eight separate dates that you can move or cancel individually. The server stores a copy
of the preset for each date, including the starting URL. Avoid private tokens in URLs.
Without a preset, scheduled Tanks start with friend drop-in off.

Selected friends see the party in FishTank and receive a Tank invitation when it opens
if they are still friends. Connected hosts and invitees can receive reminders 24 hours,
60 minutes, 30 minutes and 15 minutes before the event. Only future reminders are queued.
You can open a Tank manually from 15 minutes before the start or set it to open
automatically at the start or 5 or 10 minutes before. Capacity, maintenance, idle and
lifetime rules still apply. Automatic opening retries until 15 minutes after the start
or the event ends, whichever comes first. A Tank can close early if nobody joins.

**Discord is optional.** Scheduling works without any Discord credentials.

1. In the destination Discord channel, open **Edit Channel → Integrations → Webhooks**.
   Create a webhook and copy its URL. Choose a private channel if appropriate.
2. Set `DISCORD_WEBHOOK_URL` in the server's `.env` file to the copied
   `https://discord.com/api/webhooks/…` URL. Keep this credential secret. Confirm the
   first `APP_ORIGIN` is the public FishTank address that invitees can open.
3. Keep `DISCORD_ALLOW_MEMBERS=false` for admin-only posting or set it to `true` to
   allow all registered hosts to post. To offer an optional admin-only role mention,
   set `DISCORD_ROLE_ID` to a numeric role ID. No roles are mentioned by default.
4. After installing these changes, recreate the app with `docker compose up -d --build app`.
   **Admin → Discord announcements → Send test message** posts to the configured channel.
   The admin activity log records delivery results without the webhook URL or invite code.

Check **Announce in Discord** when scheduling. Each date gets its own announcement
with a Discord-localized time. The original is edited when the date changes, the Tank
opens, or the event ends or is cancelled. Reminders and the opening alert are separate
posts. Earlier reminder posts remain in the channel. A role mention applies to new posts
for that event. Change the posting channel by replacing the webhook. Previously scheduled
events will not automatically post to a different webhook ID.

The default link goes to FishTank without granting Tank access. Hosts can opt in to
posting a live invite for signed-in accounts or for accounts and temporary guests.
These links can be forwarded, have up to 20 uses, omit screenshot previews, and expire
with the Tank. To send an invite from an existing Tank, use **Invite link → Discord invite**.
Use **Active links** to revoke it. Revoking a link does not remove people already inside.

Schedules and queued deliveries survive server restarts. Temporary webhook failures
retry up to four times. A delivery can appear twice if Discord accepted the post but
the confirmation was lost. FishTank does not need a bot or a public Discord callback.

## Streaming and recording

The default Firefox image supports shared browsing, the spinning wheel and FishTank
room controls. Build the [custom viewer](#viewer-diagnostics-optional) for compact
controls, picture-in-picture, connection statistics and adaptive video. NVIDIA
encoding and recording each require additional setup.

### Optional TURN relay

FishTank can supply browsers with an external [coturn](https://github.com/coturn/coturn/wiki/turnserver)
relay using TURN REST authentication. Direct ICE candidates remain available.
Leave both settings unset for direct-only operation. To enable relay candidates,
configure your relay for shared-secret authentication, then set both values in
the app's private `.env` file. Replace the example host and secret.

```dotenv
TANK_TURN_URLS=turn:relay.example.com:3478?transport=udp,turns:relay.example.com:443?transport=tcp
TANK_TURN_SECRET=replace-with-your-relay-shared-secret
```

Use a relay with a valid TLS certificate for `turns:`. The example assumes a
dedicated TLS listener on port 443. The relay must reach the Tank's advertised
address and UDP port. Keep existing Tank UDP forwarding. Restrict the relay's
permitted peers to the Tank host where possible and set usage limits. Relay
traffic uses the relay's bandwidth. Keep clocks synchronized.

Run `docker compose up -d --build app` after configuration. New Tanks get a
temporary username and password through [Neko's frontend ICE settings](https://neko.m1k1o.net/docs/v3/configuration/webrtc).
The shared key stays with the app and relay. Viewers can reuse a Tank credential
until its original scheduled expiry plus one minute, even if they leave early.
Avoid sharing container logs or inspection output. Rebuild the local viewer to
see **Route** under **Connection**. The preflight check does not test TURN.

Run `npm run test:turn` with Docker and Edge to exercise authenticated TCP relay
playback using disposable credentials and a temporary coturn container. This
test does not require a production relay or validate its TLS certificate.

### Connection preflight

Use **Check connection** under **Your Tanks** or on a guest invitation before
joining. It checks the app health endpoint, opens a short-lived same-origin
WebSocket, checks the expected video codec when the browser reports support,
and sends a test message between two local WebRTC peers. It does not use a guest
pass, request camera or microphone permissions, or contact an external test server.

The checks time out after six seconds. Follow the suggested fix and choose
**Check again**, or join anyway. A successful check cannot confirm bandwidth,
the Tank hostname or the route to a specific Tank's UDP port. Use **Connection**
inside the viewer to check actual playback.

### Viewer reconnection

Rebuild the app and the local viewer image to enable automatic recovery. If the
viewer reports a dropped WebRTC connection, FishTank gives Neko 12 seconds to
recover. If playback stays disconnected, FishTank rechecks access and requests a
fresh one-time ticket for that viewer. It leaves the Tank and other viewers running.
A replacement viewer starts with Auto quality. The stock image retains Neko's own
reconnection behavior.

While offline, the viewer waits for connectivity. After four unsuccessful automatic
attempts, use **Retry now**. Closing the Tank, leaving the page or losing membership
stops the retries.

### Adaptive live video

The rebuilt local viewer enables automatic quality for each WebRTC viewer on both
CPU and NVIDIA. Build and select the local image using the viewer diagnostics
instructions below. Rebuild the app too. Changes take effect for new Tanks.
Set `TANK_ADAPTIVE=false` in `.env` and recreate the app to use fixed quality.
The stock Firefox image keeps its existing settings.

In an adaptive Tank, open **Connection > Quality** to choose **Auto**, **High**,
**Medium** or **Low**. Auto shows the current level and adjusts to your connection.
A fixed selection applies only to your viewer and lasts until you change it or
reload the page. Choose Auto again to resume adaptation. Fixed-quality Tanks
hide this menu.

| Live level | Resolution | Frame rate | Target video bitrate |
| --- | --- | --- | --- |
| High (initial) | Tank screen | Tank rate | 4 Mbps |
| Medium | Up to 540p | Up to 30 fps | 1.8 Mbps |
| Low | Up to 360p | Up to 15 fps | 650 kbps |

Neko uses WebRTC feedback to lower quality on constrained connections and raise
it after recovery. Each viewer keeps the same shared desktop. Open **Connection**
to see the received resolution and bitrate. Audio and recordings use separate
pipelines. A Tank can use up to three live encoders plus one recording encoder,
so simultaneous quality levels can increase CPU or GPU usage.

The viewer build checks the bundled client's video request before enabling auto
selection. If Neko changes that request, review `viewer/auto.py` before updating.
`npm run test:containers` checks the negotiated offer, selection in both directions
and recording recovery. It sends explicit selection requests to test ordering.

For automatic switching, run `npm run test:adaptive` with Docker GPU access,
Edge (or set `BROWSER_CHANNEL`), and localhost UDP port 59484 available.
It starts a temporary viewer, signs in two independent browser contexts, and
limits one viewer to 1.25 Mbps using a local UDP relay. It checks decoded frame
counts and resolution during initial playback, congestion and recovery. The
unrestricted viewer should stay at 720p throughout. A sudden bandwidth drop
can briefly freeze playback while the estimator reacts and a keyframe arrives.

### NVIDIA hardware encoding (optional)

CPU encoding is the default. On a Docker host with NVIDIA GPU access and H.264
NVENC support, build the viewer with `docker build --pull -t localhost/fishtank-viewer:dev viewer`.
Set both lines in `.env` and run `docker compose up -d --build docker-gate app` during maintenance.

```dotenv
TANK_IMAGE=localhost/fishtank-viewer:dev
TANK_ENCODER=nvenc
```

Each new Tank requests one GPU, exposing the NVIDIA driver to the browser container.
Live video starts at 4 Mbps using H.264. Recording uses a separate H.264 session with
`RECORDING_VIDEO_KBPS`. The x264 preset only applies on CPU. Audio stays on CPU.
See [Neko capture configuration](https://neko.m1k1o.net/docs/v3/configuration/capture)
for pipeline details. Rebuild the local viewer regularly for browser security fixes.

If Docker rejects the GPU launch, the app logs a warning and retries on CPU.
The viewer also tests encoding at the requested resolution before starting Neko.
Check `docker exec tank-<id> grep FishTank /var/log/neko/neko.log` for probe results.
The probe reserves no sessions. Other Tanks can exhaust capacity after startup.

If NVENC reports an error or stops returning frames, the local viewer's
`ftenc` GStreamer plugin retries the pending video frames on x264. It keeps the
same Tank, browser, WebRTC peer and recording pipeline. The switch can briefly
pause video. The encoder retains up to six pending frames and waits up to 750 ms
at that limit. The recording muxer allows 1.2 seconds of extra buffering to
keep audio and video aligned. Healthy active streams continue unchanged. New
streams in that Neko process use CPU after the first failure. Docker session
reservations remain until the Tank closes.

Run `npm run test:failover` with Docker GPU access and Edge. It builds a temporary
test viewer that injects a live encoding error and stalls the recording encoder.
It checks that the browser continues decoding on its original peer and that saved
files decode with increasing timestamps. A full driver or process crash, or an
overloaded CPU, can still interrupt playback.

Set `TANK_ENCODER=cpu`
and recreate the app and gate to revert for new Tanks.

To verify in isolation from PowerShell, run
`$env:TANK_ENCODER='nvenc'; npm.cmd run test:containers` in a fresh shell.
Use `$env:TEST_NVENC_FALLBACK='1'; npm.cmd run test:containers` to test the
same viewer without GPU access. These checks exercise recording and validate the
startup selection. Check live playback separately with a browser.

### GPU monitoring and session budget

For NVIDIA hosts, add `COMPOSE_PROFILES=gpu` to `.env` and run
`docker compose build app` followed by `docker compose up -d app gpu-monitor`.
The optional monitor runs the app image with NVIDIA utility access on the internal
network. It has no published port, Docker socket or app credentials. The admin
page shows GPU and encoder load, VRAM and the driver-reported active session count.
Windows drivers may undercount sessions. A zero count with positive encoder load
appears as unavailable. If the monitor stops, reservations still work.

Set `TANK_GPU_SESSIONS` in `.env` and recreate the app to cap NVENC assignments.
The default of 0 leaves the existing startup probe in charge. Choose a budget
that leaves room for other applications. For example, 8 allows two adaptive,
recording-capable Tanks with four sessions each. Fixed quality needs one live
session and adaptive quality needs three. Recording support adds one per Tank.
The app compares the larger of reserved and reported sessions with the budget
before launching. It uses CPU if the next Tank would exceed the limit or the
reservation list is unavailable. Existing Tanks are unaffected.

Reservations are estimates for the lifetime of running GPU containers, including
idle streams and containers that fell back to CPU internally. Docker labels persist
across app restarts. This is a single-host, single-app budget, not a hardware lock.
External applications can still consume sessions after the startup check.

### Viewer diagnostics (optional)

Build the local Firefox variant with `docker build --pull -t localhost/fishtank-viewer:dev viewer`.
Set `TANK_IMAGE=localhost/fishtank-viewer:dev` in `.env` and run
`docker compose up -d --build docker-gate app` during maintenance. New Tanks start in compact view.
The bottom bar keeps playback, volume and available browser controls. Choose
**More tools** (menu icon on phones) for Neko's full member list, control handoff,
room locks and settings. **Compact view** returns to the same stream. FishTank's
room panel still handles invitations, co-hosts, removals and recordings.

Open **Connection** (signal bars on phones) at the lower right to sample round-trip time,
video resolution, bitrate, cumulative packet loss and dropped frames every two seconds.
The numbers stay in the viewer's browser. A dash means no measurement yet.

The custom build compiles the Neko server and plugins from the pinned v3.2.0
source revision in `viewer/Dockerfile` with FishTank's shutter changes. The first
build needs GitHub and Go module downloads. Updating the Firefox base image does
not update the pinned server. Review the patch and run `npm run test:turn` and
`npm run test:containers` when changing that revision.

This local tag skips the daily registry refresh. Repeat the build with `--pull` to
pick up upstream patches. Remove the override and recreate both services to return
to the stock image and automatic updates.

### Recording (optional)

Off by default. An admin in the Tank chooses who can replay the recording before pressing
**Record**. Existing recordings and the default choice allow every signed-in account.
Other choices are the accounts in the Tank at the start, or the recording admin and
selected friends. Membership and friendship changes after recording starts do not change
this audience. Restricted recordings and their clips are unavailable in shared Tank playback,
including to the recording admin. Eligible accounts can play them in their personal library.

| Variable | Default | Meaning |
| --- | --- | --- |
| `COMPOSE_PROFILES` | empty | Set to `recording` to start the recorder container. |
| `RECORDING_ENABLED` | `false` | `true` turns on the app and firewall side. Set this **and** `COMPOSE_PROFILES`. |
| `RECORDING_KEEP_DAYS` | `7` | Days after a recording **ends** before it is wiped. |
| `RECORDING_MAX_HOURS` | `TANK_MAX_HOURS` | Longest single recording. |
| `RECORDING_VIDEO_KBPS` / `RECORDING_AUDIO_KBPS` | `2500` / `128` | Recording bitrates. 2500 kbps is about 1.2 GB per hour. |
| `RECORDING_PRESET` | `veryfast` | x264 speed preset. Slower presets give smaller files but use more of the Tank's CPU. |
| `RECORDINGS_PATH` | empty | A host folder for recordings, e.g. `D:/FishTank/recordings`, instead of the `fishtank-recordings` Docker volume. On Linux it must be writable by uid 1000. |
| `RECORDING_QUOTA_GB` | `0` | Optional soft quota in GiB. Zero disables it. Counts raw and ready files. Stops live recordings on the next watchdog check and blocks new recordings and clips at the limit. Concurrent writes and finalization can temporarily exceed it. |
| `RECORDING_PRUNE_OLDEST` | `false` | With a quota, opt in to **permanent early deletion** of the oldest finished recordings and clips at startup and hourly until saved files alone are below the limit. A single oversized recording can be deleted. |
| `RECORDING_MIN_FREE_GB` | `10` | Below this reserve, refuse new recordings and clips, and stop active recordings at the next watchdog check (normally every 5 seconds). Leave room for finalizing files. |
| `RECORDING_CLIP_SECONDS` | `60` | Length of a clip ("Clip the last minute"). |
| `RECORDING_TANK_URL` | `http://10.88.2.2:3001` | Where a Tank's browser opens recordings shared to it ("Watch together"). Change it only with the Docker subnets. |

Only Tanks opened after recording is turned on can be recorded, because the recording settings
are fixed when a Tank starts. Encoder settings apply to Tanks opened after the change.

**Clips.** While a Tank is being recorded, an account in it with replay access can press
**✂ Clip the last minute**. The last 60 seconds are saved as their own short recording, marked
**CLIP**. It inherits the recording's audience, is listed under Recordings, and is wiped after
`RECORDING_KEEP_DAYS` like the rest. A clip is about 20 MB. The recorder cuts it from what it has
already saved, without re-encoding, so it costs no extra CPU. Clipping only works while
recording, so it can't reach back to before Record was pressed.

**Watch together.** Any unrestricted finished recording can be played inside any open Tank, so everyone there
watches it on the Tank's screen, guests included, with the usual control. In the Tank's browser,
**Recordings** on the bookmarks bar lists them all. Tanks opened before recording was turned on
have no bookmark, so type `http://10.88.2.2:3001` in their address bar. Accounts can also press
**Open in Tank** (in the Tank's side panel or on a recording's page), and the recording opens on
the Tank's screen by itself. That page answers only open Tanks, so its links don't work anywhere else.

**Disk space.** Recordings go in the `fishtank-recordings` Docker volume, or in the host folder
set by `RECORDINGS_PATH` (use it to put them on a bigger drive). At the default bitrates
a recording takes about **1.2 GB per hour** (a quiet screen takes less). Plan for the most you
expect to record within `RECORDING_KEEP_DAYS`. For example, 3 hours a night kept for 7 days is
about 25 GB. When free space drops below `RECORDING_MIN_FREE_GB`, new recordings are refused.
The Admin page shows how much space recordings use and how much is free. Recordings are not in
the nightly backups.

**CPU.** Recording encodes the Tank's screen a second time, inside the Tank. That costs about
0.7–1.5 extra cores while recording, which `TANK_CPUS=6` covers.

**Privacy.** Turning recording on changes what people can expect from FishTank: normally nothing
in a Tank outlives it.

- A recording keeps everything on the Tank's screen: signed-in accounts, emails, chat windows and
  anything typed where it shows. Only the Tank's own sound is recorded, not your microphones or
  voice chat in other apps.
- Everyone in a Tank sees a red **REC** badge while it's recorded, with a message naming the
  admin who started it. People opening an invite link are warned before they join.
- Only accounts in the selected audience have personal replay access. Anyone who watches can
  save their own copy, as with any web video, so a wipe only deletes the server's copy.
- Tell the people you invite that you have recording turned on.

**Other people's content.** Recording your own media (for example your Jellyfin or Plex library)
is up to you. Recording streaming services such as YouTube, Twitch or Netflix usually breaks
their terms of service and may infringe copyright. Whether you allow it on your server is your
decision and your responsibility.

---

## Operations

### Everyday commands

```sh
docker compose up -d --build      # start / apply changes
docker compose logs -f app        # app logs
docker compose ps                 # health
docker ps --filter name=tank-     # running Tanks
docker compose down               # stop the stack
```

Tank containers aren't part of the compose project, so `docker compose down` leaves running
Tanks behind (and can't remove `fishtank-tanks` while they're attached). Close them from the
Admin page first, or remove them directly:

```sh
docker rm -f $(docker ps -aq --filter label=fishtank.managed=true)
```

If the app restarts while Tanks are running, it reconciles on startup: containers with no open
Tank are removed, and open Tanks with no container are marked closed.

### Updating

Finish active recordings before updating. Compose may restart the app or recorder.
Keep your existing `.env` settings so Compose uses the same profiles and storage paths.

```sh
git pull --ff-only
docker compose config -q
docker compose up -d --build
docker compose ps
```

Check that the app becomes healthy and that the Docker gate and egress services are running.
If recording is enabled, check the recorder too. After changing the MediaMTX image, verify
that only RTMP (1935) and playback (9996) are enabled, then record a short Tank session
and try seeking in the saved video.

Database migrations run automatically on startup. FishTank refreshes the stock Neko
image on startup and daily. If you use `localhost/fishtank-viewer:dev`, rebuild it
after pulling changes to `viewer/` and periodically for upstream Firefox updates.

```sh
docker build --pull -t localhost/fishtank-viewer:dev viewer
```

Open a new Tank to check viewer changes and Firefox bookmarks. Existing Tanks keep
their current browser image and start page until they close.

### Backups

With `BACKUP_DIR` set, the app writes `./backups/fishtank-<timestamp>.sqlite` once a day and
keeps the newest `BACKUP_KEEP`. Backups contain **password hashes, TOTP secrets and the app's
signing keys**. Keep them private and copy them off the machine regularly.

Before rotating older backups, FishTank restores each new snapshot to a temporary copy
and checks SQLite integrity, foreign keys, and access to the users table. Allow space for
two extra database copies during backup. Failed checks are logged and leave older backups intact.

To restore one:

```sh
docker compose stop app
docker run --rm -v fishtank-data:/data -v "$PWD/backups:/backups" alpine sh -c \
  'rm -f /data/fishtank.sqlite-wal /data/fishtank.sqlite-shm && cp /backups/<file>.sqlite /data/fishtank.sqlite && chown 1000:1000 /data/fishtank.sqlite'
docker compose start app
```

### Moving to another machine

Copy the project folder (with `.env`) and restore the `fishtank-data` volume, or a backup as
shown above. Then update DNS, port forwards and the host firewall. Tanks are ephemeral, so
there is nothing else to move.

### Admin tasks

The **Admin** page (`/admin`) shows live Tanks with CPU and memory use (close any of them),
all accounts with online, 2FA and last-seen status (disabling an account signs it out, drains
its Tanks and removes it from others' Tanks), every sign-up code, live guests, and an invite
log.

Before an upgrade, choose **Start maintenance**. This pauses Tank creation for everyone,
including admins. Existing Tanks remain accessible and invitations still work. Wait for
the live Tank count to reach zero and recordings to finish processing before restarting
services. Maintenance persists in SQLite until an admin chooses **End maintenance**.

The admin-only **Activity log** shows the latest 100 of 1,000 stored events, including
account changes, admin sign-up code actions, host transfers, Tank closures, recording
actions and maintenance changes. At startup the server compares Tank limits,
screen settings, recording enablement, retention and disk limits against the previous
startup. The log stores usernames and object IDs without sign-up codes or stream keys.

**Resource history** collects one sample per minute even when the dashboard is closed.
It keeps seven days of aggregate Tank CPU, memory and combined incoming and outgoing
network traffic, plus the size of finished recordings and clips. These measurements
exclude the rest of the Docker host. The last hour, day and week use one-, ten- and
sixty-minute averages respectively. Peak refers to the highest displayed average.
Tap a chart or move the slider to inspect an interval. Missing samples appear as gaps,
including network readings before two comparable counter samples are available.

On phones, open **Menu** for recordings, account settings, admin tools and sign-out.
Use **Hide room panel** to collapse the controls beneath a Tank. Touch devices show
friend actions next to eligible members in the room.

---

## Security model

FishTank is built to sit on the public internet for a **trusted group of friends**. Anyone in
a Tank can see whatever is logged in there. Treat the Tank as a shared screen and don't log in
to personal accounts you wouldn't share with the room. Control is locked to the host by default.

- **Accounts:** invite-only (`FISH-` codes, hashed, single-use, expiring), argon2id password
  hashing, server-side sessions in `HttpOnly; Secure; SameSite=Lax` cookies, `Origin` checks on
  state-changing requests, generic login errors, optional TOTP 2FA with recovery codes.
- **Rate limits:** login (per username plus a global failure cap), registration, and guest joins
  (per client IP).
- **Guests:** a default-deny API allowlist, watch-only Neko permissions, and deletion when they
  leave, disconnect for 2 minutes, are removed, or the Tank closes.
- **Tank isolation:** a separate origin, `forward_auth` on every request, per-person Neko logins
  whose passwords never reach the browser (a single-use 60-second ticket is exchanged
  server-side), and `frame-ancestors` limited to the app.
- **Containers:** Tanks run with `no-new-privileges`, dropped `NET_RAW`/`MKNOD`/`AUDIT_WRITE`,
  CPU, memory and PID limits, and no host mounts. The Docker gate enforces this template, so
  even a compromised app can't start anything else. The gate is read-only, has no
  capabilities and is reachable only on an internal network.
- **Network:** the egress firewall blocks Tanks from `10/8`, `172.16/12`, `192.168/16`,
  `100.64/10` and `169.254/16` except `TANK_ALLOW_DESTINATIONS`. Its rules stay in place if the
  egress container stops (fail closed) and are re-applied if Docker resets them.
- **Recording (when on):** a Tank can send video only to the recorder's RTMP port. The recorder
  accepts a stream only after the app confirms the recording is live, the stream key is right
  (a new random key for every recording), and the stream comes from the Tank range. The recorder can't reach the
  internet or your LAN; it can only call the app. Its playback server (used to cut clips) accepts
  only the app, with a secret that lives in the app's memory, and Tanks can't reach its port. Recordings are served only to signed-in
  accounts, never cached, and wiped when they expire.

**Recommendations:**

- Turn on 2FA for admin accounts.
- Don't attach other services to `fishtank-tanks`. Reach them by LAN IP through the allowlist.
- Keep `.env` and `backups/` private. Both are git-ignored.

---

## Development

```sh
npm ci
cp .env.example .env              # dev server reads ../../.env if present
npm run dev:server                # API on http://127.0.0.1:3000 (node --watch)
npm run dev:web                   # Vite on http://localhost:5173, proxies /api
```

For dev, set `APP_ORIGIN=http://localhost:5173` and `COOKIE_SECURE=false`. Starting Tanks from
a dev server needs Docker access (unset `DOCKER_HOST` uses the local socket or pipe) and the
proxy setup above.

```sh
npm test                          # server and Docker gate tests
npx playwright install chromium    # once for browser tests
npm run build && npm run test:browser  # isolated app on port 39723, simulated Tank and recorder
docker build -t fishtank-app:local .   # prepare the runtime image before container checks
npm run test:containers                # real Neko, MediaMTX, FFprobe and FFmpeg
node --test docker-gate/policy.test.mjs   # Docker gate policy tests
npm run typecheck                 # server + web
npm run build                     # production web bundle
npm audit                         # check the locked dependencies
```

The container test needs Docker with Linux containers and an available `10.247.82.0/24`
subnet. It creates a private network and disposable recording volume, publishes no ports,
and runs the current server source against an in-memory database. It attaches to a
prestarted Neko instance, checks the diagnostics script and host permissions, saves a
clip, interrupts the stream, verifies recovery, and checks playback and disk reserve
handling. It cleans up the test containers, network and volume on normal exit or test
failure. Run one copy at a time. The regular GitHub Actions job omits this Docker test.

The server runs TypeScript directly through Node's type stripping, so it has no build step.
The web UI is React + Vite.

### Neko spike

`spike/` holds a standalone single-Neko compose file for testing stream quality on new
hardware before running the full stack. See the comments in
[`spike/docker-compose.yml`](spike/docker-compose.yml).

---

## Troubleshooting

**"all predefined address pools have been fully subnetted"**: your Docker host is out of
default network ranges. FishTank already uses explicit subnets. If they clash with existing
networks, change them (see [step 5](#5-start-the-stack)).

### Video never starts for remote viewers, or only works on the LAN

- Check that the UDP range is forwarded to the host **and** allowed by the host firewall. On
  Windows, check the network profile (Private vs Public).
- `TANK_PUBLIC_HOST` must resolve to your **public** IPv4 address *inside the app container*.
  The app uses public DNS resolvers (`1.1.1.1`) because split-horizon LAN DNS (e.g. Pi-hole)
  would return the LAN IP. Check with
  `docker exec fishtank-app node -e "require('dns').lookup('example.com',(e,a)=>console.log(a))"`.
- If LAN viewers can't connect but remote ones can, your router may not support hairpin NAT.
- For restrictive networks, configure an [optional TURN relay](#optional-turn-relay).

**Tank page shows 401 or 404**: the Tank site only answers `/<uuid>/` paths with a valid pass.
Open Tanks from the app instead of copying the Tank URL. If every Tank 404s, check that Caddy
is on `fishtank-tanks` and can resolve `tank-<uuid>`.

**Tank can't reach a LAN service**: add `ip:port` to `TANK_ALLOW_DESTINATIONS`, use the LAN
**IP** in the URL, and recreate the services with `docker compose up -d app egress`. Check
the rules with `docker logs fishtank-egress`.

**Egress container fails on a Linux host with legacy iptables**: `egress/egress.sh` calls
`iptables-nft`. If your host's Docker uses `iptables-legacy`, change `IPT=` at the top of the
script and rebuild (`docker compose up -d --build egress`). Check afterwards that Tanks can't
reach your router.

**A site says "browser not supported" at login (e.g. Twitch)**: keep `TANK_WEBGL_GPU` set,
set `TANK_TIMEZONE` to match your IP's location, and add the site to `TANK_TRUSTED_SITES`.
Logins never persist, because every Tank is a new device.

**Choppy video or audio dropouts**: raise `TANK_CPUS` or lower `TANK_SCREEN`. Watch per-Tank
CPU on the Admin page.

**Lost the admin code**: it's only printed while no accounts exist. Restart the app
(`docker compose restart app`) for a fresh one.

---

## Project layout

```text
apps/
  server/            Fastify API, orchestrator, SQLite (src/), tests (test/)
  web/               React + Vite UI
viewer/              Custom Firefox image, compact controls and video encoders
e2e/                 Browser, recording, network and GPU integration tests
docker-gate/         Allowlisting Docker API proxy + policy tests
egress/              Tank egress firewall (iptables)
caddy/               Example Caddy site blocks
spike/               Standalone Neko test room
docs/PLAN.md         Design notes, roadmap and security reviews
docker-compose.yml   Core services, optional recorder and GPU monitor, networks and storage
Dockerfile           App image (builds the web UI, runs the server)
.env.example         Configuration template
```

---

## License

FishTank is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).
You're free to use, self-host, modify and share it for **noncommercial** purposes:
personal use, friend groups, hobby projects, and noncommercial organizations.
Commercial use, including selling it, offering it as a paid service, or using it inside a
business, needs separate permission from the author.

Required Notice: Copyright 2026 BoatLeek (https://github.com/MMajor87)

---

## Credits

Tank browsers are [Neko](https://github.com/m1k1o/neko) by m1k1o and contributors (Apache-2.0),
pulled as `ghcr.io/m1k1o/neko/*` images at runtime.
