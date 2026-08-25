# Browser E2E Gate — BROWSER-GATE

Date: 2026-08-25. Commit under test: `0a1de7e` (main, includes 4ca4136, 6c55070, 28dc690, 9b70ada, e66f7c9).
Runner: Python Playwright, Chromium headless, viewport 1400×950, full-page screenshots in `/tmp/v2ux-*.png`.
Servers: storefront `http://localhost:5173` (bun dev), agent-service `http://localhost:8080` (real Gemini, STUB_GEMINI=false, Shopify demo catalog `gimenesdevstore`).

## Verdict: GATE FAIL

One blocking gap: the CLARIFY route never renders in the browser because the storefront loader times out before the agent answers (details in Beat 4). Beats 1, 3, 5, 6 pass; beat 2 is only covered by unit tests.

## Beat 1 — `/s?q=zeeker%20size%20M` renders RECOVER — PASS

Screenshot: `/tmp/v2ux-1-zeeker-recover.png`.

Assertions:

- `[aria-label="Recovery suggestions"]` rendered: **yes**
- Decision cards: **3** (Kids T-shirt, Kids t-shirt with illustration, Premium Sweatshirt | Cotton Heritage) — matches the domain "at most three cards" invariant
- Card images: 3× `369×256px`, all served from `cdn.shopify.com` (real catalog images, big)
- Each card shows "satisfies size" (hard size=M constraint) + `Add to cart` / `Buy now`
- Refinement block ("Refine to see more options" hint) positioned **below** the card grid (bounding-box verified)
- PT-BR marker grep inside the recovery section (`Adicionar ao carrinho`, `Buscar`, `carrinho`, `Nenhum resultado`): **zero matches** — English copy only. (Note: storefront chrome outside Recova sections still has deco-template PT-BR strings like the header promo banner and sort labels; out of scope for this gate.)
- Agent decision for this query: `route=RECOVER, strategy=QUERY_REPAIR, constraints=[size:M (hard)]`, `rejectedCandidates=[]`, verified via `POST /v1/recovery/evaluate` and the diagnostics drawer (Beat 6).
- Gap noted (non-blocking): `refinementOptions` came back empty for this query, so no chips rendered — only the "Refine to see more options" soft hint. Chip rendering is data-dependent (Gemini).

## Beat 2 — chip click swaps decision in place — PARTIAL (unit-tested, not exercised live)

- No chips were available live: RECOVER for `zeeker size M` returned `refinementOptions: []`, and the CLARIFY panel that always carries chips (Beat 4) never renders due to the timeout gap.
- Regression coverage instead: `bun test --preload ./src/test/setup.ts src/components/search/__tests__/DecisionCards.test.tsx SearchRecoveryOverlay.test.tsx RecoveryDiagnostics.test.tsx` → **35 pass / 0 fail / 118 expects**, including:
  - "refines in place when a chip is clicked" — POST to `/v1/recovery/refine` with `sessionId: "sess-1"`, refined decision keeps the same sessionId, state swaps via `setCurrent` with no navigation (client-side state, no router push).
  - "shows refinement chips under the grid for RECOVER".
- Once Beat 4 is fixed, the CLARIFY chips ("What category of item?" etc.) give a deterministic live beat-2 target.

## Beat 3 — Add to cart hits the real Shopify cart — PASS

Screenshot: `/tmp/v2ux-3-add-to-cart.png`.

- Header bag pill changed `Bag` → `Bag (1)` after clicking the first card's `Add to cart`.
- Minicart drawer contents after opening: `Your bag / Kids T-shirt / R$ 20,00 / qty 1 / Subtotal R$ 20,00 / Begin Checkout` — real Shopify merchandise from the card's `gid://shopify/ProductVariant/...` variantId (verified in the evaluate payload).
- Cart is the genuine `useCart`/Shopify platform cart (no mocked state).

## Beat 4 — `/s?q=catfish%20rod` renders CLARIFY — FAIL (blocking)

Screenshot: `/tmp/v2ux-4-catfish-clarify.png` (bare zero-results page, no Recova panel).

Root cause (reproduced, not speculative):

- The agent answers correctly, but too slowly for the storefront. Three consecutive direct calls:
  `POST /v1/recovery/evaluate {query:"catfish rod"}` → `route=CLARIFY`, 3 refinement options, English prompt — **each took 5.01s** (the 5s CLARIFY prompt-writer bound from 28dc690 is doing its job; the answer simply arrives at ~5s).
- `demo-storefront/src/loaders/recoveryGateway.ts:98` sets `REQUEST_TIMEOUT_MS = 2500`, and the loader aborts via `AbortSignal.timeout(2500)`.
- Browser evidence: the storefront server log shows `[recoveryGateway] DOMException TimeoutError: The operation was aborted due to timeout` at `recoveryGateway.ts:269` on every CLARIFY page load; the loader then returns `null` and `DecisionCards` never mounts.
- In-browser probe captured `POST /deco/invoke/site/loaders/recoveryGateway` → response body `null` (twice).
- Net effect: **every CLARIFY decision (~5s) is discarded by the 2.5s loader timeout**. RECOVER survives only because the constraint fast path answers well under 2.5s.
- Suggested fix direction (not applied — outside this gate's ownership): raise the gateway loader timeout above the agent's worst bound (e.g. 7–8s) or shorten the CLARIFY writer bound / skip the LLM prompt-writer when a static fallback prompt exists.

## Beat 5 — `/s?q=tenis` stays native — PASS

Screenshot: `/tmp/v2ux-5-tenis-native.png`.

- Recova sections (`Recovery suggestions` / `Search clarification`): **0**, rechecked after a 6s extra wait (no late pop-in): **0**
- Native product links present: 3 — native Shopify results, recovery correctly stays out of the way.

## Beat 6 — `?debug=1` diagnostics drawer — PASS

Screenshot: `/tmp/v2ux-6-debug-drawer.png`.

- "Why is this here? (debug)" toggle present; expands to `[aria-label="Recovery diagnostics"]`.
- Drawer content: `Route: RECOVER`, `Strategy: QUERY_REPAIR`, `Extracted constraints: size: M (hard)`, `Rejected candidates: None` — route/strategy/constraints/rejections all surfaced.
- Drawer is also visible in dev mode (import.meta.env.DEV), matching `RecoveryDiagnostics.tsx` isDebugEnabled.

## Console errors (excluding legacy noise)

No `:3001` traffic observed (6c55070 landed; the modal overlay no longer calls the dead MCP proxy). Remaining console errors, all pre-existing storefront/demo noise, none from Recova components:

- React hydration mismatch on the minicart `className` (`opacity-80` transition) — deco template issue.
- Repeated "Encountered two children with the same key" on storefront listing components — deco template issue.
- A handful of static-asset 404s on the deco template.

## Summary

| Beat | Result |
|---|---|
| 1. RECOVER cards, big images, refinement under grid, English | PASS |
| 2. Chip refines in place, same sessionId | PARTIAL — unit-covered (35/35 pass), not live-exercisable (no chips + Beat 4) |
| 3. Add to cart → real Shopify cart | PASS |
| 4. CLARIFY panel (catfish rod) | **FAIL** — loader `REQUEST_TIMEOUT_MS=2500` < agent CLARIFY latency (~5.0s) |
| 5. Native search untouched (tenis) | PASS |
| 6. Debug diagnostics drawer | PASS |

Verdict: **GATE FAIL** — Beat 4 timeout mismatch means the CLARIFY route is silently nullified in the browser despite the agent answering correctly. Everything already-landed on main (RECOVER rendering, real cart, diagnostics, native passthrough, no :3001 noise) verified working.
