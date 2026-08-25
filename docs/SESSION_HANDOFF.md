# Recova V2 — Session Handoff (2026-08-25)

**Resume from this file.** Read this, then say what phase to run. Owner of code/main: this agent (pi session). Marketing (blog/social, vault folder for hackathon marketing) is the OTHER agent's lane — they do not push code.

## Hackathon hard facts
- Google All Things Agentic (track: Taskmaster). Deadline **2026-08-31 17:00 PT**. ~6 days left.
- Compliance: Gemini 3.7 Flash via Gemini API/Vertex · Google ADK TS (`@google/adk@2.0.0` installed) · Cloud Run = submitted backend · English demo · video ≤4 min · pre-existing work disclosed (`deco-v1-final` tag at fb52635 + docs/PREEXISTING_WORK.md).
- GCP: **$150 credits received** (user). Budget alerts 25/75/120 + hard stop before $150. Cloud Run scale-to-zero. §9.4 checkpoints: ask before creating paid resources, IAM, secrets, prod deploys.
- Repo: github.com/patrickpassosb/recova, branch main. Tag deco-v1-final = V1 boundary.

## How to run locally (verified today)
```bash
# agent-service (real Gemini + Shopify demo store)
cd agent-service && npm run build
setsid env $(grep -v '^#' .env | xargs) PORT=8080 STUB_GEMINI=false nohup node dist/index.js > /tmp/agent-service.log 2>&1 &
# storefront (dev)
cd demo-storefront && setsid env AGENT_URL=http://localhost:8080 nohup bun run dev > /tmp/storefront.log 2>&1 &
```
- agent-service/.env holds GEMINI_API_KEY, SHOPIFY_STOREFRONT_ENDPOINT, SHOPIFY_STOREFRONT_TOKEN (public demo token, in git history by design, env-injected). Never read/print .env aloud in logs.
- STUB_GEMINI=true = deterministic CI mode. CI is green on main. Suites: agent-service `npm test|eval|typecheck`; demo-storefront `bun test --preload ./src/test/setup.ts` + typecheck + format:check; mcp-app `bunx biome ci .` + bun test. ALWAYS check bare exit codes — piping to tail masks failures (lesson, happened twice).

## What exists and works (evidence: docs/DAY3_E2E.md, docs/BROWSER_E2E.md)
- Deterministic domain: constraints extractor (price/size/color/category/compatibility/intended_use, hard/soft), route cascade NATIVE_OK/RECOVER/CLARIFY (agent-service/src/domain/), Decision Cards ≤3, closed-universe ID invariant, no padding, no color claims, unknown stays unknown.
- ADK shopper agent (src/agents/shopper.ts): real Gemini on /v1/recovery/evaluate + /refine; CLARIFY prompt-writer bounded 5s (Gemini 503s), refinement chips derived for RECOVER (currency-aware "under R$30").
- Merchant registry (src/config/merchants.ts): `demo` = Shopify-backed when envs set (real cart/checkout, real GIDs) else stress-test catalog; `demo-stress` = view-only scale catalog (~10k imported, Apache-2.0 Shopify dataset; 500-product committed fixture at catalog/fixtures/catalog.dev.jsonl, seed 20260821); `demo-shopify` alias.
- Storefront: DecisionCards.tsx (big images, chips under grid, refine-in-place via gateway 'refine' action, currency-aware prices, drawer opens on add), CLARIFY panel, RecoveryDiagnostics (?debug=1 dev drawer). setup.ts registers recoveryGateway in the invoke registry (the 404 lesson). Gateway timeout 8s.
- V1 preserved in repo but demoted (SearchRecoveryOverlay kept; mcp-app is legacy Deco Bun server — NOT part of V2 runtime).

## Pending plan (docs/PLAN_FINAL.md §13) — next work in priority order
1. W07 Firestore sessions/events (emulators local; in-memory today) + tenant isolation tests + analytics event schema.
2. W08 attribution: Shopify HMAC webhook + Pub/Sub + idempotency + protected `/v1/demo/order-paid` (clearly simulated).
3. W10 merchant analytics console (minimal: routes, top failures, rejected reasons, recovered value; simulated revenue labelled separately).
4. W11 background repair agent (Bruno+Victor pain: manual synonyms) — demo: repeated failed search → proposed reversible synonym rule → apply → replay improves.
5. W05B Gemma 4 31B enrichment routing evals (bonus-model integration).
6. W14–16 security/perf/deploy hardening → Cloud Run staging + real Vertex E2E + hosted smoke.
7. W18 demo (4 min EN video; demo-recova.mp4 is a PT-BR internal asset only) + Devpost + docs final freeze.
Open question for user: Firestore+attribution first (my recommendation) vs repair/analytics first.

## Dynamic-workflow setup (the methodology — user wants LEARNINGS reported)
- Tiers `~/.pi/workflows/model-tiers.json`: small=`ollama-cloud/kimi-k3:low`, medium=`ollama-cloud/kimi-k3:medium` (implementers), big=`openai-codex/gpt-5.6-sol:medium` (reviewers). Vision: kimi-k3 exact (image input enabled in ~/.pi/agent/models.json — needs pi /reload to activate in-session). Fireworks OFF. deepseek-v4-pro:cloud route was empty-output 4/4 (avoid). No token budgets — spend freely, report everything. Bounds: maxAgents 30, concurrency 4, agentRetries 2.
- Pattern: oracle-first slices, implement→review(cross-model)→fix→gate, reviewers write+run+revert probe tests, never weaken tests, browser E2E inside workflows, ledger in this file's metrics section → docs/DYNAMIC_WORKFLOWS.md.
- Lessons in docs/DYNAMIC_WORKFLOWS.md (verify bare exit codes; timeout stacking between agent+storefront; invoke registry manual wiring; vision config is models.json not model reality).

## Business context (vault: ~/Documents/obsidian-vault/Recova/)
- _Recova MOC.md, Evidence Ledger.md, Decisions.md (D1-D15), Meetings/2026-08-25 Victor + Bruno analyses.
- Key evidence: B2/V2 manual synonym maintenance pain = repair-agent wedge; B5 verbal WTP "sim, com certeza"; V1 sell to commercial team; V5 free-pilot playbook; V4 "digital sales associate" framing; competitor venda.ai.
- ICP: D2C fashion SMB/mid brand-conscious, Shopify first. Claims discipline in Evidence Ledger ("Claims permitidos").

## User prefs
Spend freely (no token caps), report every cost; strongest models only (no k2.7-code, no flash needed, "spend everything for state of the art"); direct answers, PT/EN both OK in chat (EN in artifacts); workflow agents may be autonomous except §9.4 checkpoints; user tests the app often — keep localhost servers up when possible.
