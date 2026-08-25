import { afterEach, describe, expect, it } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import RecoveryDiagnostics from "../RecoveryDiagnostics.tsx";
import { recovaDefaultTheme } from "../recovaTheme.ts";
import type { RecoveryDecision } from "../../loaders/recoveryGateway";

/**
 * Component tests for RecoveryDiagnostics — the dev-only "why is this here?"
 * drawer rendered under the decision cards.
 *
 * The drawer is gatekept by `import.meta.env.DEV` or `?debug=1`; the
 * component exposes an explicit `debug` prop override so tests can force both
 * branches deterministically.
 */

function makeDecision(overrides: Partial<RecoveryDecision> = {}): RecoveryDecision {
  return {
    sessionId: "sess-1",
    route: "RECOVER",
    strategy: "SOFT_PREFERENCE_RELAXATION",
    activationReasons: ["zero results"],
    constraints: [
      { kind: "size", value: "M", hardness: "hard", sourceText: "size M" },
      { kind: "color", value: "black", hardness: "soft", sourceText: "black" },
    ],
    cards: [],
    rejectedCandidates: [
      {
        productId: "p-bad",
        reasons: ["wrong size"],
        classification: "HARD_CONSTRAINT_VIOLATION",
      },
      {
        productId: "p-oos",
        reasons: [],
        classification: "UNAVAILABLE",
      },
    ],
    refinementPrompt: null,
    refinementOptions: [],
    ...overrides,
  };
}

describe("RecoveryDiagnostics", () => {
  afterEach(cleanup);

  it("renders nothing without the dev/debug flag (production guard)", () => {
    const { container } = render(<RecoveryDiagnostics decision={makeDecision()} debug={false} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders the toggle when debug is enabled, collapsed by default", () => {
    render(<RecoveryDiagnostics decision={makeDecision()} debug />);

    const toggle = screen.getByRole("button", { name: "Why is this here? (debug)" });
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    // Collapsed: none of the detail labels leak out before expanding.
    expect(screen.queryByText("Route")).toBeNull();
    expect(screen.queryByText("Rejected candidates")).toBeNull();
  });

  it("expands to show route, strategy, hard/soft constraints and rejections", () => {
    render(<RecoveryDiagnostics decision={makeDecision()} debug />);

    fireEvent.click(screen.getByRole("button", { name: "Why is this here? (debug)" }));

    expect(screen.getByText("RECOVER")).toBeTruthy();
    expect(screen.getByText("SOFT_PREFERENCE_RELAXATION")).toBeTruthy();

    // Constraint badges disclose hardness, in English.
    expect(screen.getByText("size: M (hard)")).toBeTruthy();
    expect(screen.getByText("color: black (soft)")).toBeTruthy();

    // Rejected candidates render their classification verbatim.
    expect(screen.getByText("p-bad")).toBeTruthy();
    expect(screen.getByText("HARD_CONSTRAINT_VIOLATION")).toBeTruthy();
    expect(screen.getByText("p-oos")).toBeTruthy();
    expect(screen.getByText("UNAVAILABLE")).toBeTruthy();
  });

  it("shows empty states when the decision carries no constraints/rejections", () => {
    render(
      <RecoveryDiagnostics
        decision={makeDecision({ constraints: [], rejectedCandidates: [] })}
        debug
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Why is this here? (debug)" }));

    expect(screen.getAllByText("None").length).toBe(2);
  });

  it("activates via the ?debug=1 URL flag", () => {
    window.history.pushState({}, "", "/?debug=1");
    try {
      render(<RecoveryDiagnostics decision={makeDecision()} />);
      expect(screen.getByRole("button", { name: "Why is this here? (debug)" })).toBeTruthy();
    } finally {
      window.history.pushState({}, "", "/");
    }
  });

  it("default theme copy is English", () => {
    expect(recovaDefaultTheme.copy.closeAria).toBe("Close");
    expect(recovaDefaultTheme.copy.send).toBe("Send");
    expect(recovaDefaultTheme.copy.thinking).toBe("Thinking...");
    expect(recovaDefaultTheme.copy.addToCart).toBe("Add to cart");
    expect(recovaDefaultTheme.copy.buy).toBe("Buy now");
    expect(recovaDefaultTheme.copy.failedTitle).toBe("No purchase");
    expect(recovaDefaultTheme.copy.buySuccessTitle).toBe("Added to cart!");
  });
});
