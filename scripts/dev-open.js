/**
 * Dev launcher: starts the Next.js server with the live-class socket attached
 * (scripts/server.mjs) and opens the default browser as soon as it responds.
 */
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");

let opened = false;

function openBrowser(url) {
  if (opened) return;
  opened = true;
  console.log(`\n> Dev server ready at ${url} — opening browser...\n`);
  switch (os.platform()) {
    case "win32":
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
      break;
    case "darwin":
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
      break;
    default:
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
  }
}

// Poll the dev server until it responds, then open the browser.
function waitForServer(url, retries = 120) {
  const req = http.get(url, () => openBrowser(url));
  req.on("error", () => {
    if (retries <= 0 || opened) return;
    setTimeout(() => waitForServer(url, retries - 1), 500);
  });
  // Consume response data so the socket is released.
  req.on("data", () => {});
  req.on("end", () => {});
}

// Start the custom server (Next + Socket.IO for the live classroom).
const server = spawn(
  process.execPath,
  ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", path.join(__dirname, "server.mjs")],
  {
    stdio: ["inherit", "pipe", "inherit"],
    env: { ...process.env, NODE_ENV: process.env.NODE_ENV || "development" },
  },
);

server.stdout.on("data", (chunk) => {
  const text = chunk.toString();
  process.stdout.write(text);
  const match = text.match(/https?:\/\/localhost:\d+/i);
  if (match) waitForServer(match[0]);
});

server.on("error", (err) => {
  console.error("Failed to start the dev server:", err);
  process.exit(1);
});

// Fallback: poll the default port when no URL was printed.
setTimeout(() => {
  if (!opened) waitForServer(`http://localhost:${process.env.PORT || 3000}`);
}, 3000);

// Forward Ctrl+C / termination to the child so the server stops cleanly.
function forwardSignal(signal) {
  process.on(signal, () => {
    server.kill("SIGINT");
    process.exit(0);
  });
}
["SIGINT", "SIGTERM"].forEach(forwardSignal);
