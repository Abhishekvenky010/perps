"use client";

import { useSyncExternalStore, type ComponentProps } from "react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";

const emptySubscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

/**
 * Hydration-safe wallet button.
 *
 * WalletMultiButton renders different markup on the server ("Select Wallet"
 * text) vs the client once a browser wallet extension is detected (adds the
 * wallet icon), which fails React hydration and regenerates the tree. Render
 * a neutral placeholder with the same classes until mounted, then swap in
 * the real button — server and first client render then match exactly.
 */
export function WalletButton(
  props: ComponentProps<typeof WalletMultiButton>
) {
  const mounted = useSyncExternalStore(
    emptySubscribe,
    getClientSnapshot,
    getServerSnapshot
  );

  if (!mounted) {
    return (
      <button
        type="button"
        disabled
        aria-hidden
        className={props.className ?? ""}
        style={{ opacity: 0.55, ...(props.style ?? {}) }}
      >
        Select Wallet
      </button>
    );
  }
  return <WalletMultiButton {...props} />;
}
