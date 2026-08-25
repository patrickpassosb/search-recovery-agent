import { afterEach, describe, expect, it } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import DecisionCards from "../DecisionCards.tsx";
import type { DecisionCard, RecoveryDecision } from "../../loaders/recoveryGateway";

/**
 * Component tests for DecisionCards — the W09 inline recovery surface.
 *
 * The component is a pure presentational slice: it receives a `RecoveryDecision`
 * and renders at most three grounded cards. We wrap it in a QueryClientProvider
 * because the CTA buttons use `useAddToCart` (which needs the query client).
 *
 * Refinement chips POST through `invoke.site.loaders.recoveryGateway`, which
 * is an RPC to `/deco/invoke/site/loaders/recoveryGateway`. We stub
 * `globalThis.fetch` to intercept that call and return the refined decision.
 */

function makeCard(overrides: Partial<DecisionCard> = {}): DecisionCard {
  return {
    productId: "p-1",
    variantId: "v-1",
    handle: "product-1",
    title: "Product 1",
    imageUrl: null,
    price: 100,
    available: true,
    selectedOptions: [{ name: "Size", value: "M" }],
    matchScore: 1,
    satisfied: ["size"],
    relaxedSoft: [],
    unknown: [],
    reason: "satisfies size",
    rank: 1,
    ...overrides,
  };
}

function makeDecision(
  cards: DecisionCard[],
  route: RecoveryDecision["route"] = "RECOVER",
  overrides: Partial<RecoveryDecision> = {},
): RecoveryDecision {
  return {
    sessionId: "sess-1",
    route,
    strategy: "EXACT_ALTERNATIVE",
    activationReasons: ["native search returned zero results"],
    constraints: [{ kind: "size", value: "M", hardness: "hard", sourceText: "size M" }],
    cards,
    rejectedCandidates: [],
    refinementPrompt: null,
    refinementOptions: [],
    ...overrides,
  };
}

function renderCards(decision: RecoveryDecision, query = "shoes") {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <DecisionCards decision={decision} query={query} />
    </QueryClientProvider>,
  );
}

describe("DecisionCards", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
  });

  it("renders three cards with constraint badges and a reassurance line", () => {
    const cards = [
      makeCard({ productId: "p-1", title: "Product 1", satisfied: ["size"], unknown: ["color"] }),
      makeCard({ productId: "p-2", title: "Product 2", satisfied: ["size"] }),
      makeCard({ productId: "p-3", title: "Product 3", satisfied: ["size"] }),
    ];
    renderCards(makeDecision(cards));

    expect(screen.getByText(/No exact match for/)).toBeTruthy();
    expect(screen.getByText("Product 1")).toBeTruthy();
    expect(screen.getByText("Product 2")).toBeTruthy();
    expect(screen.getByText("Product 3")).toBeTruthy();

    // Satisfied hard constraints render as green icon-only badges (no text).
    expect(screen.getAllByRole("img", { name: /Satisfies size/ }).length).toBe(3);

    // Unknown evidence is marked as unknown rather than silently upgraded.
    expect(screen.getByText("color unknown")).toBeTruthy();
  });

  it("shows an unavailable badge and disables Buy now for unavailable products", () => {
    const cards = [
      makeCard({ productId: "p-1", title: "In stock item", available: true }),
      makeCard({ productId: "p-2", title: "Out of stock item", available: false }),
    ];
    renderCards(makeDecision(cards));

    expect(screen.getByText("Unavailable")).toBeTruthy();

    const unavailableCard = screen.getByText("Unavailable").closest("article")!;
    const buyNow = within(unavailableCard).getByRole("button", { name: "Buy now" });
    expect(buyNow.disabled).toBe(true);

    const availableCard = screen.getByText("In stock item").closest("article")!;
    const availableBuyNow = within(availableCard).getByRole("button", { name: "Buy now" });
    expect(availableBuyNow.disabled).toBe(false);
  });

  it("renders the clarification panel for a CLARIFY decision", () => {
    renderCards(makeDecision([], "CLARIFY"));
    expect(screen.getByRole("region", { name: "Search clarification" })).toBeTruthy();
    expect(screen.getByText("Tell me a bit more about what you are looking for.")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Refine your search" })).toBeTruthy();
  });

  it("still renders nothing for an empty NATIVE_OK decision", () => {
    const { container } = renderCards(makeDecision([], "NATIVE_OK"));
    expect(container.firstChild).toBeNull();
  });

  it("caps at three cards even when the decision carries five", () => {
    const cards = [1, 2, 3, 4, 5].map((i) =>
      makeCard({ productId: `p-${i}`, title: `Product ${i}` }),
    );
    renderCards(makeDecision(cards));

    expect(screen.getAllByRole("article").length).toBe(3);
    expect(screen.getByText("Product 1")).toBeTruthy();
    expect(screen.getByText("Product 3")).toBeTruthy();
    expect(screen.queryByText("Product 4")).toBeNull();
    expect(screen.queryByText("Product 5")).toBeNull();
  });

  it("uses a larger product image area (h-56/h-64)", () => {
    renderCards(makeDecision([makeCard({ productId: "p-1", title: "Product 1" })]));
    const image = document.querySelector(".h-56");
    expect(image).toBeTruthy();
    expect(image?.className).toContain("sm:h-64");
  });

  it("shows refinement chips under the grid for RECOVER", () => {
    renderCards(
      makeDecision([makeCard({ productId: "p-1", title: "Product 1" })], "RECOVER", {
        refinementPrompt: "Would you like to narrow it down?",
        refinementOptions: ["Under $50", "Size M"],
      }),
    );

    expect(screen.getByText("Would you like to narrow it down?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Under $50" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Size M" })).toBeTruthy();
    // When chips render, the "Refine to see more options" dead text is hidden —
    // the chips themselves are the invitation.

    // The chips render after (below) the product grid in document order.
    const section = screen.getByRole("region", { name: "Recovery suggestions" });
    const grid = section.querySelector(".grid");
    const chips = section.querySelector("[aria-label='Refine your search']");
    expect(grid).toBeTruthy();
    expect(chips).toBeTruthy();
    expect(grid!.compareDocumentPosition(chips!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("refines in place when a chip is clicked", async () => {
    const refined = makeDecision(
      [makeCard({ productId: "p-2", variantId: "v-2", title: "Refined Product" })],
      "RECOVER",
    );
    refined.sessionId = "sess-1";

    let refineBody: Record<string, unknown> | null = null;
    globalThis.fetch = (async (input: any, init?: any) => {
      if (String(input).includes("/deco/invoke/")) {
        refineBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(JSON.stringify(refined), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch in component test: ${input}`);
    }) as typeof fetch;

    const decision = makeDecision([makeCard({ productId: "p-1", title: "Product 1" })], "RECOVER", {
      refinementOptions: ["Under $50"],
    });
    decision.sessionId = "sess-1";

    renderCards(decision);

    expect(screen.getByText("Product 1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Under $50" }));

    await waitFor(() => {
      expect(screen.getByText("Refined Product")).toBeTruthy();
    });

    expect(screen.queryByText("Product 1")).toBeNull();
    expect(refineBody).toMatchObject({
      action: "refine",
      sessionId: "sess-1",
      userResponse: "Under $50",
    });
  });

  it("sends a single refine request even if the chip is double-clicked", async () => {
    let refineCalls = 0;
    let resolveRefine!: (response: Response) => void;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      if (!String(input).includes("/deco/invoke/")) {
        throw new Error(`Unexpected fetch in component test: ${input}`);
      }
      refineCalls++;
      return new Promise<Response>((resolve) => {
        resolveRefine = resolve;
      });
    }) as typeof fetch;

    const decision = makeDecision([makeCard({ productId: "p-1", title: "Product 1" })], "RECOVER", {
      refinementOptions: ["Under $50"],
    });

    renderCards(decision);

    const chip = screen.getByRole("button", { name: "Under $50" }) as HTMLButtonElement;
    fireEvent.click(chip);
    fireEvent.click(chip);

    // While the request is in flight the chip is disabled — no second POST.
    expect(chip.disabled).toBe(true);
    expect(refineCalls).toBe(1);

    resolveRefine(
      new Response("null", { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    await waitFor(() => expect(refineCalls).toBe(1));
  });

  it("uses green as icon-only (no text claims) for satisfied hard constraints", () => {
    renderCards(
      makeDecision([makeCard({ productId: "p-1", title: "Product 1", satisfied: ["size"] })]),
    );

    // The success badge is a pure icon: role=img with an aria-label, no text.
    const badge = screen.getByRole("img", { name: "Satisfies size" });
    expect(badge.closest("span")!.textContent).toBe("");

    // No shopper-facing string repeats the green claim as text.
    expect(screen.queryByText(/Satisfies size/)).toBeNull();
  });

  it("keeps the previous cards and shows a retry note when refine fails", async () => {
    globalThis.fetch = (async (input: any) => {
      if (String(input).includes("/deco/invoke/")) {
        return new Response("null", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch in component test: ${input}`);
    }) as typeof fetch;

    const decision = makeDecision([makeCard({ productId: "p-1", title: "Product 1" })], "RECOVER", {
      refinementOptions: ["Under $50"],
    });

    renderCards(decision);

    fireEvent.click(screen.getByRole("button", { name: "Under $50" }));

    await waitFor(() => {
      expect(screen.getByText(/Showing the previous matches/)).toBeTruthy();
    });
    expect(screen.getByText("Product 1")).toBeTruthy();
  });
});

describe("chip affordances", () => {
  afterEach(cleanup);
  it("CLARIFY chips expose brand-blue idle style and a >=28px touch height", () => {
    renderCards(
      makeDecision([], "CLARIFY", {
        refinementPrompt: "Which one?",
        refinementOptions: ["Under $50", "Size M"],
      }),
    );

    const chip = screen.getByRole("button", { name: "Under $50" });
    // Idle: brand-blue text + border, transparent background.
    expect(chip.style.borderColor).toBe("#155EEF");
    expect(chip.style.color).toBe("#155EEF");
    // Big clarify chips meet/exceed the 28px touch-height floor.
    expect(chip.className).toContain("min-h-[36px]");
  });

  it("recovery chips go solid brand blue while their refinement is active", () => {
    renderCards(
      makeDecision([makeCard({ productId: "p-1", title: "Product 1" })], "RECOVER", {
        refinementOptions: ["Under $50"],
      }),
    );

    const chip = screen.getByRole("button", { name: "Under $50" });
    expect(chip.className).toContain("min-h-[28px]");
    expect(chip.getAttribute("aria-pressed")).toBe("false");

    // Pressing a chip flips it to the solid active state.
    fireEvent.pointerDown(chip);
    expect(chip.style.backgroundColor).toBe("#155EEF");
    expect(chip.style.color).toBe("#FFFFFF");
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    fireEvent.pointerUp(chip);
    fireEvent.pointerLeave(chip);
  });
});
