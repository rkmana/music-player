# Tuning Room · Music Player

Discover independent music from Audius or tune in to live internet radio through Radio Browser. The new app needs no listener signup and bundles no audio. The original files at the root remain the existing GitHub Pages demo; the new app is served from public/ by a Cloudflare Worker.

- **Music:** Search or browse trending public tracks. Playback failures stay visible, and the seek bar waits until the audio is ready.
- **Radio:** Search a free, keyless directory for checked HTTPS stations. Live radio has no scrubber. Availability can change by station or region.

## What the browser can see

The frontend calls this app’s own /api/catalog, /api/audio/:id, and /api/stations routes. Those requests are visible in DevTools and can't be made invisible. The Worker calls upstream APIs, keeps the Audius API key server-side, and relays Audius audio without exposing upstream redirects. The browser connects directly to the broadcaster for radio, so the chosen station’s stream URL is visible; the Radio Browser directory endpoint is not called by the client.

Provider URLs are public information, not a security control. They are present in server source. Store the Audius key as a Worker secret, never in Git or browser assets. The Worker only accepts specific operations and has a per-IP limit to help protect quota; this is not authentication.

## Audius quota protection

Use a dedicated free-tier key for one deployed Worker. Every request this Worker sends with that key is reserved in one persistent Durable Object shared by all visitors. It admits at most 10 reservations in a rolling second and 500,000 across a conservative rolling 31-day window. Daily buckets are held until they are fully outside that window, so usage cannot jump at a calendar-month boundary. Failed upstream attempts count too. If a reservation cannot be recorded, the Worker does not send the key upstream. Music browsing and search additionally share a cap of 5 upstream requests in a rolling second and 100,000 across the same conservative window, so browsing alone cannot use the full allowance. Reservations belong to the same durable object and use the existing stored totals. Cloudflare also limits the music catalog to approximately 12 requests per minute per IP at each location. Radio uses its own provider and does not consume these Audius limits.

The music search only runs on submission. Repeated searches reuse recent results in the current browser tab for up to one minute. Music responses are not stored in a shared cache. The player never stores audio files.

The limiter measures only requests made by this Worker. Requests from another app or deployment using the same key are not visible to it. Keep the key dedicated, and don't reset or migrate the quota object midway through a billing cycle. The first deployment provisions the SQLite-backed quota object declared in the Wrangler config.

## Run and test locally

Requires Node.js 22+ and npm.

~~~sh
npm test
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

## Listening policies

Music is provided by [Audius](https://docs.audius.co/api/); the station directory is provided by [Radio Browser](https://api.radio-browser.info/). For music, see the [Audius API Terms](https://artist-coins.audius.co/documents/ApiTerms.pdf) and [Audius Privacy Policy](https://www.audius.co/legal/privacy-policy).

Audius public streams are not a license to download, redistribute, or reuse recordings. The app does not provide downloads. Radio Browser indexes public streams; broadcasts remain subject to each broadcaster’s terms. See [Audius API](https://docs.audius.co/api/) and [Radio Browser API](https://api.radio-browser.info/).
