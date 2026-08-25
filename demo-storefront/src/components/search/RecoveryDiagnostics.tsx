import { useState } from "react";
import type { RecoveryDecision } from "../../loaders/recoveryGateway";
import { recovaDefaultTheme } from "./recovaTheme";

/**
 * RecoveryDiagnostics — a dev-only "why is this here?" drawer.
 *
 * Renders a small toggle (visible in `import.meta.env.DEV` or when `?debug=1`
 * is present) that expands to show the raw evidence behind a
 * `RecoveryDecision`: route, strategy, extracted constraints (hard/soft) and
 * rejected candidates with their classifications.
 *
 * Data is read ONLY from the decision object — no new fields are invented.
 */

const theme = recovaDefaultTheme;

const CONSTRAINT_LABELS: Record<string, string> = {
  category: "category",
  price_max: "price",
  size: "size",
  color: "color",
  compatibility: "compatibility",
  intended_use: "intended use",
};

function isDebugEnabled(debug?: boolean): boolean {
  if (debug !== undefined) return debug;
  try {
    const env = (import.meta as unknown as { env?: { DEV?: boolean } }).env;
    if (env?.DEV) return true;
  } catch {
    // `import.meta.env` may not exist outside Vite — treat as not-dev.
  }
  try {
    if (
      typeof window !== "undefined" &&
      (() => {
        const v = new URLSearchParams(window.location.search).get("debug");
        return v !== null && v !== "" && v !== "0" && v !== "false";
      })()
    ) {
      return true;
    }
  } catch {
    // no-op
  }
  return false;
}

export interface RecoveryDiagnosticsProps {
  decision: RecoveryDecision;
  /** Explicit override for the dev/`?debug=1` detection (used in tests). */
  debug?: boolean;
}

export default function RecoveryDiagnostics({ decision, debug }: RecoveryDiagnosticsProps) {
  const [open, setOpen] = useState(false);

  if (!isDebugEnabled(debug)) return null;

  return (
    <section
      aria-label="Recovery diagnostics"
      className="pointer-events-none fixed bottom-3 right-3 z-40 flex max-w-xs flex-col items-end gap-1.5"
    >
      {open && (
        <div
          className="pointer-events-auto flex max-h-64 flex-col gap-2.5 overflow-y-auto rounded-md border p-2.5 font-mono text-[11px] leading-relaxed shadow-lg"
          style={{ borderColor: theme.colors.border, backgroundColor: theme.colors.surface }}
        >
          <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1">
            <dt className="font-semibold" style={{ color: theme.colors.muted }}>
              Route
            </dt>
            <dd style={{ color: theme.colors.text }}>{decision.route}</dd>
            <dt className="font-semibold" style={{ color: theme.colors.muted }}>
              Strategy
            </dt>
            <dd style={{ color: theme.colors.text }}>{decision.strategy ?? "—"}</dd>
          </dl>

          <div className="flex flex-col gap-1">
            <span className="font-semibold" style={{ color: theme.colors.muted }}>
              Extracted constraints
            </span>
            {decision.constraints.length === 0 ? (
              <span style={{ color: theme.colors.muted }}>None</span>
            ) : (
              <ul className="flex flex-wrap gap-1.5">
                {decision.constraints.map((constraint, index) => (
                  <li key={`${constraint.kind}:${String(constraint.value)}:${index}`}>
                    <span
                      className="rounded-full border px-2 py-0.5"
                      style={
                        constraint.hardness === "hard"
                          ? { borderColor: theme.colors.primary, color: theme.colors.primary }
                          : { borderColor: theme.colors.border, color: theme.colors.muted }
                      }
                    >
                      {CONSTRAINT_LABELS[constraint.kind]}: {String(constraint.value)} (
                      {constraint.hardness})
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-col gap-1">
            <span className="font-semibold" style={{ color: theme.colors.muted }}>
              Rejected candidates
            </span>
            {decision.rejectedCandidates.length === 0 ? (
              <span style={{ color: theme.colors.muted }}>None</span>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {decision.rejectedCandidates.map((candidate, index) => (
                  <li key={`${candidate.productId}:${index}`}>
                    <span className="font-mono" style={{ color: theme.colors.text }}>
                      {candidate.productId}
                    </span>
                    {" — "}
                    <span style={{ color: theme.colors.muted }}>{candidate.classification}</span>
                    {candidate.reasons.length > 0 && (
                      <span style={{ color: theme.colors.muted }}>
                        {" ("}
                        {candidate.reasons.join(", ")}
                        {")"}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Tiny dock chip — deliberately low-contrast so it never competes
          with the product UI. Collapsed by default. */}
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="pointer-events-auto rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide opacity-60 transition-opacity hover:opacity-100 focus-visible:ring-2"
        style={{ borderColor: theme.colors.border, color: theme.colors.muted }}
      >
        debug
      </button>
    </section>
  );
}
