# Beijing rental advisor — details

This is a host-only DeepSeek Harness plugin for conversational Beijing rental search. It does not sign in to listing platforms, does not solve or bypass captchas, and does not save platform passwords or cookies.

## Scope (V1)

- Publicly readable Beijing listings from Beike (`bj.zu.ke.com`, list cards only), Fang.com (`zu.fang.com`, list and public detail pages), and Wellcee (`www.wellcee.com`, public list API and public detail pages).
- Hard filters from explicit user requirements, internal priority ranking with a public whitelist of card fields, optional AMap commute checks, image-based verification for living room / private bathroom needs, and per-conversation feedback/“another batch”.
- Not included: authenticated dashboards, Apps, captcha-protected sites, contact automation, account management, persistent cross-session profiles, or a guarantee of full-market coverage. Source availability observations are point-in-time and not a legal opinion.

## Flow

The assistant first sends the three-part opening and waits:

> Would you like to pick a home around your commute to the office, or look near your current home?  
> Do you have any specific requirements, such as a shared flat, budget, or amenities?  
> If convenient, share your current address (or current location) and office address so I can calculate commute times.

(The installed prompt and skill contain this text in Chinese.) On the user's answer, `rental_search` merges the supplied `criteria` patch into session state, fetches or reuses the candidate pool, applies hard filters and unknown-value cautions, ranks internally, and returns at most 8 cards with real cover images, source links, commute text, source coverage, and caveats. Internal scores and relative-value numbers are never part of the public result.

If `presentationReady` is false, the assistant must follow `inspectionQueue`: call `rental_inspect_images` to bring real photos into the conversation, call `rental_record_image_finding` with concrete evidence, then repeat `rental_search`. When the results are ready, the host service downloads each selected cover photo, saves it as an attachment, and the tool render includes those image blocks with the result text (`imageAttachmentId`, `image`, `commuteText`). A failed image is reported via `imageError`, never invented. Missing coverage is not evidence of absence. Only `not_visible` with `confidence: high` and strong evidence hard-excludes a candidate; `suspected` or `low` stays in the pool with a caveat. `rental_reset` clears conversation-local state and returns the new three-part opening.

## Tools

- `rental_search` — incremental criteria merge; `null`/`[]` clear; defaults to cached pool; `refresh:true` refetches; `newBatch:true` returns previously unshown listings only; `pagesPerSource` 1–5. Ready results include attachment-backed cover images and `commuteText`.
- `rental_inspect_images` — downloads up to 6 images for a candidate and returns attachment-backed image content blocks plus `nextStartIndex`.
- `rental_record_image_finding` — records photo evidence per aspect (`visible`, `not_visible`, `suspected`, `unknown`) with confidence and evidence.
- `rental_reset` — clears this session's plugin state.

## Criteria fields

Budget and ranges, rent type, districts/business areas, must-have/must-not-have/preferred phrases, `imageNeeds` (`living_room`, `private_bathroom`), `primaryType`/`secondaryType` (`commute`, `value`, `quality`, `shared`, `shortTerm`), and `commute: {origin, destination, anchor, mode, maxMinutes}`. `origin` is the user's current address (or current location as typed by the user), `destination` is the office/school address, and `anchor` (`work` or `home`) decides which end drives ranking and the `maxMinutes` hard limit. When both addresses exist, both legs are checked separately for transit and/or driving. If only `origin` is present, the anchor defaults to `home`; otherwise `work`. “有客厅/独立卫浴” in must-have automatically adds photo verification. If `maxMinutes` is set, unsuccessful commute checks remain “unverified” rather than fabricated. The plugin does not read browser geolocation.

## Configuration and privacy

Set `AMAP_WEB_SERVICE_KEY`/`AMAP_WEB_KEY` in the host process or configure `amapKey`/`amap_key`; otherwise commute results are explicitly unverified. Only conversation-local state is kept in memory (session-id keyed; lost on restart). No long-term user profile is created. Source requests send only ordinary search/list/detail/image parameters. AMap requests carry the user-supplied origin/office address text and candidate coordinates or an address assembled from district/business area/community.

## Maintenance

Source parsers live in `lib/sources.js`; criteria/scoring in `lib/criteria.js` and `lib/scoring.js`; orchestration in `lib/service.js`; tool schemas in `lib/tools.js`; cards/tags in `lib/render.js`. Run `node tests/core.test.js` (no external dependencies or network needed for the suite).
