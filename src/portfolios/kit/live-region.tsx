export interface LiveRegionProps {
  /** What to announce. An empty string keeps the region silent and empty. */
  message: string;
  /**
   * "polite" (default) waits for the screen reader to finish (`role="status"`). "assertive"
   * interrupts (`role="alert"`): keep it for errors that need immediate attention.
   */
  politeness?: "polite" | "assertive";
  /**
   * Change it (a counter works) to announce the same `message` again, e.g. a second "Copied".
   * A changed `message` is announced without it.
   */
  nonce?: string | number;
  /** Default "sr-only" (announced, not shown). Pass your own class to show the text. */
  className?: string;
  id?: string;
}

/**
 * A screen-reader announcement region. Mount it with the page (empty, or with the initial text)
 * and keep it mounted: regions added together with their text are often not announced, and text
 * already present at load never is. Each new `message` or `nonce` renders the text in a fresh
 * node, so repeated messages are announced again. No state, no effects; renders the same on the
 * server and the client.
 */
export function LiveRegion({ message, politeness = "polite", nonce, className = "sr-only", id }: LiveRegionProps) {
  const assertive = politeness === "assertive";
  return (
    <div
      id={id}
      className={className}
      role={assertive ? "alert" : "status"}
      aria-live={assertive ? "assertive" : "polite"}
      aria-atomic="true"
    >
      {message ? <span key={`${nonce ?? ""}\u0000${message}`}>{message}</span> : null}
    </div>
  );
}
