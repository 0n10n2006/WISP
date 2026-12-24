// Drives Wisp's own page through the WebView2 DevTools protocol, for tests/visualizer_e2e.py: it clicks the notch
// and types into the command bar inside that page only, so no keystroke or click ever reaches another window.
// The test starts Wisp with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port> (localhost only).
//   node tests/cdp.mjs <port> bar <expect> <text>   opens the bar if needed, types <text>, and presses Enter only if
//                                                  the top result matches the regex <expect> (else exits non-zero)
//   node tests/cdp.mjs <port> ready                waits until Wisp's page is up
//   node tests/cdp.mjs <port> invoke <command>      calls a Wisp command (e.g. quit_app) from its page
const [port, action, ...rest] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function islandPage() {
  // A cold start on a slow machine (first WebView2 profile, Vite's first build) takes a while.
  let seen = "no answer on the port";
  for (let i = 0; i < 180; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      // The island is index.html without ?window=… (settings and capture windows have a query).
      // Dev builds load it from Vite, release builds from tauri.localhost.
      const page = pages.find(
        (p) =>
          p.type === "page" &&
          /^http:\/\/(localhost:1420|tauri\.localhost)\/?(index\.html)?$/.test(p.url),
      );
      if (page) return page;
      seen = `pages: ${pages.map((p) => `${p.type} ${p.url}`).join(", ") || "none"}`;
    } catch (e) {
      seen = `${e.message} (${e.cause?.code ?? "?"})`;
    }
    await sleep(250);
  }
  throw new Error(`Wisp's island page did not appear on the DevTools port (${seen})`);
}

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return new Promise((resolve) => (ws.onopen = () => resolve({ send, close: () => ws.close() })));
}

const page = await islandPage();
const cdp = await connect(page.webSocketDebuggerUrl);
const evaluate = async (expression) =>
  (await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }))
    .result.value;
await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });

// Only Wisp's own page: a browser tab on the same dev URL would have no Tauri bridge.
if (!(await evaluate(`!!window.__TAURI_INTERNALS__`)))
  throw new Error("the page on this port is not Wisp's");

if (action === "ready") {
  console.log(JSON.stringify({ ready: page.url }));
} else if (action === "bar") {
  const [expect, ...words] = rest;
  const text = words.join(" ");
  const input = `document.querySelector('[role="combobox"]')`;
  // Click the notch until the bar is there (the UI may still be starting): up to 15 s.
  for (let i = 0; i < 60 && !(await evaluate(`!!${input}`)); i++) {
    if (i % 10 === 0)
      await evaluate(`document.querySelector('[aria-label^="Open Wisp" i]')?.click()`);
    await sleep(250);
  }
  if (!(await evaluate(`!!${input}`))) throw new Error("the command bar did not open");
  await evaluate(`(${input}).focus(), (${input}).select(), true`);
  await cdp.send("Input.insertText", { text }); // replaces the selection, like typing over it
  let top = "";
  for (let i = 0; i < 30 && !new RegExp(expect, "i").test(top); i++) {
    await sleep(100); // results settle
    top = await evaluate(
      `document.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? ""`,
    );
  }
  if (!new RegExp(expect, "i").test(top))
    throw new Error(`top result is "${top.slice(0, 80)}", not /${expect}/: Enter not pressed`);
  for (const type of ["keyDown", "keyUp"])
    await cdp.send("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      text: type === "keyDown" ? "\r" : undefined,
    });
  console.log(JSON.stringify({ typed: text, ran: top.slice(0, 60) }));
} else if (action === "invoke") {
  // Not awaited: quit_app ends the page before it could answer.
  await evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(rest[0])}), true`);
  console.log(JSON.stringify({ invoked: rest[0] }));
} else {
  throw new Error(`unknown action ${action}`);
}
cdp.close();
