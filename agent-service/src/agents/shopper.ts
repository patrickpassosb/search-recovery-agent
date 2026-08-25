import { z } from "zod";
import { FunctionTool, LlmAgent } from "@google/adk";
import type { CatalogAdapter } from "../adapters/interfaces.js";
import { buildDecisionCards, type CatalogCandidate, type CandidateEvaluation } from "../domain/cards.js";
import { CATEGORY_SYNONYMS, extractConstraints } from "../domain/constraints.js";
import {
  RecoveryDecisionSchema,
  ShopperConstraintSchema,
  type RecoveryDecision,
  type ShopperConstraint,
} from "../domain/schemas.js";
import { isAmbiguousIntent, route, validateCandidates } from "../domain/solver.js";
import type { RecoverySession, SessionStore } from "../config/sessions.js";
import { createAdkModel, GeminiClient, type GeminiClientOptions } from "../llm/gemini.js";
import { toCatalogCandidates } from "./catalog-bridge.js";

/**
 * ADK shopper agent (docs/PLAN_FINAL.md §5.1).
 *
 * The agent turns a failed native search into a `RecoveryDecision`. It is a
 * Google ADK `LlmAgent` wired with Gemini 3.7 Flash and a bounded set of tools
 * mapped to deterministic domain functions. The deterministic domain layer
 * remains authoritative over catalog truth and hard-constraint enforcement:
 * the LLM may interpret intent and write explanations, but it can never invent
 * products, variants, prices, availability, or catalog evidence.
 *
 * The agent has **no** cart/checkout tools. Commerce happens only through the
 * HTTP route layer, never through the agent.
 */

// ---------------------------------------------------------------------------
// Tool parameter schemas (Zod-validated contract objects)
// ---------------------------------------------------------------------------

const NativeResultIdsSchema = z.object({
  nativeResultIds: z.array(z.string()),
});

const QuerySchema = z.object({ query: z.string() });

const SearchCatalogSchema = z.object({
  query: z.string(),
  constraints: z.array(ShopperConstraintSchema).optional(),
});

const ValidateCandidatesSchema = z.object({
  candidates: z.array(z.unknown()),
  constraints: z.array(ShopperConstraintSchema),
});

const PrepareCardsSchema = z.object({
  valid: z.array(z.unknown()),
  constraints: z.array(ShopperConstraintSchema),
});

const RefineSessionSchema = z.object({
  sessionId: z.string(),
  userResponse: z.string(),
});

// ---------------------------------------------------------------------------
// Deterministic orchestration (authoritative path)
// ---------------------------------------------------------------------------

export interface EvaluateInput {
  query: string;
  nativeResultIds?: string[];
  sessionId?: string;
}

interface CatalogGroundedTypoRepair {
  constraint: ShopperConstraint;
  products: Awaited<ReturnType<CatalogAdapter["search"]>>;
  matchedAlias: string;
}

/** Levenshtein distance for the bounded, single-token typo repair path. */
function editDistance(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    previous.splice(0, previous.length, ...current);
  }
  return previous[right.length];
}

/**
 * Repair one unknown word only when catalog evidence disambiguates it.
 *
 * `zeeker` is equally close to `sneaker` and `speaker`, so edit distance alone
 * is not authority. We search the closed category vocabulary, validate the
 * resulting products, and accept the repair only when exactly one canonical
 * category has grounded catalog coverage. Ambiguous or unsupported terms stay
 * CLARIFY instead of receiving random bestseller padding.
 */
async function findCatalogGroundedTypoRepair(
  adapter: CatalogAdapter,
  query: string,
): Promise<CatalogGroundedTypoRepair | null> {
  const normalized = query.toLowerCase().trim();
  if (!/^[a-z]{5,12}$/.test(normalized)) return null;

  const closestByCategory = new Map<
    string,
    { alias: string; distance: number; similarity: number }
  >();
  for (const [alias, category] of Object.entries(CATEGORY_SYNONYMS)) {
    if (!/^[a-z]{4,14}$/.test(alias)) continue;
    const distance = editDistance(normalized, alias);
    const similarity = 1 - distance / Math.max(normalized.length, alias.length);
    if (distance > 3 || similarity < 0.55) continue;
    const prior = closestByCategory.get(category);
    if (
      !prior ||
      similarity > prior.similarity ||
      (similarity === prior.similarity && distance < prior.distance)
    ) {
      closestByCategory.set(category, { alias, distance, similarity });
    }
  }

  const candidates = [...closestByCategory.entries()]
    .sort((a, b) => b[1].similarity - a[1].similarity || a[1].distance - b[1].distance)
    .slice(0, 4);
  if (!adapter.listProducts || candidates.length === 0) return null;

  // Use the authoritative candidate evidence path rather than the adapter's
  // lexical prefilter. Shopify collections can be empty while a real title
  // (for example "Women's Slides") still grounds the canonical shoe category.
  const catalog = await adapter.listProducts();
  const catalogCandidates = toCatalogCandidates(catalog);
  const grounded = candidates.map(([category, match]) => {
    const constraint: ShopperConstraint = {
      kind: "category",
      value: category,
      hardness: "hard",
      sourceText: normalized,
    };
    const valid = validateCandidates(catalogCandidates, [constraint]).valid;
    const validProductIds = new Set(
      valid.map((evaluation) => evaluation.candidate.productId),
    );
    const products = catalog
      .filter((product) => validProductIds.has(product.productId))
      .map((product) => ({ product, score: match.similarity }));
    return products.length > 0
      ? { constraint, products, matchedAlias: match.alias }
      : null;
  });
  const supported = grounded.filter(
    (repair): repair is CatalogGroundedTypoRepair => repair !== null,
  );
  return supported.length === 1 ? supported[0] : null;
}

/**
 * Deterministic recovery evaluation: extract constraints → search the catalog
 * → map to candidates → route. The LLM is used only to write a natural
 * clarification prompt for `CLARIFY` decisions (best-effort; the deterministic
 * prompt is kept on failure).
 */
export async function evaluateRecovery(
  adapter: CatalogAdapter,
  input: EvaluateInput,
  llm?: GeminiClient,
): Promise<RecoveryDecision> {
  let constraints = extractConstraints(input.query);
  let results = await adapter.search(input.query, constraints);
  let typoRepair: CatalogGroundedTypoRepair | null = null;
  if (
    results.length === 0 &&
    !constraints.some((constraint) => constraint.kind === "category")
  ) {
    typoRepair = await findCatalogGroundedTypoRepair(adapter, input.query);
    if (typoRepair) {
      constraints = [...constraints, typoRepair.constraint];
      results = typoRepair.products;
    }
  }
  if (results.length === 0 && constraints.length > 0) {
    // Constraint-driven retry: on refine, the combined query often carries
    // tokens that never appear in catalog text (the original failed term,
    // PT-BR replies like "moletom"). Searching by canonical constraint
    // values (e.g. "hoodie m") keeps recovery constraint-driven.
    const repairedQuery = constraints
      .map((c) => String(c.value))
      .join(" ");
    results = await adapter.search(repairedQuery, constraints);
  }
  const candidates = toCatalogCandidates(results.map((r) => r.product));
  let decision = route(input.nativeResultIds ?? [], candidates, constraints, {
    sessionId: input.sessionId,
  });
  if (typoRepair && decision.route === "RECOVER") {
    decision.activationReasons = [
      ...decision.activationReasons,
      `catalog-grounded typo repair: "${input.query}" matched "${typoRepair.matchedAlias}"`,
    ];
  }

  if (
    decision.route === "CLARIFY" &&
    constraints.length > 0 &&
    !isAmbiguousIntent(constraints) &&
    adapter.listProducts
  ) {
    // Disclosed constraint fallback (BRIEF.md jornada: the agent must show
    // 3+ relevant products automatically on a zero-results search, not just
    // ask a question). The query term itself has no catalog coverage (e.g.
    // "zeeker"), so we surface available in-catalog options that still
    // satisfy the shopper's hard constraints (e.g. size M). The storefront
    // header already discloses "não encontramos exatamente ...".
    const all = validateCandidates(
      toCatalogCandidates(await adapter.listProducts()),
      constraints,
    ).valid;
    // Presentation preference for the fallback surface: in-stock items with
    // a real price (the demo store has $0 test products), one card per
    // distinct product.
    const priced = all.filter((v) => v.candidate.price > 0);
    const pool = priced.length >= 1 ? priced : all;
    const seen = new Set<string>();
    const distinct: CandidateEvaluation[] = [];
    for (const v of pool) {
      if (seen.has(v.candidate.productId)) continue;
      seen.add(v.candidate.productId);
      distinct.push(v);
      if (distinct.length >= 12) break;
    }
    if (distinct.length >= 1) {
      decision = route(
        input.nativeResultIds ?? [],
        distinct.map((v) => v.candidate),
        constraints,
        { sessionId: input.sessionId },
      );
      if (decision.route === "RECOVER") {
        decision.activationReasons = [
          ...decision.activationReasons,
          "query term not found in catalog; showing in-stock options that satisfy the shopper's hard constraints",
        ];
      }
    }
  }

  if (decision.route === "CLARIFY" && llm) {
    try {
      // Gemini free tier can stall for 20+s on transient 503s (model under
      // high demand). The storefront callers time out around 10s, so bound
      // the best-effort prompt-writer to 5s and keep the deterministic
      // prompt when the model is slow or down.
      const PROMPT_WRITER_TIMEOUT_MS = 5_000;
      const prompt = await Promise.race([
        llm.generateText(
          `Shopper query: ${input.query}\nWrite one short, targeted clarification question in English. Only the question, no preamble.`,
          "refinement-prompt",
        ),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("prompt-writer timeout")),
            PROMPT_WRITER_TIMEOUT_MS,
          )
        ),
      ]);
      if (prompt.trim()) decision.refinementPrompt = prompt.trim();
    } catch {
      // Keep the deterministic prompt on LLM failure or timeout.
    }
  }

  // RECOVER decisions carry refinement chips so the storefront can offer
  // one-tap narrowing (plan §3.3). Derived deterministically from the cards
  // themselves — never invented: price bands come from the actual price
  // spread, and we only suggest "under $X" bands the current set satisfies.
  if (decision.route === "RECOVER" && decision.cards.length > 0) {
    const prices = decision.cards.map((c) => c.price).sort((a, b) => a - b);
    const minPrice = prices[0];
    const maxPrice = prices[prices.length - 1];
    const hasHardPrice = decision.constraints.some(
      (c) => c.kind === "price_max" && c.hardness === "hard",
    );
    const options: string[] = [];
    if (!hasHardPrice) {
      // Symbols matched to the catalog currency so chips read correctly
      // (BRL store should not show "$").
      const ccy = decision.cards[0]?.currency;
      const sym = ccy === "BRL" ? "R$" : ccy === "EUR" ? "€" : ccy === "GBP" ? "£" : "$";
      const lowerBand = Math.max(10, Math.floor(minPrice / 10) * 10);
      if (lowerBand < minPrice) options.push(`under ${sym}${lowerBand}`);
      const upperBand = Math.ceil(maxPrice / 10) * 10;
      const upper = `under ${sym}${upperBand}`;
      if (upper !== options[options.length - 1]) options.push(upper);
    }
    decision.refinementOptions = options.slice(0, 3);
    if (!decision.refinementPrompt) {
      decision.refinementPrompt = "Want me to narrow these down?";
    }
  }

  return RecoveryDecisionSchema.parse(decision);
}

/**
 * Deterministic refinement: fold the user's response into the original query
 * and re-evaluate within the same session.
 */
export async function refineRecovery(
  adapter: CatalogAdapter,
  session: RecoverySession,
  userResponse: string,
  llm?: GeminiClient,
): Promise<RecoveryDecision> {
  const combinedQuery = `${session.query} ${userResponse}`.trim();
  return evaluateRecovery(
    adapter,
    {
      query: combinedQuery,
      nativeResultIds: session.nativeResultIds,
      sessionId: session.sessionId,
    },
    llm,
  );
}

// ---------------------------------------------------------------------------
// ADK tools
// ---------------------------------------------------------------------------

/**
 * Build a `FunctionTool` from a typed Zod parameter schema and a typed
 * execute function. The ADK bundles its own zod (v4) while this project uses
 * zod v3, so the schema and execute are cast to the ADK's expected types; the
 * schemas are only used to generate function declarations at runtime and the
 * domain functions remain the source of truth for validation.
 */
function tool<T extends z.ZodTypeAny>(
  name: string,
  description: string,
  parameters: T,
  execute: (input: z.infer<T>) => unknown,
): FunctionTool {
  return new FunctionTool({
    name,
    description,
    parameters: parameters as never,
    execute: execute as never,
  });
}

/**
 * Build the bounded ADK tools mapped to deterministic domain functions.
 *
 * `refine_session` needs the session store to resolve the prior session; the
 * other tools are pure domain functions.
 */
export function buildShopperTools(
  adapter: CatalogAdapter,
  sessionStore?: SessionStore,
): FunctionTool[] {
  return [
    tool(
      "inspect_native_results",
      "Inspect the native search results by product ID. Returns only products that exist in the catalog; never invents products.",
      NativeResultIdsSchema,
      async ({ nativeResultIds }) => {
        const products = [];
        for (const id of nativeResultIds) {
          const product = await adapter.getProduct(id);
          if (product) products.push(product);
        }
        return { products };
      },
    ),
    tool(
      "extract_constraints",
      "Extract shopper constraints (category, price_max, size, color, compatibility, intended_use) from a raw English query. Deterministic and LLM-free.",
      QuerySchema,
      ({ query }) => extractConstraints(query),
    ),
    tool(
      "search_catalog",
      "Search the catalog for products matching a query and optional hard constraints. Returns grounded candidates only; never invents products.",
      SearchCatalogSchema,
      async ({ query, constraints }) => {
        const results = await adapter.search(query, constraints);
        return toCatalogCandidates(results.map((r) => r.product));
      },
    ),
    tool(
      "validate_candidates",
      "Validate catalog candidates against shopper constraints. Returns valid candidates and rejected candidates with classifications.",
      ValidateCandidatesSchema,
      ({ candidates, constraints }) =>
        validateCandidates(candidates as CatalogCandidate[], constraints),
    ),
    tool(
      "prepare_decision_cards",
      "Build at most three grounded Decision Cards from validated candidates, ranked deterministically.",
      PrepareCardsSchema,
      ({ valid, constraints }) =>
        buildDecisionCards(valid as CandidateEvaluation[], constraints),
    ),
    tool(
      "refine_session",
      "Refine an existing recovery session with the shopper's follow-up response, producing an updated recovery decision.",
      RefineSessionSchema,
      async ({ sessionId, userResponse }) => {
        if (!sessionStore) {
          throw new Error("refine_session requires a session store");
        }
        const session = sessionStore.get(sessionId);
        if (!session) {
          throw new Error(`session ${sessionId} not found`);
        }
        return refineRecovery(adapter, session, userResponse);
      },
    ),
  ];
}

// ---------------------------------------------------------------------------
// ADK agent
// ---------------------------------------------------------------------------

const AGENT_INSTRUCTION = `You are the Recova shopper recovery agent. A shopper's native
search has failed or returned results that violate their constraints. Your job
is to produce a grounded RecoveryDecision.

Use the available tools in this order when evidence is needed:
1. extract_constraints to understand what the shopper asked for.
2. search_catalog to find grounded catalog candidates.
3. validate_candidates to enforce hard constraints.
4. prepare_decision_cards to build at most three Decision Cards.

Rules:
- Never invent products, variants, prices, availability, or catalog evidence.
- Every product/variant ID you emit must come from a tool result.
- Ask at most one targeted clarification at a time.
- Stop when no valid candidate exists; do not pad results.`;

/**
 * Build the ADK `LlmAgent` wired with Gemini 3.7 Flash and the bounded tools.
 */
export function buildShopperAgent(
  adapter: CatalogAdapter,
  sessionStore?: SessionStore,
): LlmAgent {
  return new LlmAgent({
    name: "shopper",
    description: "Recova shopper recovery agent",
    model: createAdkModel(),
    instruction: AGENT_INSTRUCTION,
    tools: buildShopperTools(adapter, sessionStore),
  });
}

// ---------------------------------------------------------------------------
// Convenience facade
// ---------------------------------------------------------------------------

/**
 * A single object bundling the adapter, LLM client, and ADK agent for a
 * merchant. The HTTP route layer uses `evaluate`/`refine`; the ADK agent is
 * the real-model orchestration path.
 */
export class ShopperAgent {
  readonly adapter: CatalogAdapter;
  readonly llm: GeminiClient;
  readonly adkAgent: LlmAgent;

  constructor(
    adapter: CatalogAdapter,
    options: GeminiClientOptions = {},
    sessionStore?: SessionStore,
  ) {
    this.adapter = adapter;
    this.llm = new GeminiClient(options);
    this.adkAgent = buildShopperAgent(adapter, sessionStore);
  }

  evaluate(input: EvaluateInput): Promise<RecoveryDecision> {
    return evaluateRecovery(this.adapter, input, this.llm);
  }

  refine(session: RecoverySession, userResponse: string): Promise<RecoveryDecision> {
    return refineRecovery(this.adapter, session, userResponse, this.llm);
  }
}
