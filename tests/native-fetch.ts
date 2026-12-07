// Captures Node's native fetch *before* @coral-xyz/anchor installs its
// ponyfill on `globalThis`. The ponyfill times out against Helius, while the
// native implementation is happy-eyeballs safe.
export const nativeFetch: typeof fetch = globalThis.fetch.bind(globalThis);
