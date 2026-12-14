# Beijing rental advisor — details

This is a host-only DeepSeek Harness plugin for conversational Beijing rental search. It does not sign in to listing platforms, does not solve or bypass captchas, and does not save platform passwords or cookies.

## Scope (V1)

- Publicly readable Beijing listings from Beike (`bj.zu.ke.com`, list cards only), Fang.com (`zu.fang.com`, list and public detail pages), and Wellcee (`www.wellcee.com`, public list API and public detail pages).
- Hard filters from explicit user requirements, internal priority ranking with a public whitelist of card fields, optional AMap commute checks, image-based verification for living room / private bathroom needs, and per-conversation feedback/“another batch”.
- Not included: authenticated dashboards, Apps, captcha-protected sites, contact automation, account management, persistent cross-session profiles, or a guarantee of full-market coverage. Source availability observations are point-in-time and not a legal opinion.

## Flow

The assistant first asks exactly one opening question and waits. On the user's answer, `rental_search` merges the supplied `criteria` patch into session state, fetches or reuses the candidate pool, applies hard filters and unknown-value cautions, ranks internally, and returns at most 8 cards with source links, source coverage, and caveats. Internal scores and relative-value numbers are never part of the public result.

If `presentationReady` is false, the assistant must follow `inspectionQueue`: call `rental_inspect_images` to bring real photos into the conversation, call `rental_record_image_finding` with concrete evidence, then repeat `rental_search`. Missing coverage is not evidence of absence. Only `not_visible` with `confidence: high` and strong evidence hard-excludes a candidate; `suspected` or `low` stays in the pool with a caveat. `rental_reset` clears conversation-local state and restores the single opening question.

## Tools

- `rental_search` — incremental criteria merge; `null`/`[]` clear; defaults to cached pool; `refresh:true` refetches; `newBatch:true` returns previously unshown listings only; `pagesPerSource` 1–5.
- `rental_inspect_images` — downloads up to 6 images for a candidate and returns attachment-backed image content blocks plus `nextStartIndex`.
- `rental_record_image_finding` — records photo evidence per aspect (`visible`, `not_visible`, `suspected`, `unknown`) with confidence and evidence.
- `rental_reset` — clears this session's plugin state.

## Criteria fields

Budget and ranges, rent type, districts/business areas, must-have/must-not-have/preferred phrases, `imageNeeds` (`living_room`, `private_bathroom`), `primaryType`/`secondaryType` (`commute`, `value`, `quality`, `shared`, `shortTerm`), and `commute: {destination, mode, maxMinutes}`. “有客厅/独立卫浴” in must-have automatically adds photo verification. If `maxMinutes` is set, unsuccessful commute checks remain “unverified” rather than fabricated.

## Configuration and privacy

Set `AMAP_WEB_SERVICE_KEY`/`AMAP_WEB_KEY` in the host process or configure `amapKey`/`amap_key`; otherwise commute results are explicitly unverified. Only conversation-local state is kept in memory (session-id keyed; lost on restart). No long-term user profile is created. Source requests send only ordinary search/list/detail/image parameters. AMap requests carry candidate coordinates and the user's destination text.

## Maintenance

Source parsers live in `lib/sources.js`; criteria/scoring in `lib/criteria.js` and `lib/scoring.js`; orchestration in `lib/service.js`; tool schemas in `lib/tools.js`; cards/tags in `lib/render.js`. Run `node tests/core.test.js` (no external dependencies or network needed for the suite).
