# FishTank TODO

## Proposals for review

Delete any ideas that don't fit FishTank. The numbers in parentheses show the suggested top ten priorities. Related items share a number. All priorities are open for review.

### Streaming and performance

- [x] **GPU monitoring (1).** Show GPU utilization, video memory use and active encoder sessions in the admin dashboard.
- [x] **GPU capacity management (1).** Use CPU encoding for new Tanks when the GPU lacks capacity for live streams and recordings.
- [x] **Manual quality selection (2).** Let each viewer choose Auto, High, Medium or Low without affecting anyone else.
- [x] **Viewer reconnection (4).** Automatically resume playback after a temporary connection loss.
- [x] **Connection preflight.** Check connectivity before joining a Tank and suggest fixes for common failures.
- [x] **TURN server support.** Relay WebRTC traffic when restrictive networks block direct connections.
- [x] **Mid-stream encoder failover.** Switch to CPU encoding after a GPU failure without restarting the Tank.

### Watch party experience

- [x] **Co-host permissions (6).** Let trusted members help manage a Tank while the owner retains ownership.
- [x] **Compact Neko viewer.** Hide duplicate room controls by default and restore the full interface with More tools without reloading playback.
- [x] **Picture-in-picture (9).** Keep video visible while using other applications.
- [x] **Theater mode (9).** Maximize the viewing area with collapsible controls.
- [x] **In-app polls.** Vote on movies, episodes or activities.
- [x] **Spinning wheel.** Enter a list of options and spin the wheel to select one at random. Synchronize the animation so everyone watching the Tank, including guests, sees the wheel spin and land on the same option at the same time.
- [x] **Privacy shutter.** Let the current controller pause sharing while entering credentials and manually resume.
- [x] **Ready check.** Let the host see who is ready before starting playback.

### Scheduling and social features

- [ ] **Discord bot integration (10, later).** Keep webhook-only setup available. Explore account linking, interactive RSVPs, opt-in direct reminders, native Discord scheduled events and slash commands for scheduling or opening Tanks. Enforce FishTank permissions for each command and avoid duplicate webhook notifications.
- [x] **Friend groups.** Save groups for recurring invitations.

### Recordings

- [ ] **Recording thumbnails (8).** Show visual previews in the recording library.
- [ ] **Resume playback (8).** Remember each viewer's last playback position.
- [ ] **Timeline markers.** Bookmark moments during playback.
- [ ] **Clip editor.** Trim saved recordings directly in FishTank.
- [ ] **Folders and tags.** Organize recordings and clips.

### Administration and reliability

- [ ] **Live streaming dashboard.** Show current viewer quality, bitrate and connection health.
- [ ] **Graceful updates.** Wait for active Tanks to finish before restarting services.

## Previously reviewed proposals

### Suggested first reviews

1. [x] **Protect disk space during recording.** Tested simultaneous simulated Tanks and a real broadcast stopped by raising the configured reserve.
2. [x] **Automate continuous integration.** Added Docker gate tests to `npm test` and GitHub Actions checks for pushes and pull requests. Local checks passed. Confirm the first hosted run after pushing.
3. [x] **Add viewer connection diagnostics.** Tested the panel with a WebRTC loopback stream and checked that Neko serves its script. A remote viewer session remains untested.
4. [x] **Test browser workflows end to end.** Playwright covers registration, Tank creation, guest access, recording controls and video playback with simulated Tank and recorder services.
5. [x] **Verify backups and restores.** Each daily snapshot is restored to an isolated file and checked before rotation. Tests cover valid and corrupt copies.
6. [x] **Set recording storage quotas.** Added an optional soft quota and separate oldest-first cleanup setting. Both are off by default.
7. [x] **Offer recording access controls.** Added fixed audiences for recordings and clips. Shared playback excludes restricted recordings.
8. [x] **Save Tank presets.** Added account-specific browser presets for starting URL, resolution, frame rate and friend drop-in.
9. [x] **Transfer Tank ownership.** Both accounts reconnected with the correct Neko roles during a live recording in the isolated Docker test.

### Additional reliability and administration work

- [x] **Automate recording integration tests.** Run `npm run test:containers` for real Neko and MediaMTX coverage, including clip timing, stream recovery, finalization and playback.
- [x] **Add an admin activity log.** The admin page shows the latest 100 actions and configuration changes. SQLite retains 1,000 events.
- [x] **Add maintenance mode.** Admins can pause creation without interrupting live Tanks. The setting persists across restarts.

### Longer-term ideas

- [x] **Adapt streaming quality.** Per-viewer WebRTC estimation and three H.264 levels. Verified independent playback and recovery with two browsers under throttling.
- [x] **Improve mobile and tablet usability.** Added compact navigation, touch-friendly friend actions and room controls. Tested phone and tablet widths with touch emulation.
- [x] **Show historical resource usage.** Added admin graphs for CPU, memory, network traffic and saved media. One-minute samples are kept for seven days.
- [x] **Schedule watch parties.** Added individual and weekly dates, friend invitations, optional automatic opening and reminders.
- [x] **Discord webhooks.** Announcements, reminders, live invites, cancellation and rescheduling. Test delivery against a real channel after configuration.
- [x] **Support optional hardware encoding.** NVIDIA NVENC for live video and recordings with CPU fallback at startup.

## Completed maintenance

Based on the December 18, 2026 review. Versions below are targets from that review.

## Security and support

- [x] Upgrade the base image in `egress/Dockerfile` from Alpine 3.20 to 3.24.
- [x] Rebuild and test egress in isolation. Confirm permitted traffic works and blocked destinations remain unreachable before deploying.
- [x] Update the transitive dependency [minimatch](https://github.com/advisories/GHSA-3924-r96c-gp9w) from 11.0.8 to 11.0.18. Verify the fix with `npm audit --omit=dev`.

## Compatible dependency updates

- [x] Update Fastify from 5.12.8 to 5.12.10.
- [x] Update `@fastify/static` from 10.1.10 to 10.1.12.
- [x] Update `@fastify/rate-limit` from 11.2.2 to 11.3.0.
- [x] Update `@fastify/cookie` from 11.1.5 to 11.1.6.
- [x] Update `@fastify/websocket` from 11.3.7 to 11.3.8.
- [x] Update Vite from 8.3.8 to 8.4.4 and `@vitejs/plugin-react` from 6.3.0 to 6.3.1.
- [x] Update TypeScript from 7.0.2 to 7.1.2 in both workspaces.
- [x] Update `@types/node` from 24.19.2 to 24.19.5 and `@types/react` from 19.3.0 to 19.3.4.
- [x] Review the lockfile changes and run `npm ci`, `npm audit`, `npm run typecheck`, `npm test`, and `npm run build`. The review baseline was 69 passing server tests.

## Separate compatibility checks

- [x] Verified MediaMTX 1.22.1-ffmpeg. Compose validation passed and the live listeners matched RTMP and playback settings. In isolation, FFmpeg stood in for the Tank browser and published eight seconds of H.264/AAC through the real recorder. The test called the app's recording check directly after remuxing. Authenticated playback, byte ranges, unauthenticated rejection and full decoding passed.
- [x] Upgraded to `@fastify/static` 11.0.0 with Fastify 5.12.10. Verified the homepage, frontend fallback, JS and CSS assets, and API 404 handling. Both type checks and all 69 server tests passed. npm audit found no vulnerabilities.
