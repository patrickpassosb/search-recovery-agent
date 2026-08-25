import assert from "node:assert/strict";
import { test } from "node:test";
import type { CatalogProduct } from "../catalog/schema.js";
import type { CatalogAdapter, SearchResult } from "../adapters/interfaces.js";
import type { ShopperConstraint } from "../domain/schemas.js";
import { evaluateRecovery } from "./shopper.js";

/**
 * QUERY_REPAIR regression tests (work item SR-IMPL).
 *
 * Reproduces the orchestrator bug: the original query wording
 * ("running shoes for marathon under $150") has zero catalog coverage, but the
 * category synonym family ("shoes" family) recovers real, in-catalog products.
 * The stub adapter returns nothing for the original wording and returns the
 * shoe product only when a category-expansion term is searched — proving the
 * repair is constraint-anchored rather than fabricated.
 */

function makeShoeProduct(): CatalogProduct {
  return {
    productId: "p_shoes_running",
    title: "Running Shoes Marathon",
    description: "Lightweight marathon running shoes",
    brand: "Demo",
    categoryPath: ["Apparel & Accessories", "Shoes", "Sandals"],
    price: 120,
    currency: "USD",
    imageUrls: [],
    variants: [
      {
        variantId: "p_shoes_running_v0",
        sku: "SKU-RUN-0",
        options: [{ name: "Size", value: "9" }],
        price: 120,
        available: true,
      },
    ],
    _provenance: {
      source: "test:repair",
      sourceSplit: "train",
      sourceRowIndex: 0,
      generated: {
        price: false,
        availability: false,
        variants: false,
        sku: false,
        title: false,
      },
      adversarial: false,
      adversarialKind: null,
      seed: 20260821,
    },
  };
}

/**
 * A stub adapter whose search simulates the bug: the original multi-word
 * wording (contains "marathon") has no coverage, while category-expansion
 * terms from the shoes synonym family recover the product.
 */
class StubRepairAdapter implements CatalogAdapter {
  readonly queries: string[] = [];

  constructor(private readonly products: CatalogProduct[]) {}

  async search(
    query: string,
    _constraints?: ShopperConstraint[],
  ): Promise<SearchResult[]> {
    this.queries.push(query);
    const q = query.toLowerCase();
    // Original wording fails (the failed term has no catalog coverage).
    if (q.includes("marathon")) return [];
    // Category expansion recovers the shoe product.
    if (
      q.includes("shoes") ||
      q.includes("sneaker") ||
      q.includes("sandals") ||
      q.includes("tenis") ||
      q.includes("sapato")
    ) {
      return this.products.map((product) => ({ product, score: 1 }));
    }
    return [];
  }

  async listProducts(): Promise<CatalogProduct[]> {
    return this.products;
  }

  async getProduct(id: string): Promise<CatalogProduct | null> {
    return this.products.find((p) => p.productId === id) ?? null;
  }

  async getVariant(
    productId: string,
    variantId: string,
  ): Promise<CatalogProduct["variants"][number] | null> {
    const product = this.products.find((p) => p.productId === productId);
    return product?.variants.find((v) => v.variantId === variantId) ?? null;
  }
}

test("QUERY_REPAIR: first-term miss recovers via category expansion", async () => {
  const adapter = new StubRepairAdapter([makeShoeProduct()]);
  const decision = await evaluateRecovery(adapter, {
    query: "running shoes for marathon under $150",
    nativeResultIds: [],
    sessionId: "repair-test",
  });

  assert.equal(decision.route, "RECOVER");
  assert.equal(decision.strategy, "QUERY_REPAIR");
  assert.ok(decision.cards.length >= 1, "recovery produces at least one card");

  for (const card of decision.cards) {
    assert.ok(card.satisfied.includes("category"), "hard category is satisfied");
    assert.ok(card.satisfied.includes("price_max"), "hard price_max is satisfied");
    assert.ok(card.price <= 150, "recovered card respects price_max");
  }

  // The repair must have searched constraint-anchored terms, not the raw
  // "marathon" wording only.
  assert.ok(
    adapter.queries.some((q) => q.includes("shoes") || q.includes("sneakers")),
    "repair searched the category synonym family",
  );
});

test("QUERY_REPAIR: catalog-grounded typo repair turns zeeker into shoe cards", async () => {
  const adapter = new StubRepairAdapter([makeShoeProduct()]);
  const decision = await evaluateRecovery(adapter, {
    query: "zeeker",
    nativeResultIds: [],
    sessionId: "repair-zeeker",
  });

  assert.equal(decision.route, "RECOVER");
  assert.equal(decision.strategy, "QUERY_REPAIR");
  assert.ok(decision.cards.length >= 1, "typo repair produces grounded cards");
  assert.ok(
    decision.activationReasons.some((reason) =>
      reason.includes('"zeeker" matched "sneaker"'),
    ),
    "decision discloses the catalog-grounded repair",
  );
  for (const card of decision.cards) {
    assert.equal(card.productId, "p_shoes_running");
    assert.ok(card.satisfied.includes("category"));
  }
});

test("QUERY_REPAIR: no category expansion stays CLARIFY (no fabrication)", async () => {
  const adapter = new StubRepairAdapter([]);
  const decision = await evaluateRecovery(adapter, {
    query: "a dress under $200",
    nativeResultIds: [],
    sessionId: "repair-empty",
  });

  assert.equal(decision.route, "CLARIFY");
  assert.equal(decision.cards.length, 0);
});

/**
 * Shopify demo-catalog shape: shoe products with an EMPTY categoryPath and a
 * "Shoe size" variant option. Category evidence must come from the real
 * title; size evidence from the scoped option name.
 */
function makeUncategorizedShoe(): CatalogProduct {
  const base = makeShoeProduct();
  return {
    ...base,
    productId: "p_slides_womens",
    title: "Women's Slides",
    categoryPath: [],
    price: 25,
    variants: ["7", "7.5", "8"].map((size, i) => ({
      variantId: `p_slides_womens_v${i}`,
      sku: `SKU-SLIDE-${i}`,
      options: [{ name: "Shoe size", value: size }],
      price: 25,
      available: true,
    })),
  };
}

test("QUERY_REPAIR: uncategorized product recovers via title-derived category evidence", async () => {
  const adapter = new StubRepairAdapter([makeUncategorizedShoe()]);
  const decision = await evaluateRecovery(adapter, {
    query: "running shoes for marathon under $150",
    nativeResultIds: [],
    sessionId: "repair-uncategorized",
  });

  assert.equal(decision.route, "RECOVER");
  assert.equal(decision.strategy, "QUERY_REPAIR");
  assert.ok(decision.cards.length >= 1, "recovery produces at least one card");
  for (const card of decision.cards) {
    assert.equal(card.productId, "p_slides_womens");
    assert.ok(card.satisfied.includes("category"), "hard category is satisfied");
    assert.ok(card.price <= 150, "recovered card respects price_max");
  }
});

test("QUERY_REPAIR: absent size stays CLARIFY with zero cards (no padding)", async () => {
  const adapter = new StubRepairAdapter([makeUncategorizedShoe()]);
  const decision = await evaluateRecovery(adapter, {
    query: "marathon running shoes size 42",
    nativeResultIds: [],
    sessionId: "repair-size-absent",
  });

  assert.equal(decision.route, "CLARIFY");
  assert.equal(decision.cards.length, 0, "no padding: CLARIFY shows no cards");
  // Real size evidence is rejected as a violation, not massaged into a card.
  const sizeRejections = decision.rejectedCandidates.filter((r) =>
    r.reasons.includes("size constraint violated"),
  );
  assert.ok(
    sizeRejections.length >= 1,
    "at least one candidate rejected on hard size",
  );
});
