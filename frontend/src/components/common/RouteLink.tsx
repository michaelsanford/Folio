import React from "react";
import { navigate, routeHref, type NavTab, type RouteParams } from "../../utils/route";

interface RouteLinkProps extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick"> {
  view: NavTab;
  /** Ids, dates and fixed words only: anything typed would be lost in a new tab. */
  params?: RouteParams;
}

/** A real link to a place in the app, which opens in place on a plain click. */
export const RouteLink: React.FC<RouteLinkProps> = ({ view, params = {}, children, ...rest }) => (
  <a
    {...rest}
    href={routeHref({ view, params })}
    onClick={(e) => {
      // Leave opening in a new tab or window to the browser.
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigate(view, params);
    }}
  >
    {children}
  </a>
);
