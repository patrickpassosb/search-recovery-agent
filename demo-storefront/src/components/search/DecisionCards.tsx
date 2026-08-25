import { useEffect, useState } from "react";
import { useAddToCart } from "../../platform/cart";
import { invoke } from "../../runtime";
import { recovaDefaultTheme } from "./recovaTheme";
import RecoveryDiagnostics from "./RecoveryDiagnostics";
import type { ConstraintKind, DecisionCard, RecoveryDecision } from "../../loaders/recoveryGateway";

/**
 * DecisionCards — the W09 inline recovery surface.
 *
 * Renders a grounded `RecoveryDecision` (route `RECOVER`) as at most three
 * Decision Cards below the search bar. This is the V2 replacement for the
 * conversational overlay on the zero-results path: deterministic, grounded,
 * and silent when there is nothing to recover.
 *
 * Brand rules honoured here:
 *   - green (`theme.colors.success`) is icon-only and never carries text;
 *   - relaxed soft preferences are disclosed in the card `reason` text;
 *   - unknown evidence is marked "unknown" rather than silently upgraded.
 */

const theme = recovaDefaultTheme;

const CONSTRAINT_LABELS: Record<ConstraintKind, string> = {
  category: "category",
  price_max: "price",
  size: "size",
  color: "color",
  compatibility: "compatibility",
  intended_use: "intended use",
};

function formatPrice(price: number): string {
  return `$${price.toFixed(2)}`;
}

/** Green check icon — icon only, no text (brand rule). */
function CheckIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="10" stroke={theme.colors.success} strokeWidth="2" />
      <path
        d="M8 12.5l2.5 2.5L16 9.5"
        stroke={theme.colors.success}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface DecisionCardsProps {
  decision: RecoveryDecision;
  query: string;
}

export default function DecisionCards({ decision, query }: DecisionCardsProps) {
  const addToCart = useAddToCart();

  // The decision is swapped in place during refinement (never by navigating),
  // so the component owns a local copy that starts from the server decision.
  const [current, setCurrent] = useState<RecoveryDecision>(decision);
  const [refining, setRefining] = useState<string | null>(null);
  const [refineError, setRefineError] = useState(false);

  // A new search mounts a new decision object; re-sync so a prop change
  // (rather than an in-place refine) is still reflected.
  useEffect(() => {
    setCurrent(decision);
    setRefining(null);
    setRefineError(false);
  }, [decision]);

  // CLARIFY keeps the historical behaviour: append the chosen option to the
  // query and re-run native search. (No in-place refinement here.)
  const refineWith = (extra: string) => {
    const next = `${query} ${extra}`.trim();
    window.location.assign(`/s?q=${encodeURIComponent(next)}`);
  };

  // RECOVER refinement: POST the chip to the agent's refine endpoint through
  // the gateway loader and swap the decision in place — never navigate away.
  const refineRecover = async (chip: string) => {
    // Double-click safe: ignore while a refinement is already in flight.
    if (refining !== null) return;
    setRefining(chip);
    setRefineError(false);
    try {
      const next = (await invoke.site.loaders.recoveryGateway({
        action: "refine",
        sessionId: current.sessionId,
        userResponse: chip,
      })) as RecoveryDecision | null;
      if (next) {
        setCurrent(next);
      } else {
        setRefineError(true);
      }
    } catch {
      setRefineError(true);
    } finally {
      setRefining(null);
    }
  };

  // CLARIFY: the domain refused to guess (no valid candidate). Show the
  // targeted question + refinement options instead of a dead zero-results
  // page. Chips re-run the search with the chosen option appended.
  if (decision.cards.length === 0 && decision.route === "CLARIFY") {
    return (
      <section
        aria-live="polite"
        aria-label="Search clarification"
        className="flex w-full flex-col gap-3 rounded-lg border p-4"
        style={{ borderColor: theme.colors.border, backgroundColor: theme.colors.cardBg }}
      >
        <p className="text-sm font-medium" style={{ color: theme.colors.text }}>
          No exact match for &ldquo;{query}&rdquo;
        </p>
        <p className="text-sm" style={{ color: theme.colors.muted }}>
          {decision.refinementPrompt ?? "Tell me a bit more about what you are looking for."}
        </p>
        {decision.refinementOptions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {decision.refinementOptions.map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => refineWith(option)}
                className="rounded-full border px-3 py-1.5 text-xs font-semibold transition-opacity hover:opacity-80"
                style={{ borderColor: theme.colors.primary, color: theme.colors.primary }}
              >
                {option}
              </button>
            ))}
          </div>
        )}
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const input = event.currentTarget.elements.namedItem(
              "clarify",
            ) as HTMLInputElement | null;
            if (input?.value.trim()) refineWith(input.value.trim());
          }}
        >
          <input
            name="clarify"
            type="text"
            placeholder="e.g. under $50, size M…"
            aria-label="Refine your search"
            className="grow rounded-md border px-3 py-2 text-sm outline-none"
            style={{ borderColor: theme.colors.border, color: theme.colors.text }}
          />
          <button
            type="submit"
            className="rounded-md px-4 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-80"
            style={{ backgroundColor: theme.colors.primary }}
          >
            Refine
          </button>
        </form>
        <RecoveryDiagnostics decision={decision} />
      </section>
    );
  }

  if (decision.route !== "RECOVER" || decision.cards.length === 0) {
    return null;
  }

  // The "at most three cards" rule is a domain invariant, but the component
  // still caps defensively so a solver bug can never flood the page.
  const cards = current.cards.slice(0, 3);

  const hardKinds = new Set(
    current.constraints.filter((c) => c.hardness === "hard").map((c) => c.kind),
  );

  const handleAddToCart = (card: DecisionCard) => {
    addToCart.mutate({ merchandiseId: card.variantId, quantity: 1 });
  };

  const handleBuyNow = (card: DecisionCard) => {
    addToCart.mutate(
      { merchandiseId: card.variantId, quantity: 1 },
      {
        onSuccess: (cartState) => {
          if (cartState.checkoutUrl) {
            window.location.href = cartState.checkoutUrl;
          }
        },
      },
    );
  };

  return (
    <section
      aria-live="polite"
      aria-label="Recovery suggestions"
      className="flex w-full flex-col gap-4"
    >
      <p className="text-sm font-medium" style={{ color: theme.colors.text }}>
        No exact match for &ldquo;{query}&rdquo;
      </p>

      <div className="grid w-full grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((card) => {
          const satisfiedHard = card.satisfied.filter((kind) => hardKinds.has(kind));
          const unavailable = !card.available;
          const busy = addToCart.isPending;

          return (
            <article
              key={card.productId}
              className="flex flex-col gap-3 rounded-lg border p-4 shadow-sm transition-shadow motion-reduce:transition-none hover:shadow-md"
              style={{
                backgroundColor: theme.colors.cardBg,
                borderColor: theme.colors.border,
              }}
            >
              <div
                className="h-56 w-full overflow-hidden rounded-md sm:h-64"
                style={{ backgroundColor: theme.colors.surface }}
              >
                {card.imageUrl ? (
                  <img
                    src={card.imageUrl}
                    alt={card.title}
                    className="h-full w-full object-contain"
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <div className="h-full w-full" style={{ backgroundColor: theme.colors.border }} />
                )}
              </div>

              <div className="flex flex-col gap-1">
                <h3
                  className="line-clamp-2 text-sm font-semibold leading-snug"
                  style={{ color: theme.colors.text }}
                >
                  {card.title}
                </h3>
                <p className="text-sm font-bold" style={{ color: theme.colors.primary }}>
                  {formatPrice(card.price)}
                </p>
              </div>

              {card.selectedOptions.length > 0 && (
                <ul className="flex flex-wrap gap-1.5" aria-label="Selected options">
                  {card.selectedOptions.map((option) => (
                    <li
                      key={`${option.name}:${option.value}`}
                      className="rounded-full border px-2 py-0.5 text-xs"
                      style={{
                        borderColor: theme.colors.border,
                        color: theme.colors.muted,
                      }}
                    >
                      {option.name}: {option.value}
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                {satisfiedHard.map((kind) => (
                  <span
                    key={kind}
                    role="img"
                    aria-label={`Satisfies ${CONSTRAINT_LABELS[kind]}`}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full"
                    style={{ backgroundColor: `${theme.colors.success}1A` }}
                  >
                    <CheckIcon />
                  </span>
                ))}

                {card.unknown.map((kind) => (
                  <span
                    key={kind}
                    className="rounded-full border px-2 py-0.5 text-xs"
                    style={{
                      borderColor: theme.colors.border,
                      color: theme.colors.muted,
                    }}
                  >
                    {CONSTRAINT_LABELS[kind]} unknown
                  </span>
                ))}

                {unavailable && (
                  <span
                    className="rounded-full px-2 py-0.5 text-xs font-semibold"
                    style={{
                      backgroundColor: `${theme.colors.danger}1A`,
                      color: theme.colors.danger,
                    }}
                  >
                    Unavailable
                  </span>
                )}
              </div>

              {card.reason && (
                <p className="text-xs leading-relaxed" style={{ color: theme.colors.muted }}>
                  {card.reason}
                </p>
              )}

              <div className="mt-auto flex gap-2">
                <button
                  type="button"
                  onClick={() => handleAddToCart(card)}
                  disabled={busy || unavailable}
                  className="flex-1 rounded-md border px-3 py-2 text-xs font-semibold transition-opacity motion-reduce:transition-none hover:opacity-80 focus-visible:ring-2 disabled:opacity-40"
                  style={{
                    borderColor: theme.colors.primary,
                    color: theme.colors.primary,
                    backgroundColor: "transparent",
                  }}
                >
                  Add to cart
                </button>
                <button
                  type="button"
                  onClick={() => handleBuyNow(card)}
                  disabled={busy || unavailable}
                  className="flex-1 rounded-md px-3 py-2 text-xs font-semibold text-white transition-opacity motion-reduce:transition-none hover:opacity-80 focus-visible:ring-2 disabled:opacity-40"
                  style={{ backgroundColor: theme.colors.primary }}
                >
                  Buy now
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {/* Refinement layer (the missing conversations) — under the grid. */}
      <div className="flex flex-col gap-2">
        {current.refinementPrompt && (
          <p className="text-sm" style={{ color: theme.colors.muted }}>
            {current.refinementPrompt}
          </p>
        )}
        {current.refinementOptions.length > 0 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Refine your search">
            {current.refinementOptions.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => refineRecover(chip)}
                disabled={refining !== null}
                className="rounded-full border px-3 py-1.5 text-xs font-semibold transition-opacity motion-reduce:transition-none hover:opacity-80 focus-visible:ring-2 disabled:opacity-40"
                style={{ borderColor: theme.colors.primary, color: theme.colors.primary }}
              >
                {chip}
              </button>
            ))}
          </div>
        )}

        {/* Soft hint: the solver caps at three cards, so instead of a "show
            more" expander we invite a refinement to surface other options. */}
        <p className="text-xs" style={{ color: theme.colors.muted }}>
          Refine to see more options
        </p>

        {refining !== null && (
          <div
            className="flex items-center gap-2 text-xs"
            style={{ color: theme.colors.muted }}
            role="status"
            aria-live="polite"
          >
            <span className="loading loading-spinner loading-xs" />
            Refining…
          </div>
        )}

        {refineError && (
          <p
            className="text-xs"
            style={{ color: theme.colors.danger }}
            role="status"
            aria-live="polite"
          >
            Couldn&apos;t refresh your options. Showing the previous matches.
          </p>
        )}
      </div>

      <RecoveryDiagnostics decision={current} />
    </section>
  );
}
