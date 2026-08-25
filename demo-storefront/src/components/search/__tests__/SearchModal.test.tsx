import { afterEach, describe, expect, it } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import SearchModal from "../SearchModal.tsx";

describe("SearchModal", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
  });

  it("submits without starting a second recovery request", () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response(JSON.stringify({ products: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    render(<SearchModal />);
    fireEvent.click(screen.getByRole("button", { name: "What are you looking for?" }));

    const input = screen.getByRole("textbox", { name: "Search" });
    fireEvent.change(input, { target: { value: "hihi" } });
    fireEvent.submit(input.closest("form")!);

    expect(fetchCalls).toBe(0);
  });

  it("renders the zero-results recovery flow without any Portuguese copy", async () => {
    // Zero native suggestions → the inline recovery overlay mounts, talking
    // to the searchRecovery loader. Both loader calls are stubbed here.
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (!url.includes("/deco/invoke/")) {
        throw new Error(`Unexpected fetch in component test: ${url}`);
      }
      if (url.includes("searchSuggestions")) {
        return new Response(JSON.stringify({ products: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          session_id: "sess-1",
          products: [
            {
              id: "gid://1",
              title: "High Top Canvas Shoes",
              handle: "high-top-canvas-shoes",
              description: null,
              price: 120,
              image: null,
              score: 0.8,
              match_type: "MATCH",
              variant_id: "var-1",
            },
          ],
          explanation: "I picked some catalog options that may match what you're looking for.",
          follow_up_question: "Want me to refine by price, size, or style?",
          refinement_options: ["Under $150"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <SearchModal />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "What are you looking for?" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search" }), {
      target: { value: "zeeker" },
    });

    // Wait for the full recovery flow: empty state + mounted overlay.
    await waitFor(
      () => {
        expect(screen.getByText("High Top Canvas Shoes")).toBeTruthy();
      },
      { timeout: 3000 },
    );

    const body = document.body;

    // No visible Portuguese copy anywhere in the mounted modal + overlay.
    const visibleText = body.textContent ?? "";
    for (const pt of [
      "Buscando",
      "Produtos sugeridos",
      "Ver todos os resultados",
      "Nenhum produto encontrado",
      "procurando",
      "Encontrei",
      "Prefere",
    ]) {
      expect(visibleText.includes(pt)).toBe(false);
    }

    // No Portuguese accessible names either.
    const accessible = Array.from(body.querySelectorAll("[aria-label]"))
      .map((el) => el.getAttribute("aria-label") ?? "")
      .join("\n");
    for (const pt of ["Buscar", "Fechar", "Produto ", "Ver "]) {
      expect(accessible.includes(pt)).toBe(false);
    }

    // The English recovery surface is present.
    expect(accessible.includes("Product 1 of 1")).toBe(true);
    expect(accessible.includes("View High Top Canvas Shoes")).toBe(true);
    expect(screen.getByText(/I picked some catalog options/i)).toBeTruthy();
  });
});
