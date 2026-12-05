import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { App } from "./App";
import { mayConnect } from "./neutralino-loader";

// Keep WebView2's native context menu off, including outside the React tree.
window.addEventListener("contextmenu", (event) => event.preventDefault(), { capture: true });

const root = document.getElementById("root");
if (!root) throw new Error("no #root element to mount into");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// init starts its own asynchronous handshake. The native client queues calls
// while it connects; neither its ready event nor a log call should gate paint.
// The external launcher owns the agent. Do not attempt os.spawnProcess in the
// page: both dev and packaged shells deliberately deny that permission.
if (mayConnect(window)) {
  try {
    window.Neutralino?.init?.();
  } catch (error) {
    console.warn("actor0: could not initialize native window controls", error);
  }
}
