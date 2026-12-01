// Shared loading + error states for a screen, so every screen fails the SAME
// safe, recoverable way instead of hanging blank (pro-grade audit T1-1).

// A quiet placeholder while a screen's data loads. Matches the old
// `<div className="screen" />` blank, kept as one component for consistency.
export function ScreenLoading() {
  return (
    <div className="screen" role="status" aria-busy="true" aria-live="polite">
      <span className="loading-spinner" aria-hidden="true" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

// The same spinner, for a screen that already shows its own navbar and heading
// while the body loads (so the heading is there for the screen announcement).
export function LoadingBody() {
  return (
    <div role="status" aria-busy="true" aria-live="polite">
      <span className="loading-spinner" aria-hidden="true" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

// A recoverable error card: tells the user their data is safe and offers Retry.
// Never leaves them stranded on a blank screen.
export function ScreenError({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="screen">
      <div className="card">
        <h2>Couldn't load this screen</h2>
        <p className="report-note" style={{ marginBottom: 12 }}>
          Something didn't finish loading. Your saved data is safe on this device — this is
          usually a momentary hiccup.
        </p>
        {onRetry && (
          <button className="button" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    </div>
  );
}

/** The app sets the tab title from the screen heading once, when a screen opens
 *  (App.tsx). A screen whose heading only becomes specific after its record loads
 *  calls this then, in the same title format, so the title is not left generic. */
export function syncTitleToHeading(): void {
  const label = document.querySelector<HTMLElement>('.screen .large-title')?.textContent?.trim();
  if (label) document.title = `FirearmLog — ${label}`;
}
