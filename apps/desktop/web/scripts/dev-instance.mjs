import { createHash } from "node:crypto";
import { createConnection, createServer } from "node:net";

/** Claim one native dev window per checkout. Windows removes the pipe when
 * its owner exits, even after a crash. No titles or stale agent PIDs involved. */
export async function claimDevWindow(root, activate) {
  const key = createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0, 32);
  const pipe = `\\\\.\\pipe\\actor0-dev-${key}`;
  const server = createServer((client) => {
    // Connecting is the entire request. No arguments or paths from the peer.
    client.on("error", () => {});
    client.end();
    activate();
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(pipe, resolve);
    });
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    await new Promise((resolve, reject) => {
      const peer = createConnection(pipe);
      peer.once("error", reject);
      peer.once("connect", () => { peer.end(); resolve(); });
    });
    return false;
  }
  server.unref();
  return true;
}
