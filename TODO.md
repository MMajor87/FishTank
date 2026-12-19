# FishTank maintenance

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
