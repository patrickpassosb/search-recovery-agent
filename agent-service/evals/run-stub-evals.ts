import { ShopperAgent, evaluateRecovery } from "../src/agents/shopper.js";
import { getMerchant } from "../src/config/merchants.js";
import type { CatalogProduct } from "../src/catalog/schema.js";
import type { CatalogAdapter, SearchResult } from "../src/adapters/interfaces.js";
import type { ShopperConstraint } from "../src/domain/schemas.js";

/**
 * Stub-mode eval suite (W05).
 *
 * Asserts the four route fixtures against STUB_GEMINI mode (deterministic,
 * network-free). Run via `npm run eval`. Exits non-zero on any failure.
 */

process.env.STUB_GEMINI = "true";

interface Fixture {
  name: string;
  query: string;
  nativeResultIds: string[];
  expectRoute: "NATIVE_OK" | "RECOVER" | "CLARIFY";
  expectStrategy?: string | null;
  /** When true, CLARIFY fixtures must carry zero cards (no padding). */
  expectZeroCards?: boolean;
}

const FIXTURES: Fixture[] = [
  {
    name: "zero-results",
    query: "a dress under $200",
    nativeResultIds: [],
    expectRoute: "RECOVER",
  },
  {
    name: "strong-query",
    query: "a dress",
    nativeResultIds: ["p_train_2282"],
    expectRoute: "NATIVE_OK",
  },
  {
    name: "ambiguous",
    query: "hello",
    nativeResultIds: [],
    expectRoute: "CLARIFY",
  },
  // SR-IMPL regression: category-constrained wording with no exact catalog
  // coverage must still recover via constraint-anchored repair.
  {
    name: "category-constrained-repair",
    query: "running shoes for marathon under $150",
    nativeResultIds: [],
    expectRoute: "RECOVER",
    expectStrategy: "QUERY_REPAIR",
  },
  // SR-IMPL edge fixture: shoe size 42 does not exist in the catalog
  // (shoe sizes are US 1–10.5 / XS–XXL), so the decision must stay CLARIFY
  // with zero cards — no padding.
  {
    name: "absent-size-no-padding",
    query: "marathon running shoes size 42",
    nativeResultIds: [],
    expectRoute: "CLARIFY",
    expectZeroCards: true,
  },
];

async function main(): Promise<void> {
  const merchant = getMerchant("demo");
  if (!merchant || !merchant.active) {
    console.error("FAIL: demo merchant is not active");
    process.exit(1);
  }
  const agent = new ShopperAgent(merchant.catalogAdapter);

  let pass = 0;
  let fail = 0;

  for (const f of FIXTURES) {
    const decision = await agent.evaluate({
      query: f.query,
      nativeResultIds: f.nativeResultIds,
      sessionId: "eval",
    });
    const okRoute = decision.route === f.expectRoute;
    const okStrategy =
      f.expectStrategy === undefined || decision.strategy === f.expectStrategy;
    const okCards = !f.expectZeroCards || decision.cards.length === 0;
    const okPrice =
      f.name === "category-constrained-repair"
        ? decision.cards.every((c) => c.price <= 150)
        : true;
    const ok = okRoute && okStrategy && okCards && okPrice;
    if (ok) pass++;
    else fail++;
    console.log(
      `${ok ? "PASS" : "FAIL"} ${f.name}: route=${decision.route} (expected ${f.expectRoute})` +
        (f.expectStrategy !== undefined ? ` strategy=${decision.strategy}` : "") +
        (okRoute && !okPrice ? " [card price violates price_max]" : ""),
    );
  }

  // Unknown storeId resolves to null (the HTTP layer returns 404, no fallback).
  const unknown = getMerchant("does-not-exist");
  if (unknown === null) {
    pass++;
    console.log("PASS unknown-storeId: resolves to null (HTTP 404)");
  } else {
    fail++;
    console.log("FAIL unknown-storeId: expected null");
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
