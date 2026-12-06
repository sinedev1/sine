import type { ReactNode } from "react";

/** Native has no DOM: the frame never portals there (see framePortal.web.ts). */
export function portal(children: ReactNode, _host: unknown): ReactNode {
  return children;
}
