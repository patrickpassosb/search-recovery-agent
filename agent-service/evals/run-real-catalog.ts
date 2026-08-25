import { evaluateRecovery } from "../src/agents/shopper.js";
import { getMerchant } from "../src/config/merchants.js";

/**
 * Real-catalog regression eval (work item SR-IMPL) — MANUAL ONLY, never CI.
 *
 * Requires the Shopify Storefront envs (SHOPIFY_STOREFRONT_ENDPOINT +
 * SHOPIFY_STOREFRONT_TOKEN) so the `demo` merchant binds the real Shopify demo
 * catalog. Gemini is STUBBED: the assertions target the deterministic
 * orchestration, not the model.
 *
 *   set -a; . agent-service/.env; set +a
 *   npx tsx evals/run-real-catalog.ts
 *
 * Asserts:
 *   1. "running shoes for marathon under $150" → RECOVER / QUERY_REPAIR with
 *      ≥1 card, every card ID found in a live catalog probe (no invented IDs),
 *      and every card price ≤ $150.
 *   2. Edge fixture "marathon running shoes size 42": the probe proves size 42
 *      does not exist in the catalog (US sizes 1–10.5), so the decision must
 *      stay CLARIFY with zero cards (no padding) and honest size-violation
 *      rejections.
 *
 * Exits 0 on success, 1 on any assertion failure, 2 when the Shopify envs
 * are not provisioned (skip).
 */

process.env.STUB_GEMINI = "true";

let pass = 0;
let fail = 0;

function check(label: string, ok: boolean): void {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
}

async function main(): Promise<void> {
  if (
    !process.env.SHOPIFY_STOREFRONT_ENDPOINT ||
    !process.env.SHOPIFY_STOREFRONT_TOKEN
  ) {
    console.error(
      "SHOPIFY_STOREFRONT_ENDPOINT/TOKEN not set; skipping real-catalog eval (exit 2).",
    );
    process.exit(2);
  }

  const merchant = getMerchant("demo");
  if (!merchant || !merchant.active) {
    console.error("demo merchant is not active");
    process.exit(1);
  }
  const adapter = merchant.catalogAdapter;

  // Live catalog probe — the grounding reference for every emitted ID.
  const catalog = await adapter.listProducts();
  const productIds = new Set(catalog.map((p) => p.productId));
  const variantIds = new Set(
    catalog.flatMap((p) => p.variants.map((v) => v.variantId)),
  );
  console.log(`catalog probe: ${catalog.length} products`);
  check("catalog probe returns the demo catalog (58 products)", catalog.length === 58);

  // Prove size 42 is genuinely absent (edge-fixture premise).
  const size42 = catalog.some((p) =>
    p.variants.some((v) =>
      v.options.some((o) => /size/i.test(o.name) && o.value === "42"),
    ),
  );
  check("catalog probe proves size 42 is absent", !size42);

  // Fixture 1: category-constrained repair.
  const repair = await evaluateRecovery(adapter, {
    query: "running shoes for marathon under $150",
    nativeResultIds: [],
    sessionId: "real-catalog-repair",
  });
  check("repair fixture routes RECOVER", repair.route === "RECOVER");
  check("repair fixture strategy is QUERY_REPAIR", repair.strategy === "QUERY_REPAIR");
  check("repair fixture has >=1 card", repair.cards.length >= 1);
  check(
    "every card product ID exists in the probed catalog",
    repair.cards.every((c) => productIds.has(c.productId)),
  );
  check(
    "every card variant ID exists in the probed catalog",
    repair.cards.every((c) => variantIds.has(c.variantId)),
  );
  check(
    "every card ID is a Shopify gid",
    repair.cards.every(
      (c) =>
        c.productId.startsWith("gid://shopify/Product/") &&
        c.variantId.startsWith("gid://shopify/ProductVariant/"),
    ),
  );
  check(
    "every card respects price_max ($150)",
    repair.cards.every((c) => c.price <= 150),
  );

  // Fixture 2: absent size — CLARIFY, no padding.
  const absent = await evaluateRecovery(adapter, {
    query: "marathon running shoes size 42",
    nativeResultIds: [],
    sessionId: "real-catalog-size42",
  });
  check("absent-size fixture stays CLARIFY", absent.route === "CLARIFY");
  check("absent-size fixture has zero cards (no padding)", absent.cards.length === 0);
  check(
    "absent-size fixture rejects real products on the hard size",
    absent.rejectedCandidates.some((r) =>
      r.reasons.includes("size constraint violated"),
    ),
  );

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
