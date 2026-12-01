'use client';

import { useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Id of the dialog host that `UserShellLayout` renders inside `.user-shell`
 * but outside the page-transition wrapper.
 */
export const USER_DIALOG_ROOT_ID = 'user-dialog-root';

const subscribeNoop = () => () => {};

/** Resolves the host on the client; the DOM node identity is stable, so
 *  `useSyncExternalStore` never sees a changing snapshot. */
function getHost() {
  return document.getElementById(USER_DIALOG_ROOT_ID) ?? document.body;
}

/**
 * Renders an overlay into the shell's dialog host.
 *
 * The user center animates page transitions with framer-motion, and the
 * `filter: blur()` it leaves on the wrapper makes that wrapper the containing
 * block for every `position: fixed` descendant, so inline dialogs drift
 * off-screen on short viewports. Upstream avoids this by portalling into
 * `<body>`; we portal into a host that still sits inside `.user-shell`, so the
 * theme-scoped light overrides keep applying.
 */
export default function UserDialogPortal({ children }: { children: ReactNode }) {
  // getServerSnapshot stays null so SSR markup matches the pre-hydration client.
  const host = useSyncExternalStore(subscribeNoop, getHost, () => null);

  if (!host) return null;

  return createPortal(children, host);
}
