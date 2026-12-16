# LIVE public snapshot read endpoint (not deployed)

The function at `/.netlify/functions/live-snapshot` is a read-only adapter. It requests only a fixed Firestore document, `stageResults/__live_public_snapshot_v2`, and its schema fields. The request includes no credentials. An absent, denied or invalid document never triggers queries of the original LIVE collections. A working Firestore ruleset must permit a public read of the snapshot, and production publishing must be restricted to authorized admins. Only aggregate public display panels belong in the published snapshot, never raw registrations or contact information.

The document holds a version 2 envelope as `gzip-base64` plus its stage key and generation timestamp. The endpoint checks this metadata, caps compressed and expanded sizes, and reconstructs the permitted top-level fields before returning JSON. The HTML panel strings are data here; the viewer must sanitize them before reconstructing the DOM.

## Caching and freshness

* A warm function instance reuses the upstream result for 8 seconds and coalesces concurrent misses. This is not a cross-instance lock.
* For a fresh frame the endpoint sets `Netlify-CDN-Cache-Control: public, durable, s-maxage=<up to 8 seconds>`. The TTL is also bounded by the frame's current freshness window. The browser gets its own `Cache-Control: no-store`. See [Netlify's caching documentation](https://docs.netlify.com/build/caching/caching-overview/#supported-cache-control-headers) for targeted response headers and durable caching.
* After 75 seconds from frame generation the endpoint marks the frame stale. A transient origin outage can return the last validated frame without caching it at the CDN, only up to a total age of 12 hours. The origin retry backs off by 4 seconds. A revoked/missing frame or malformed payload fails closed instead of reusing historical results. After expiry the endpoint returns HTTP 503.
* Use the same viewer URL without cache-buster query parameters. The active tournament publisher must maintain freshness, or the viewer will show the stale state and then no current LIVE. This expiry is intentional, not a claim that a production admin session is always present. Confirm the publisher lifespan, actual public read rules, CDN hit rate, usage and costs before rollout. No Firestore/Netlify live calls or hosted CDN tests were performed for this endpoint.

## Verification

From the project root run `node --test tools/live-snapshot-endpoint.test.cjs`. The mocked upstream test measures one request for 100 concurrent callers within one process, not one billed Firestore read for all production CDN locations. With a warm/shared cache, origin reads depend on cache refreshes and misses rather than viewers; actual edge behavior and quotas must be measured after explicit rollout approval.
