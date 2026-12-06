import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/** Renders `children` into the phone column's DOM node (AppFrame). */
export function portal(children: ReactNode, host: HTMLElement): ReactNode {
  return createPortal(children, host);
}
