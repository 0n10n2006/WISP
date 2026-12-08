// Drives Wisp's own page through the WebView2 DevTools protocol, for tests/visualizer_e2e.py: it clicks the notch
// and types into the command bar inside that page only, so no keystroke or click ever reaches another window.
// The test starts Wisp with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port> (localhost only).
//   node tests/cdp.mjs <port> bar <text>     opens the bar if needed, types <text>, presses Enter in the page
const [port, action, ...rest] = process.argv.slice(2);
const text = rest.join(" ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function islandPage() {
  for (let i = 0; i < 40; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      // The island is index.html without ?window=… (settings and capture windows have a query).
      const page = pages.find((p) => p.type === "page" && /localhost:1420\/?(index\.html)?$/.test(p.url));
      if (page) return page;
    } catch {}
    await sleep(250);
  }
  throw new Error("Wisp's island page did not appear on the DevTools port");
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
  (await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });

if (action === "bar") {
  const input = `document.querySelector('[role="combobox"]')`;
  if (!(await evaluate(`!!${input}`))) {
    await evaluate(`document.querySelector('[aria-label^="Open Wisp" i]')?.click()`);
    for (let i = 0; i < 40 && !(await evaluate(`!!${input}`)); i++) await sleep(100);
  }
  if (!(await evaluate(`!!${input}`))) throw new Error("the command bar did not open");
  await evaluate(`(${input}).focus(), (${input}).select(), true`);
  await cdp.send("Input.insertText", { text }); // replaces the selection, like typing over it
  await sleep(900); // results settle
  const top = await evaluate(`document.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? ""`);
  for (const type of ["keyDown", "keyUp"])
    await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : undefined });
  console.log(JSON.stringify({ typed: text, ran: top.slice(0, 60) }));
} else {
  throw new Error(`unknown action ${action}`);
}
cdp.close();
