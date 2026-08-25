import assert from "node:assert/strict";
import { test } from "node:test";
import type { CatalogProduct, CatalogVariant } from "../catalog/schema.js";
import { canonicalCategory, toCatalogCandidate, toCatalogCandidates } from "./catalog-bridge.js";

/**
 * Catalog-bridge regression tests (work item SR-IMPL).
 *
 * The Shopify demo store leaves its shoe products uncategorized
 * (`categoryPath: []`) and names its size option "Shoe size". The bridge must
 * still derive grounded category/size evidence from the real catalog fields —
 * the product title and the variant option — or every shoe candidate is
 * wrongly dropped as "insufficient evidence" by the domain solver.
 */

function makeProduct(overrides: Partial<CatalogProduct> = {}): CatalogProduct {
  return {
    productId: "p_test",
    title: "Test Product",
    description: "",
    brand: "Demo",
    categoryPath: [],
    price: 25,
    currency: "USD",
    imageUrls: [],
    variants: [
      {
        variantId: "p_test_v0",
        sku: "SKU-0",
        options: [{ name: "Size", value: "9" }],
        price: 25,
        available: true,
      },
    ],
    _provenance: {
      source: "test:bridge",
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
    ...overrides,
  };
}

test("category: empty categoryPath falls back to product title evidence", () => {
  const slides = makeProduct({ title: "Women's Slides" });
  const [candidate] = toCatalogCandidates([slides]);
  assert.equal(candidate.attributes.category, "shoes");
});

test("category: head noun wins over earlier category-like tokens", () => {
  // "top" alone would map to "shirt"; the title's head noun is "shoes".
  const shoes = makeProduct({ title: "High Top Canvas Shoes" });
  const [candidate] = toCatalogCandidates([shoes]);
  assert.equal(candidate.attributes.category, "shoes");
});

test("category: multi-word synonym surface in title (flip flops)", () => {
  const flops = makeProduct({ title: "Sublimation Flip Flops" });
  const [candidate] = toCatalogCandidates([flops]);
  assert.equal(candidate.attributes.category, "shoes");
});

test("category: mapped categoryPath takes precedence over the title", () => {
  const product = makeProduct({
    title: "High Top Canvas Shoes", // title alone would say "shoes"
    categoryPath: ["Apparel & Accessories", "Jewelry", "Watch Winders"],
  });
  const [candidate] = toCatalogCandidates([product]);
  assert.equal(candidate.attributes.category, "watch");
});

test("category: no evidence anywhere stays unknown (never fabricated)", () => {
  const tumbler = makeProduct({ title: "Insulated Tumbler with a Straw" });
  const [candidate] = toCatalogCandidates([tumbler]);
  assert.equal(candidate.attributes.category, "");
});

test("category: title with no category terms on an unmapped path keeps the slug", () => {
  const product = makeProduct({
    title: "Fancy Thing",
    categoryPath: ["Home & Living", "Decor", "Doodads"],
  });
  const [candidate] = toCatalogCandidates([product]);
  assert.equal(candidate.attributes.category, "doodads");
  assert.equal(canonicalCategory(product.categoryPath), "doodads");
});

test("category: non-empty unmapped categoryPath is never overridden by title inference", () => {
  // Adversarial probe: the path leaf ("Laptop Accessories") is not a known
  // solver category, but it is REAL non-empty catalog evidence. The title
  // mentions "Bag" — title inference must NOT flip the category to "bag",
  // or a hard bag constraint would accept an electronics product.
  const product = makeProduct({
    title: "Laptop Sleeve Bag",
    categoryPath: ["Electronics", "Laptop Accessories"],
  });
  const [candidate] = toCatalogCandidates([product]);
  assert.equal(candidate.attributes.category, "laptop accessories");
});

test("category: explicitly-uncategorized path falls back to title evidence", () => {
  const product = makeProduct({
    title: "Women's Slides",
    categoryPath: ["Uncategorized"],
  });
  const [candidate] = toCatalogCandidates([product]);
  assert.equal(candidate.attributes.category, "shoes");
});

test("size: scoped option names are read (Shopify 'Shoe size')", () => {
  const variant: CatalogVariant = {
    variantId: "v_shoe",
    sku: "SKU-T",
    options: [{ name: "Shoe size", value: "7" }],
    price: 40,
    available: true,
  };
  const candidate = toCatalogCandidate(makeProduct(), variant);
  assert.equal(candidate.attributes.size, "7");
});

test("size: exact 'Size' option still wins over scoped names", () => {
  const variant: CatalogVariant = {
    variantId: "v_both",
    sku: "SKU-T",
    options: [
      { name: "Shoe size", value: "7" },
      { name: "Size", value: "M" },
    ],
    price: 40,
    available: true,
  };
  const candidate = toCatalogCandidate(makeProduct(), variant);
  assert.equal(candidate.attributes.size, "M");
});

test("size: no size option stays unknown (never fabricated)", () => {
  const variant: CatalogVariant = {
    variantId: "v_plain",
    sku: "SKU-T",
    options: [{ name: "Color", value: "Black" }],
    price: 40,
    available: true,
  };
  const candidate = toCatalogCandidate(makeProduct(), variant);
  assert.equal(candidate.attributes.size, undefined);
});
