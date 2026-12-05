#!/usr/bin/env node
/**
 * Launch the desktop app end-to-end: start the agent, write its port where the
 * UI can read it, then open Neutralino in chrome mode.
 *
 * This is the reliable dev path: it does not depend on the page being able to
 * call Neutralino's native API (which needs a valid client token — something
 * chrome mode does not inject into a fetchable globals file), and it does not
 * depend on the agent picking the dev default port. The agent prints its port; this script
 * catches it and serves it to the UI as a static file.
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, "..");
const agentBundle = path.join(web, "resources", "agent", "agent.mjs");
const servedPortFile = path.join(web, "resources", "app", "agent-port.json");
const neuExe = path.join(web, "bin", "neutralino-win_x64.exe");

const children = new Set();

function killAll() {
  for (const child of children) {
    try { child.kill(); } catch { /* already gone */ }
  }
}

process.on("exit", killAll);
process.on("SIGINT", () => { killAll(); process.exit(130); });
process.on("SIGTERM", () => { killAll(); process.exit(143); });

/** Start the agent and resolve with the port it reports on stdout. */
async function startAgent() {
  const child = spawn(process.execPath, [agentBundle], {
    cwd: web,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env },
    // Without this the child is a console application with no console to
    // inherit (the launcher started us hidden), so Windows *allocates* one and
    // a command prompt flashes on screen at every launch.
    windowsHide: true,
  });
  children.add(child);
  child.on("exit", (code, signal) => {
    children.delete(child);
    console.error(`[run] agent exited (code=${code} signal=${signal})`);
  });
  child.stderr.on("data", (d) => process.stderr.write(`[agent] ${d}`));

  const port = await new Promise((resolve, reject) => {
    // A slow boot can still publish its port. Closing the window kills this
    // child, so waiting here cannot hold up either the window or its exit.
    let buf = "";
    let listening = false;
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      process.stdout.write(`[agent] ${text}`);
      if (listening) return;
      buf = (buf + text).slice(-4_096);
      const m = /"port"\s*:\s*(\d+)\s*\}/.exec(buf);
      if (m) {
        listening = true;
        resolve(Number(m[1]));
      }
    });
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`agent exited early (code=${code})`)));
  });

  await mkdir(path.dirname(servedPortFile), { recursive: true });
  await writeFile(servedPortFile, JSON.stringify({ port, pid: child.pid }), "utf8");
  console.log(`[run] agent ready on ws://127.0.0.1:${port} (wrote ${path.relative(web, servedPortFile)})`);
}

/**
 * Hand the window's frame to the page (scripts/win-frameless.ps1).
 *
 * Windows draws three things over a borderless window that neither the config
 * nor the CSS can reach: a WS_THICKFRAME non-client band (7px a side), the 1px
 * translucent DWMWA_BORDER_COLOR line, and the corner itself, which DWM will
 * only round at 8px. The script clears the first two and cuts the third as a
 * window region at the app's 16px, then stays resident to keep that region true
 * as the window resizes. It is the same script the packaged launcher runs,
 * because a dev build and a shipped build must not disagree about the app's
 * silhouette.
 *
 * It does not exit, by design, so its own output is reported as it arrives and
 * "did it work" is answered by that output rather than by an exit code.
 */
function stripNativeFrame() {
  if (process.platform !== "win32") return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "win-frameless.ps1")],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    // The script's own words are the only report of a frame it could not
    // clear, and a frame that survives is invisible until someone looks.
    child.stdout.on("data", (d) => process.stdout.write(`[run] ${d}`));
    child.stderr.on("data", (d) => process.stderr.write(`[run] ${d}`));
    child.on("exit", (code) => resolve(code === 0));
    child.on("error", () => resolve(false));
  });
}

async function main() {
  const mode = process.argv.includes("--window") ? "window" : "chrome";

  // Do not let a stale endpoint from an interrupted launch win discovery.
  // Neutralino serves its own globals; no launcher token relay is needed.
  await rm(servedPortFile, { force: true });

  const agent = startAgent();

  // Chrome mode is the default because window mode (WebView2) segfaults
  // intermittently on some machines; pass --window for the frameless native
  // shell when it is stable.
  const neu = spawn(
    neuExe,
    [
      "--load-dir-res",
      "--path=.",
      `--mode=${mode}`,
      // Transparent window: the page's own anti-aliased 16px border-radius is
      // the silhouette, at any radius.
      //
      // This costs the taskbar and Alt-Tab previews (a layered window has no
      // redirection surface to thumbnail — measured, and the three ways out are
      // set out in scripts/win-frameless.ps1, which is where the trade is
      // documented). It is deliberate: the other two ways to get a preview cut
      // the corner to Windows' 8px, or to 16px with 1px steps and no
      // anti-aliasing.
      ...(mode === "window" ? ["--window-transparent"] : []),
    ],
    {
      cwd: web,
      // Same reason as the agent's spawn: stdio inherited from a hidden parent
      // is not a console, so the shell's own console window would appear and
      // then be hidden by Neutralino a moment later — the "command prompt
      // flashes, then the app window" that a launch looks like.
      stdio: "inherit",
      windowsHide: true,
    }
  );
  children.add(neu);

  // No native frame (see stripNativeFrame): the client area is the whole
  // window, so the app's own surfaces are the only borders.
  if (mode === "window") {
    void stripNativeFrame().then((ok) => {
      if (!ok) console.log("[run] could not strip the native frame");
    });
  }

  neu.on("exit", async (code) => {
    children.delete(neu);
    await rm(servedPortFile, { force: true }).catch(() => {});
    killAll();
    process.exit(code ?? 0);
  });
  neu.on("error", (err) => {
    console.error(`[run] failed to start Neutralino: ${err.message}`);
    killAll();
    process.exit(1);
  });

  console.log(`[run] Neutralino launched (${mode} mode). Close the window to exit.`);
  await agent.catch((error) => console.error(`[run] agent startup failed: ${error.message}`));
}

main().catch((err) => {
  console.error(`[run] ${err.stack ?? err.message}`);
  killAll();
  process.exit(1);
});

