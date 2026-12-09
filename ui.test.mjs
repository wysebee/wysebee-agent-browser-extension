// The pages' shared helpers (ui/shared.js): asking the worker, the translations, the
// element builder, typed sites and the approval list. "Nothing here" (null, false) is
// never drawn, in particular never as the text "null".
//
// No browser: a small fake DOM and a fake chrome.runtime, with the locale files read
// from this repository as the extension would fetch them.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

class FakeNode {
  constructor(text = "") {
    this.text = text;
    this.kids = [];
  }
  replaceChildren(...kids) {
    this.kids = kids.map((k) => (k instanceof FakeNode ? k : new FakeNode(String(k))));
  }
}

class FakeElement extends FakeNode {
  constructor(tag) {
    super();
    this.tag = tag;
    this.attrs = {};
    this.listeners = {};
  }
  append(...kids) {
    this.kids.push(...kids);
  }
  set textContent(v) {
    this.kids.push(new FakeNode(String(v)));
  }
  setAttribute(name, value) {
    this.attrs[name] = value;
  }
  addEventListener(type, fn) {
    this.listeners[type] = fn;
  }
  /** Every text below this node, in order. */
  get allText() {
    return this.kids.map((k) => (k instanceof FakeElement ? k.allText : k.text)).join("");
  }
}

globalThis.Node = FakeNode;
globalThis.document = {
  documentElement: { dataset: {} },
  createTextNode: (text) => new FakeNode(text),
  createElement: (tag) => new FakeElement(tag),
};

// The worker, and the extension's files.
const messages = [];
let worker = async (message) => ({ echo: message });
const fetched = [];
globalThis.chrome = {
  runtime: {
    sendMessage: (message) => {
      messages.push(message);
      return worker(message);
    },
    getURL: (rel) => `chrome-extension://abc/${rel}`,
  },
};
globalThis.fetch = async (url) => {
  fetched.push(url);
  const rel = url.replace("chrome-extension://abc/", "");
  if (rel === "locales/broken.json") throw new Error("the file could not be read");
  const file = new URL(`./${rel}`, import.meta.url);
  if (!fs.existsSync(file)) return { ok: false, json: async () => ({}) };
  return { ok: true, json: async () => JSON.parse(fs.readFileSync(file, "utf8")) };
};

const { BOOKMARKS_ORIGIN } = await import("./policy.js");
const { LANGUAGE_NAMES, THEMES, approvalList, children, copyButton, el, fill, send, t, toSiteUrl, useLanguage, useTheme } = await import("./ui/shared.js");
const en = JSON.parse(fs.readFileSync(new URL("./locales/en.json", import.meta.url), "utf8"));
const fr = JSON.parse(fs.readFileSync(new URL("./locales/fr.json", import.meta.url), "utf8"));
const withOrigin = (template, origin) => template.replace(/\{\{\s*origin\s*\}\}/, origin);

test("children() drops null and false, at any depth, and keeps 0 and text", () => {
  const a = new FakeNode("a");
  assert.deepEqual(children(null, a, false, [null, [undefined, "b", false]], 0), [a, "b", 0]);
  assert.deepEqual(children(null, false, [null]), []);
});

test("fill() never draws a null as text", () => {
  const box = new FakeNode();
  const p = new FakeNode("p");
  fill(box, null, p, false, [null, "hi"]);
  assert.deepEqual(box.kids.map((k) => k.text), ["p", "hi"]);
  assert.equal(box.kids[0], p);
  fill(box, null);
  assert.deepEqual(box.kids, []);
});

test("the pages draw only through fill() and el(), never replaceChildren", () => {
  for (const file of ["ui/panel.js", "ui/approval.js", "ui/welcome.js"]) {
    const source = fs.readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.ok(!/\.replaceChildren\(/.test(source), `${file} calls replaceChildren`);
  }
});

test("el() keeps its text when it has no children, and draws no null", () => {
  assert.deepEqual(el("button", { text: "Pair" }).kids.map((k) => k.text), ["Pair"]);
  assert.deepEqual(el("p", { text: "A" }, null, "b", false).kids.map((k) => k.text), ["A", "b"]);
  assert.deepEqual(el("p").kids, []);
});

test("el() sets classes, listeners, properties and attributes, and skips null and false", () => {
  let clicked = 0;
  const node = el("input", {
    class: "btn primary",
    onclick: () => clicked++,
    checked: true,
    disabled: true,
    value: "x",
    selected: true,
    hidden: true,
    maxlength: 60,
    title: null,
    placeholder: false,
  });
  assert.equal(node.className, "btn primary");
  node.listeners.click();
  assert.equal(clicked, 1);
  assert.deepEqual([node.checked, node.disabled, node.value, node.selected], [true, true, "x", true]);
  assert.deepEqual(node.attrs, { hidden: "", maxlength: "60" });
});

test("send() answers what the worker said, or null when it does not answer", async () => {
  assert.deepEqual(await send({ type: "get_state" }), { echo: { type: "get_state" } });
  worker = async () => {
    throw new Error("Could not establish connection. Receiving end does not exist.");
  };
  assert.equal(await send({ type: "get_state" }), null);
  assert.deepEqual(messages, [{ type: "get_state" }, { type: "get_state" }]);
});

test("messages come in the chosen language, then English, then the key", async () => {
  assert.equal(t("approval.deny"), "approval.deny"); // nothing loaded yet
  assert.equal(await useLanguage("fr"), true);
  assert.equal(document.documentElement.lang, "fr");
  assert.equal(t("approval.deny"), fr.approval.deny);
  assert.equal(t("approval.alwaysAllowTitle", { origin: "https://a.example" }), withOrigin(fr.approval.alwaysAllowTitle, "https://a.example"));
  assert.equal(t("no.such.key"), "no.such.key");
  assert.deepEqual([...fetched].sort(), ["chrome-extension://abc/locales/en.json", "chrome-extension://abc/locales/fr.json"]);

  // The same language again changes nothing and reads nothing.
  assert.equal(await useLanguage("fr"), false);
  assert.equal(fetched.length, 2);
});

test("a language whose file is missing or unreadable falls back to English, each read once", async () => {
  fetched.length = 0;
  assert.equal(await useLanguage("xx"), true);
  assert.equal(t("approval.deny"), en.approval.deny);
  assert.deepEqual(fetched, ["chrome-extension://abc/locales/xx.json"]); // English is kept
  assert.equal(await useLanguage("broken"), true);
  assert.equal(document.documentElement.lang, "broken");
  assert.equal(t("approval.deny"), en.approval.deny);
  // A language once read is not read again.
  fetched.length = 0;
  await useLanguage("fr");
  assert.equal(t("approval.deny"), fr.approval.deny);
  assert.deepEqual(fetched, []);
  await useLanguage("en");
});

test("a chosen theme is set on the page; anything else follows the computer's look", () => {
  const { dataset } = document.documentElement;
  assert.deepEqual(THEMES, ["", "light", "dark"]);
  useTheme("dark");
  assert.equal(dataset.theme, "dark");
  useTheme("light");
  assert.equal(dataset.theme, "light");
  for (const other of ["", undefined, "sepia"]) {
    useTheme("dark");
    useTheme(other);
    assert.equal("theme" in dataset, false);
  }
  // Every theme offered has its words.
  for (const theme of THEMES) assert.equal(typeof en.settings.theme[theme || "system"], "string");
});

test("the copy button copies the code as shown, shows a check for a moment, then goes back", async () => {
  const copied = [];
  let refuse = false;
  Object.defineProperty(globalThis, "navigator", {
    value: {
      clipboard: {
        writeText: async (text) => {
          if (refuse) throw new Error("Document is not focused.");
          copied.push(text);
        },
      },
    },
    configurable: true,
  });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const button = copyButton("ABCD-EFGH", en.pair.copy, en.pair.copied, 30);
  const look = () => [button.className, button.attrs["aria-label"], button.attrs.title];
  assert.equal(button.tag, "button");
  assert.equal(button.attrs.type, "button"); // never submits a form
  assert.deepEqual(look(), ["icon-btn copy", "Copy pairing code", "Copy pairing code"]);

  await button.listeners.click();
  assert.deepEqual(copied, ["ABCD-EFGH"]);
  assert.deepEqual(look(), ["icon-btn copy copied", en.pair.copied, en.pair.copied]);
  // A second click starts the moment again, rather than ending at the first one's time.
  await wait(20);
  await button.listeners.click();
  await wait(20);
  assert.deepEqual(look(), ["icon-btn copy copied", en.pair.copied, en.pair.copied]);
  await wait(30);
  assert.deepEqual(look(), ["icon-btn copy", en.pair.copy, en.pair.copy]);

  // A copy the browser refuses shows no check.
  refuse = true;
  await button.listeners.click();
  assert.deepEqual(look(), ["icon-btn copy", en.pair.copy, en.pair.copy]);
  assert.deepEqual(copied, ["ABCD-EFGH", "ABCD-EFGH"]);
});

test("every language offered is named in itself", () => {
  assert.deepEqual(LANGUAGE_NAMES.map((l) => l.code), ["en", "fr", "ja", "zh-CN", "zh-TW"]);
});

test("a typed site becomes an http(s) origin: local hosts are http, the rest https", () => {
  assert.equal(toSiteUrl("example.com"), "https://example.com");
  assert.equal(toSiteUrl("  Example.com/path?q=1 "), "https://example.com");
  assert.equal(toSiteUrl("localhost:3000"), "http://localhost:3000");
  assert.equal(toSiteUrl("127.0.0.1:8080/x"), "http://127.0.0.1:8080");
  assert.equal(toSiteUrl("app.localhost"), "http://app.localhost");
  assert.equal(toSiteUrl("http://example.com:8080/a"), "http://example.com:8080");
  assert.equal(toSiteUrl("HTTPS://Example.com"), "https://example.com");
  assert.equal(toSiteUrl("ftp://example.com"), null);
  assert.equal(toSiteUrl("chrome-extension://abc/page.html"), null);
  assert.equal(toSiteUrl("exa mple.com"), null);
  assert.equal(toSiteUrl(""), null);
  assert.equal(toSiteUrl("   "), null);
  assert.equal(toSiteUrl(undefined), null);
});

test("the approval list offers Always allow only where policy does, and answers by id", () => {
  const answers = [];
  const [site, close, bookmarks] = approvalList(
    [
      { id: "a1", summary: "Click on a.example", origin: "https://a.example", trustable: true },
      { id: "a2", summary: "Close a tab", origin: "https://a.example", trustable: false },
      { id: "a3", summary: "Read your bookmarks", origin: BOOKMARKS_ORIGIN },
    ],
    (id, decision) => answers.push([id, decision]),
  );
  const buttons = (card) => card.kids[2].kids;

  assert.equal(site.className, "approval");
  assert.equal(site.kids[0].allText, "Click on a.example");
  assert.equal(site.kids[1].allText, "https://a.example");
  assert.deepEqual(buttons(site).map((b) => b.allText), [en.approval.allowOnce, en.approval.alwaysAllow, en.approval.deny]);
  assert.equal(buttons(site)[1].attrs.title, withOrigin(en.approval.alwaysAllowTitle, "https://a.example"));
  for (const b of buttons(site)) b.listeners.click();

  assert.deepEqual(buttons(close).map((b) => b.allText), [en.approval.allowOnce, en.approval.deny]);
  buttons(close)[1].listeners.click();

  assert.equal(bookmarks.kids[1].allText, en.approval.bookmarksOrigin);
  assert.equal(buttons(bookmarks).length, 2);
  buttons(bookmarks)[0].listeners.click();

  assert.deepEqual(answers, [
    ["a1", "once"],
    ["a1", "always"],
    ["a1", "deny"],
    ["a2", "deny"],
    ["a3", "once"],
  ]);
});

test("the approval window shows what waits, redraws only on a change, and answers", async () => {
  const page = { approvals: new FakeElement("div"), title: new FakeElement("h1") };
  document.getElementById = (id) => page[id];
  let state = null;
  const sent = [];
  worker = async (message) => {
    sent.push(message);
    return message.type === "get_state" ? state : { ok: true };
  };
  const timers = [];
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = (fn, ms) => timers.push({ fn, ms });
  try {
    await import("./ui/approval.js");
  } finally {
    globalThis.setInterval = realSetInterval;
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const tick = async () => {
    timers[0].fn();
    await settle();
  };
  assert.deepEqual(timers.map((x) => x.ms), [1000]); // asks again every second

  // The worker is not answering (the page is in English, as the tests above left it).
  await settle();
  assert.equal(page.approvals.allText, en.common.workerDown);

  // Nothing waiting, in French.
  state = { language: "fr", approvals: [] };
  await tick();
  assert.equal(page.title.allText, fr.approval.title);
  assert.equal(page.approvals.allText, fr.approval.nothingWaiting);

  // The same state is not drawn again.
  const drawn = page.approvals.kids[0];
  await tick();
  assert.equal(page.approvals.kids[0], drawn);

  // A request: drawn, and answered.
  state = { language: "fr", approvals: [{ id: "a1", summary: "Click", origin: "https://a.example", trustable: false }] };
  await tick();
  const card = page.approvals.kids[0];
  assert.equal(card.className, "approval");
  sent.length = 0;
  state = { language: "fr", approvals: [] };
  card.kids[2].kids[0].listeners.click();
  await settle();
  assert.deepEqual(sent, [{ type: "answer", id: "a1", decision: "once" }, { type: "get_state" }]);
  assert.equal(page.approvals.allText, fr.approval.nothingWaiting);

  // A state with no list is the worker down too; the next good one is drawn again.
  state = { language: "fr" };
  await tick();
  assert.equal(page.approvals.allText, fr.common.workerDown);
  state = { language: "fr", approvals: [] };
  await tick();
  assert.equal(page.approvals.allText, fr.approval.nothingWaiting);
});

test("a sign-in that did not pair is said in words", async () => {
  const { signInErrorText } = await import("./ui/shared.js");
  await useLanguage("en");
  assert.equal(signInErrorText(null, "https://s"), en.common.workerDown);
  assert.equal(signInErrorText({ error: "invalid_name" }), en.pair.nameInvalid);
  assert.equal(signInErrorText({ error: "cancelled" }), en.signin.cancelled);
  assert.equal(signInErrorText({ error: "sign_in_failed" }), en.signin.failed);
  assert.equal(signInErrorText({ error: "no_sign_in" }), en.signin.noSignIn);
  assert.equal(signInErrorText({ error: "unreachable", server: "https://a" }, "https://b"), en.pair.failed.replace("{{server}}", "https://a"));
  assert.equal(signInErrorText({ error: "unreachable" }, "https://b"), en.pair.failed.replace("{{server}}", "https://b"));
  for (const reason of ["name_taken", "reserved", "too_many"]) assert.equal(signInErrorText({ error: reason }), en.pair.refused[reason]);
  assert.equal(signInErrorText({ error: "busy" }), en.pair.refused.other);
});

test("a name taken asks to use that agent when it may, and says why when it may not", async () => {
  const { reconnectPrompt } = await import("./ui/shared.js");
  await useLanguage("en");
  const used = [];
  const agent = { name: "research", label: "Research" };
  const ask = reconnectPrompt({ agent, reconnect: true }, { onUse: () => used.push("use"), onOther: () => used.push("other") });
  assert.ok(ask.allText.includes(en.signin.reconnect.ask.replace("{{label}}", "Research").replace("{{name}}", "research")));
  assert.ok(ask.allText.includes(en.signin.reconnect.keeps));
  const [use, other] = ask.kids[2].kids;
  assert.equal(use.allText, en.signin.reconnect.use.replace("{{label}}", "Research"));
  assert.equal(other.allText, en.signin.reconnect.other);
  assert.equal(use.disabled, undefined);
  use.listeners.click();
  other.listeners.click();
  assert.deepEqual(used, ["use", "other"]);
  // Under way: both wait.
  const busy = reconnectPrompt({ agent: { name: "research", label: "" }, reconnect: true }, { onUse() {}, onOther() {}, busy: true });
  assert.equal(busy.kids[2].kids[0].allText, en.signin.reconnect.using);
  assert.equal(busy.kids[2].kids[0].disabled, true);
  assert.ok(busy.allText.includes("“research”"), "an agent with no label goes by its name");
  // Another browser holds it: said plainly, and continuing unpairs that browser.
  const replace = reconnectPrompt({ agent, reconnect: false, replace: true }, { onUse: () => used.push("replace"), onOther() {} });
  assert.equal(replace.className, "notice warn stack");
  assert.ok(replace.allText.includes(en.signin.reconnect.replaceAsk.replace("{{label}}", "Research").replace("{{name}}", "research")));
  const unpairIt = replace.kids[2].kids[0];
  assert.equal(unpairIt.allText, en.signin.reconnect.replaceUse.replace("{{label}}", "Research"));
  assert.equal(unpairIt.className, "btn danger solid");
  unpairIt.listeners.click();
  assert.deepEqual(used, ["use", "other", "replace"]);
  // Another kind of agent: said, nothing offered.
  const no = reconnectPrompt({ agent, reconnect: false }, { onUse() {}, onOther() {} });
  assert.equal(no.tag, "p");
  assert.equal(no.allText, en.signin.reconnect.inUse.replace("{{label}}", "Research"));
});

test("the welcome page asks to sign up or sign in first, pairs, and says what comes next", async () => {
  const page = { welcome: new FakeElement("main") };
  document.getElementById = (id) => page[id];
  const listeners = {};
  document.addEventListener = (type, fn) => {
    listeners[type] = fn;
  };
  await useLanguage("en");
  let state = null;
  const sent = [];
  let signInAnswer = async () => ({ ok: true });
  worker = async (message) => {
    sent.push(message);
    if (message.type === "sign_in" || message.type === "reconnect_agent") return signInAnswer(message);
    return message.type === "get_state" ? state : { ok: true };
  };
  let opened = [];
  let openPanel = async (options) => {
    opened.push(options);
  };
  chrome.tabs = { getCurrent: async () => ({ id: 7, windowId: 3 }) };
  chrome.sidePanel = { open: (options) => openPanel(options) };
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  const { APPS, DOCS, FEATURES, SETUP, STEPS, USE_CASES, mcpUrl, render, vscodeInstallUrl } = await import("./ui/welcome.js");
  const { SERVER } = await import("./server.js");
  await settle();

  /** Every element below `node` (itself included) that matches `pick`. */
  const find = (node, pick, out = []) => {
    if (node instanceof FakeElement) {
      if (pick(node)) out.push(node);
      for (const kid of node.kids) find(kid, pick, out);
    }
    return out;
  };
  const byText = (text) => find(page.welcome, (n) => n.tag === "button" && n.allText === text)[0];
  const links = () => find(page.welcome, (n) => n.tag === "a");
  const input = () => find(page.welcome, (n) => n.tag === "input")[0];
  const text = () => page.welcome.allText;

  // The worker is not answering: the build's server, and sign up first.
  assert.equal(document.title, en.welcome.pageTitle);
  assert.ok(!text().includes("welcome.") && !text().includes("signin."), "no message is shown as its key");
  assert.ok(text().includes(en.welcome.getStarted));
  assert.ok(byText(en.welcome.signUp) && byText(en.signin.signIn));
  assert.equal(input().attrs.id, "agent-name");
  for (const key of FEATURES) assert.ok(text().includes(en.welcome.features[key].title), key);
  for (const key of STEPS) assert.ok(text().includes(en.welcome.steps[key].title), key);
  for (const { key } of DOCS) assert.ok(text().includes(en.welcome.docs[key].title), key);
  assert.ok(text().includes(en.welcome.server.replace("{{server}}", SERVER)));
  assert.deepEqual(
    links().map((a) => a.attrs.href),
    [DOCS[1].url, ...DOCS.map((d) => d.url)],
    "how to connect an AI app, then the docs",
  );
  for (const a of links()) assert.ok(a.attrs.target === "_blank" && a.attrs.rel === "noopener");
  for (const { url } of DOCS) assert.match(url, /^https:\/\/www\.wysebee\.com\//);

  // Not paired, in French: the name offered is the worker's.
  state = { language: "fr", theme: "dark", server: "https://wysebee.example.com", defaultName: "Chrome on macOS", link: { phase: "unpaired" } };
  await render();
  assert.equal(document.documentElement.dataset.theme, "dark");
  assert.equal(document.title, fr.welcome.pageTitle);
  assert.equal(input().value, "Chrome on macOS");
  assert.ok(text().includes(fr.welcome.server.replace("{{server}}", "https://wysebee.example.com")));

  // No name: said, and nothing sent.
  input().listeners.input({ target: { value: "  " } });
  sent.length = 0;
  byText(fr.welcome.signUp).listeners.click();
  await settle();
  assert.deepEqual(sent, []);
  assert.ok(text().includes(fr.pair.nameInvalid));
  input().listeners.input({ target: { value: "x".repeat(61) } });
  byText(fr.welcome.signUp).listeners.click();
  await settle();
  assert.deepEqual(sent, []);

  // Sign up: waiting while the window is open (coming back into view draws nothing), then paired.
  input().listeners.input({ target: { value: " Research " } });
  let finish;
  signInAnswer = () => new Promise((resolve) => (finish = resolve));
  byText(fr.welcome.signUp).listeners.click();
  await settle();
  assert.deepEqual(sent[0], { type: "sign_in", intent: "sign_up", name: "Research" });
  assert.ok(byText(fr.signin.waiting).disabled);
  assert.ok(text().includes(fr.signin.windowHint));
  sent.length = 0;
  document.visibilityState = "visible";
  listeners.visibilitychange();
  await settle();
  assert.deepEqual(sent, [], "not drawn again while signing in");
  state = { ...state, link: { phase: "paired", agent: { name: "research", label: "Research" } }, account: { email: "ana@example.test", name: "" } };
  finish({ ok: true });
  await settle();
  await settle();
  assert.ok(text().includes(fr.welcome.paired.replace("{{label}}", "Research")));
  assert.ok(text().includes(fr.signin.signedInAs.replace("{{account}}", "ana@example.test")));
  assert.equal(input(), undefined);

  // Paired: the rest of the setup, a step at a time, in place of "How it works".
  assert.ok(!text().includes(fr.welcome.steps.title));
  const W = fr.welcome.setup;
  const current = () => find(page.welcome, (n) => n.attrs["aria-current"] === "step")[0].allText;
  const stepOf = (key) => W.stepOf.replace("{{n}}", String(SETUP.indexOf(key) + 1)).replace("{{total}}", "4").replace("{{title}}", W.steps[key]);
  const linkTo = (label) => links().find((a) => a.allText === label);
  assert.equal(current(), `2${W.steps.connect}`);
  assert.ok(text().includes(stepOf("connect")));
  assert.ok(text().includes(`✓${W.steps.signIn}`));
  // Connect: VS Code + GitHub Copilot first, added in one click to this cloud's MCP server.
  const mcp = "https://wysebee.example.com/assistant/mcp";
  assert.equal(mcpUrl("https://wysebee.example.com/"), mcp);
  assert.ok(text().includes(mcp));
  const added = linkTo(W.apps.vscode.add).attrs.href;
  assert.equal(added, vscodeInstallUrl("https://wysebee.example.com"));
  assert.ok(added.startsWith("https://insiders.vscode.dev/redirect/mcp/install?name=wysebee&config="));
  assert.deepEqual(JSON.parse(decodeURIComponent(added.split("config=")[1])), { type: "http", url: mcp });
  // Each app is a tab: its own steps and its section of the guide on wysebee.com.
  const tab = (key) => find(page.welcome, (n) => n.attrs.role === "tab" && n.allText === W.apps[key].name)[0];
  assert.deepEqual(APPS.map((a) => a.key), ["vscode", "claude", "chatgpt"]);
  for (const { key, steps, docs } of [...APPS].reverse()) {
    tab(key).listeners.click();
    assert.equal(tab(key).attrs["aria-selected"], "true", key);
    assert.equal(tab(key).className, "tab selected");
    for (let i = 1; i <= steps; i++) assert.ok(text().includes(W.apps[key][`step${i}`]), `${key} ${i}`);
    assert.equal(linkTo(W.connect.docs).attrs.href, docs);
    assert.ok(docs.startsWith("https://www.wysebee.com/docs/mcp#"));
    assert.equal(!!linkTo(W.apps.vscode.add), key === "vscode", key);
    assert.ok(text().includes(mcp), key);
  }
  // The URL is copied as shown.
  const copied = [];
  Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (s) => void copied.push(s) } }, configurable: true });
  const copyButtons = () => find(page.welcome, (n) => n.tag === "button" && n.attrs["aria-label"] === W.copy);
  copyButtons()[0].listeners.click();
  await settle();
  assert.deepEqual(copied, [mcp]);
  // Skipped (connected before): try it, with this agent's name in the prompts.
  assert.equal(byText(W.connect.next) !== undefined, true);
  byText(W.connect.skip).listeners.click();
  assert.equal(current(), `3${W.steps.try}`);
  assert.ok(text().includes(stepOf("try")));
  assert.ok(text().includes(W.try.list));
  assert.ok(text().includes(W.try.listThen.replace("{{label}}", "Research").replace("{{name}}", "research")));
  const act = W.try.act.replace("{{name}}", "research");
  assert.ok(text().includes(act));
  assert.ok(text().includes(W.try.actThen));
  copyButtons()[1].listeners.click();
  await settle();
  assert.deepEqual(copied, [mcp, act]);
  // Back, and on with Next: the same step.
  byText(W.back).listeners.click();
  assert.equal(current(), `2${W.steps.connect}`);
  assert.equal(byText(W.back), undefined, "nothing before the first step");
  byText(W.connect.next).listeners.click();
  assert.equal(current(), `3${W.steps.try}`);
  // It worked: all set, with Wysebee Cloud, ideas and the guide, and the side panel.
  byText(W.try.worked).listeners.click();
  assert.equal(current(), `4${W.steps.done}`);
  assert.ok(text().includes(W.done.text));
  assert.equal(linkTo(fr.welcome.openCloud).attrs.href, "https://wysebee.example.com");
  assert.equal(linkTo(W.done.ideas).attrs.href, USE_CASES);
  assert.equal(USE_CASES, "https://www.wysebee.com/use-cases");
  assert.equal(linkTo(W.done.guide).attrs.href, DOCS[0].url);
  byText(fr.welcome.openPanel).listeners.click();
  await settle();
  assert.deepEqual(opened, [{ windowId: 3 }]);
  opened.length = 0;
  assert.equal(byText(W.try.worked), undefined);
  // Back to try, and skipped this time: all set all the same.
  byText(W.back).listeners.click();
  byText(W.try.skip).listeners.click();
  assert.equal(current(), `4${W.steps.done}`);

  // Paired with a code (nobody signed in here), an agent with no label, and the build's server.
  state = { language: "fr", link: { phase: "paired", agent: { name: "research" } } };
  await render();
  assert.ok(text().includes(fr.welcome.paired.replace("{{label}}", "research")));
  assert.ok(!text().includes(fr.signin.signedInAs.split("{{")[0]));
  assert.equal(links().find((a) => a.allText === fr.welcome.openCloud).attrs.href, SERVER);
  // Its prompts go by its name, as it has no label.
  byText(fr.welcome.setup.back).listeners.click();
  assert.ok(text().includes(fr.welcome.setup.try.listThen.replace("{{label}}", "research").replace("{{name}}", "research")));
  // An account with no email goes by its name.
  state = { ...state, account: { email: "", name: "Ana" } };
  await render();
  assert.ok(text().includes(fr.signin.signedInAs.replace("{{account}}", "Ana")));

  // Hidden, nothing; back into view, drawn again (unpaired in the side panel meanwhile).
  state = { language: "fr", link: { phase: "unpaired" } };
  document.visibilityState = "hidden";
  listeners.visibilitychange();
  await settle();
  assert.ok(text().includes(fr.welcome.paired.replace("{{label}}", "research")));
  document.visibilityState = "visible";
  listeners.visibilitychange();
  await settle();
  assert.ok(text().includes(fr.welcome.getStarted));
  assert.equal(input().value, " Research ", "what was typed is kept");

  // Sign in that fails: said. Cancelled, the worker down, then "already" (says nothing).
  signInAnswer = async () => ({ ok: false, error: "cancelled" });
  byText(fr.signin.signIn).listeners.click();
  await settle();
  await settle();
  assert.equal(sent.at(-2).intent, "sign_in");
  assert.ok(text().includes(fr.signin.cancelled));
  signInAnswer = async () => null;
  byText(fr.signin.signIn).listeners.click();
  await settle();
  await settle();
  assert.ok(text().includes(fr.common.workerDown));
  signInAnswer = async () => ({ ok: false, error: "already" });
  byText(fr.signin.signIn).listeners.click();
  await settle();
  await settle();
  assert.ok(!text().includes(fr.common.workerDown));

  // The name is an agent's already, which this browser may be given: asked, and used.
  signInAnswer = async () => ({ ok: false, error: "name_taken", agent: { name: "research", label: "Research" }, reconnect: true });
  byText(fr.signin.signIn).listeners.click();
  await settle();
  await settle();
  const useIt = () => byText(fr.signin.reconnect.use.replace("{{label}}", "Research"));
  assert.ok(useIt(), "asked whether to use it");
  // Another name instead: the question goes.
  byText(fr.signin.reconnect.other).listeners.click();
  assert.equal(useIt(), undefined);
  byText(fr.signin.signIn).listeners.click();
  await settle();
  await settle();
  sent.length = 0;
  let reconnected;
  signInAnswer = () => new Promise((resolve) => (reconnected = resolve));
  useIt().listeners.click();
  await settle();
  assert.deepEqual(sent[0], { type: "reconnect_agent", name: "Research", replace: false });
  assert.ok(byText(fr.signin.reconnect.using).disabled);
  // Meanwhile another browser took it: the page says so, and continuing unpairs that browser.
  reconnected({ ok: false, error: "name_taken", agent: { name: "research", label: "Research" }, reconnect: false, replace: true });
  await settle();
  await settle();
  assert.ok(text().includes(fr.signin.reconnect.replaceAsk.replace("{{label}}", "Research").replace("{{name}}", "research")));
  sent.length = 0;
  signInAnswer = async () => ({ ok: false, error: "name_taken", agent: { name: "research", label: "Research" }, reconnect: false });
  byText(fr.signin.reconnect.replaceUse.replace("{{label}}", "Research")).listeners.click();
  await settle();
  await settle();
  assert.deepEqual(sent[0], { type: "reconnect_agent", name: "Research", replace: true });
  // An agent of another kind: said, nothing offered.
  assert.ok(text().includes(fr.signin.reconnect.inUse.replace("{{label}}", "Research")));
  assert.equal(useIt(), undefined);

  // A cloud with no sign-in from the extension: said, with a way to the side panel.
  signInAnswer = async () => ({ ok: false, error: "no_sign_in", server: "https://wysebee.example.com" });
  byText(fr.signin.signIn).listeners.click();
  await settle();
  await settle();
  assert.ok(text().includes(fr.signin.noSignIn));
  const panelButtons = () => find(page.welcome, (n) => n.tag === "button" && n.allText === fr.welcome.openPanel);
  assert.equal(panelButtons().length, 2, "in the sign-in card, and in the last step");
  panelButtons()[0].listeners.click();
  await settle();
  assert.deepEqual(opened, [{ windowId: 3 }]);
  // A worker that stopped answering mid-way: the build's server is named.
  state = null;
  signInAnswer = async () => ({ ok: false, error: "unreachable" });
  byText(fr.signin.signIn).listeners.click();
  await settle();
  await settle();
  assert.ok(text().includes(fr.pair.failed.replace("{{server}}", SERVER)));

  // "Open the side panel" opens it beside this tab; when the browser will not, the hint shows.
  const hint = () => find(page.welcome, (n) => n.allText === fr.welcome.panelFallback)[0];
  assert.equal(hint().attrs.hidden, "");
  panelButtons()[0].listeners.click();
  await settle();
  assert.deepEqual(opened, [{ windowId: 3 }, { windowId: 3 }]);
  assert.equal(hint().hidden, undefined);
  openPanel = async () => {
    throw new Error("No user gesture");
  };
  panelButtons()[0].listeners.click();
  await settle();
  assert.equal(hint().hidden, false);
  await render();
  chrome.sidePanel.open = () => {
    throw new TypeError("No matching signature");
  };
  panelButtons()[0].listeners.click();
  assert.equal(hint().hidden, false);
});
