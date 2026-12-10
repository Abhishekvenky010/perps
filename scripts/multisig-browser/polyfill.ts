// Injected by esbuild into the browser bundle: web3.js, beet and the
// Squads SDK reference Node globals (Buffer, process) at module init.
// Without these the bundle throws on load and no handlers ever wire up.
import { Buffer } from "buffer";

export { Buffer };

export const process = {
  env: { NODE_ENV: "production" },
  version: "",
  nextTick: (cb: (...args: any[]) => void, ...args: any[]) =>
    setTimeout(() => cb(...args), 0),
};

export const setImmediate = (
  cb: (...args: any[]) => void,
  ...args: any[]
) => setTimeout(() => cb(...args), 0);
