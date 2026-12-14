# Beijing rental advisor — details

This is a host-only DeepSeek Harness plugin for conversational Beijing rental search. It does not sign in to listing platforms, does not solve or bypass captchas, and does not save platform passwords or cookies.

## Scope (V1)

- Publicly readable Beijing listings from Beike (`bj.zu.ke.com`, list cards only), Fang.com (`zu.fang.com`, list and public detail pages), and Wellcee (`www.wellcee.com`, public list API and public detail pages).
- Hard filters from explicit user requirements, internal priority ranking with a public whitelist of card fields, default keyless public-map commute estimates, optional AMap commute checks, image-based verification for living room / private bathroom needs, and per-conversation feedback/“another batch”.
- Not included: authenticated dashboards, Apps, captcha-protected sites, contact automation, account management, persistent cross-session profiles, or a guarantee of full-market coverage. Source availability observations are point-in-time and not a legal opinion.

## Flow

The assistant first sends the three-part opening and waits:

> Would you like to pick a home around your commute to the office, or look near your current home?  
> Do you have any specific requirements, such as a shared flat, budget, or amenities?  
> If convenient, share your current address (or current location) and office address so I can calculate commute times.

(The installed prompt and skill contain this text in Chinese.) On the user's answer, `rental_search` merges the supplied `criteria` patch into session state, fetches or reuses the candidate pool, applies hard filters and unknown-value cautions, ranks internally, and returns at most 8 cards with real cover images, source links, commute text, source coverage, and caveats. Commute text is either a verified AMap route or an explicitly labelled free public-map estimate. Internal scores and relative-value numbers are never part of the public result.

If `presentationReady` is false, the assistant must follow `inspectionQueue`: call `rental_inspect_images` to bring real photos into the conversation, call `rental_record_image_finding` with concrete evidence, then repeat `rental_search`. When the results are ready, the host service downloads each selected cover photo, saves it as an attachment, and the tool render includes those image blocks with the result text (`imageAttachmentId`, `image`, `commuteText`). A failed image is reported via `imageError`, never invented. Missing coverage is not evidence of absence. Only `not_visible` with `confidence: high` and strong evidence hard-excludes a candidate; `suspected` or `low` stays in the pool with a caveat. `rental_reset` clears conversation-local state and returns the new three-part opening.

## Tools

- `rental_search` — incremental criteria merge; `null`/`[]` clear; defaults to cached pool; `refresh:true` refetches; `newBatch:true` returns previously unshown listings only; `pagesPerSource` 1–5. Ready results include attachment-backed cover images and `commuteText`.
- `rental_inspect_images` — downloads up to 6 images for a candidate and returns attachment-backed image content blocks plus `nextStartIndex`.
- `rental_record_image_finding` — records photo evidence per aspect (`visible`, `not_visible`, `suspected`, `unknown`) with confidence and evidence.
- `rental_reset` — clears this session's plugin state.

## Criteria fields

Budget and ranges, rent type, districts/business areas, must-have/must-not-have/preferred phrases, `imageNeeds` (`living_room`, `private_bathroom`), `primaryType`/`secondaryType` (`commute`, `value`, `quality`, `shared`, `shortTerm`), and `commute: {origin, destination, anchor, mode, maxMinutes}`. `origin` is the user's current address (or current location as typed by the user), `destination` is the office/school address, and `anchor` (`work` or `home`) decides which end drives ranking and the `maxMinutes` limit. When both addresses exist, both legs are calculated separately for transit and/or driving. If only `origin` is present, the anchor defaults to `home`; otherwise `work`. “有客厅/独立卫浴” in must-have automatically adds photo verification. `maxMinutes` is a hard filter only when the corresponding AMap route was verified; a keyless estimate never excludes a listing. The plugin does not read browser geolocation.

## Commute: default free estimate vs optional AMap verification

- Without `amapKey`, `lib/free-commute.js` geocodes the user's address and candidate community via public Photon (komoot/OpenStreetMap), then asks the public FOSSGIS OSRM car table for free-flow driving durations and distances. Public-transit time is a deliberately wide distance-derived band. Candidate point priority: listing longitude/latitude (e.g. Wellcee) → community → business area → district centre fallback. `commuteReport.originAddress/destinationAddress` show what Photon actually matched; it may be a nearby place, so this is only a coarse estimate.
- Estimated values carry `commuteTimes.estimated: true`, `commuteReport.engine: "osm-estimate"`, `report.estimated: true`, `configured: false`, and an attribution. Transit includes `transitMinutesMin/Max` plus the midpoint reference `transitMinutes`; driving includes minutes and distance. Estimates contain no live traffic, timetables, transfers, or walking access, and must not be called actual routes or AMap results.
- Estimates are for ordering only and never hard-filter. A candidate whose estimate exceeds `maxMinutes` stays, with a caution saying that the free estimate is not used for the hard limit. Only non-estimated AMap results can produce a commute-timeout exclusion.
- The public services need no account but require fair use and have no availability guarantee. Calls are rate-spaced and geocoding is cached per process; at most 24 candidates per round are estimated. Location/routing failures surface in `commuteReport.error` / `commuteTimes.message`; values are never fabricated.
- If `amapKey` is configured, the AMap path is used instead, with its route/transfer/cost fields. Both engines process only the small pre-ranked batch (default at most 24); other candidates stay explicitly unverified/unestimated.

## Configuration and privacy

No key is required by default. Set `AMAP_WEB_SERVICE_KEY`/`AMAP_WEB_KEY` in the host process or configure `amapKey`/`amap_key` to opt into verified AMap routes. Only conversation-local state is kept in memory (session-id keyed; lost on restart). No long-term user profile is created. Source requests send only ordinary search/list/detail/image parameters. In the default keyless path, the supplied origin/office address text, candidate coordinates, or an address assembled from district/business area/community is sent to the public Photon and FOSSGIS OSRM services; with a key, those commute inputs go to AMap. Do not include addresses you do not want sent to those services.

## Maintenance

Source parsers live in `lib/sources.js`; criteria/scoring in `lib/criteria.js` and `lib/scoring.js`; free commute estimates in `lib/free-commute.js`; optional AMap verification in `lib/amap.js`; orchestration in `lib/service.js`; tool schemas in `lib/tools.js`; cards/tags in `lib/render.js`. Run `node tests/core.test.js` (no external dependencies or network needed for the suite).
