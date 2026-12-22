# Tuning Room · Music Player

Discover independent music from Audius or tune in to live internet radio through Radio Browser. The new app needs no listener signup and bundles no audio. The original files at the root remain the existing GitHub Pages demo; the new app is served from public/ by a Cloudflare Worker.

- **Music:** Search or browse trending public tracks. Playback failures stay visible, and the seek bar waits until the audio is ready.
- **Radio:** Search a free, keyless directory for checked HTTPS stations. Live radio has no scrubber. Availability can change by station or region.

## What the browser can see

The frontend calls this app’s own /api/catalog, /api/audio/:id, and /api/stations routes. Those requests are visible in DevTools and can't be made invisible. The Worker calls upstream APIs, keeps the Audius API key server-side, and relays Audius audio without exposing upstream redirects. The browser connects directly to the broadcaster for radio, so the chosen station’s stream URL is visible; the Radio Browser directory endpoint is not called by the client.

Provider URLs are public information, not a security control. They are present in server source. Store the Audius key as a Worker secret, never in Git or browser assets. The Worker only accepts specific operations and has a per-IP limit to help protect quota; this is not authentication.

## Run and test locally

Requires Node.js 22+ and npm.

~~~sh
node --test tests/worker.test.mjs
npx wrangler dev
~~~

The public read operations can run at Audius’s anonymous limits. To use your free-tier key locally, set AUDIUS_API_KEY in .dev.vars (ignored by Git). The app does not need your Audius bearer token.

## Deploy

GitHub Pages cannot run this server code. To deploy the new player, run these from an authenticated Cloudflare CLI:

~~~sh
npx wrangler secret put AUDIUS_API_KEY
npx wrangler deploy
~~~

Enter your free-tier key only when Wrangler prompts you. The Worker serves the site and API at the same URL. See the [Cloudflare secret guide](https://developers.cloudflare.com/workers/configuration/secrets/). Optional server configuration: AUDIUS_BASE_URL, RADIO_BROWSER_BASE_URL, and AUDIUS_MEDIA_HOSTS (comma-separated trusted Audius delivery domains, only if needed).

## Provider terms

Audius public streams are not a license to download, redistribute, or reuse recordings. The app does not provide downloads. Radio Browser indexes public streams; broadcasts remain subject to each broadcaster’s terms. See [Audius API](https://docs.audius.co/api/) and [Radio Browser API](https://api.radio-browser.info/).
