import type { ReactNode } from "react";

import { navClearanceCss } from "@/portfolios/kit/nav";
import { getPortfolio } from "@/portfolios/registry";

interface PortfolioFrameProps {
  id: number;
  children: ReactNode;
}

/**
 * Server wrapper around every portfolio page.
 *
 * - Paints <html>/<body> in the portfolio's own background (no flash of the
 *   site theme on overscroll or during navigation) and sets its colour scheme
 *   so native scrollbars/form controls match. The <style> lives inside the
 *   page tree, so it is removed when the visitor navigates elsewhere.
 * - `isolation: isolate` contains every z-index the portfolio uses, which
 *   guarantees the shared collection navigator always stays on top.
 * - `data-portfolio` scopes the few base styles portfolios get by default.
 * - `data-nav="<corner>"` and the `--nav-clear-top/right/bottom/left`
 *   variables say where the navigator sits (see kit/nav.ts). Nothing reads
 *   them until a portfolio opts in, so they change no existing layout. They
 *   are defined on this element, so content portalled outside it can't see
 *   them; use `NAV_FOOTPRINT` there.
 */
export function PortfolioFrame({ id, children }: PortfolioFrameProps) {
  const { palette, scheme, nav } = getPortfolio(id);
  const css =
    `html,body{background:${palette.bg} !important;color-scheme:${scheme} !important}` +
    `body{color:${palette.fg}}` +
    navClearanceCss(`[data-portfolio="${id}"]`, nav);

  return (
    <div data-portfolio={id} data-nav={nav} style={{ isolation: "isolate", minHeight: "100dvh" }}>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      {children}
    </div>
  );
}
