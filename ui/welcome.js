// The welcome page: the tab the worker opens once, when the extension is first installed.
// First it asks the person to sign up or sign in to Wysebee (2026-12-09): signed in, this
// browser pairs by itself as a new agent (auth.js, background.js's signIn). Then it says what
// Wysebee Agent and Wysebee Cloud are for, what comes next, and where the documentation is.
// Once paired (2026-12-09), the card at the top walks the rest of the setup, a step at a time:
// connect an AI app (VS Code + GitHub Copilot, Claude or ChatGPT), try it there, all set.
// Either of the first two may be skipped, for someone who has done it before.
//
// The Wysebee Cloud it names is the worker's (the Server tab's, else the build's), so a
// self-hosted or local build sends people to their own server. Drawn again whenever the page
// comes back into view, so it says "paired" once the person has paired in the side panel.

import { SERVER } from "../server.js";
import { copyButton, el, fill, reconnectPrompt, send, signInErrorText, t, useBrowserLanguage, useLanguage, useTheme } from "./shared.js";

/** Wysebee's documentation, on its website (www.wysebee.com, never the cloud's server). */
export const DOCS = [
  { key: "extension", url: "https://www.wysebee.com/browser-extension" },
  { key: "mcp", url: "https://www.wysebee.com/docs/mcp" },
  { key: "cloud", url: "https://www.wysebee.com/cloud" },
  { key: "all", url: "https://www.wysebee.com/docs" },
];

/** What the extension and Wysebee Cloud let a person do, each a title and a line. */
export const FEATURES = ["test", "chores", "debug", "anywhere", "control"];

/** What happens after signing in, in order. */
export const STEPS = ["signIn", "paired", "connect", "control"];

/** The setup, once paired: signing in is done; then these, one at a time. */
export const SETUP = ["signIn", "connect", "try", "done"];

/**
 * The AI apps the connect step shows, each a tab: how many numbered steps its words have
 * (`welcome.setup.apps.<key>.step1`…), and its section of the MCP guide on wysebee.com.
 */
export const APPS = [
  { key: "vscode", steps: 3, docs: "https://www.wysebee.com/docs/mcp#vscode" },
  { key: "claude", steps: 4, docs: "https://www.wysebee.com/docs/mcp#claude" },
  { key: "chatgpt", steps: 4, docs: "https://www.wysebee.com/docs/mcp#chatgpt" },
];

/** What people do with Wysebee, on its website: the last step's "ideas" link. */
export const USE_CASES = "https://www.wysebee.com/use-cases";

/** Wysebee's MCP server on `server` (wysebee-cloud apps/cloud/agent_mcp.py): what AI apps add. */
export function mcpUrl(server) {
  return `${String(server).replace(/\/+$/, "")}/assistant/mcp`;
}

/**
 * One click adds the MCP server to VS Code (GitHub Copilot Chat): vscode.dev hands its name
 * and config to the installed VS Code, which asks before adding it — as wysebee.com/docs/mcp.
 */
export function vscodeInstallUrl(server) {
  const config = JSON.stringify({ type: "http", url: mcpUrl(server) });
  return `https://insiders.vscode.dev/redirect/mcp/install?name=wysebee&config=${encodeURIComponent(config)}`;
}

const page = () => document.getElementById("welcome");

/** This tab's window, for opening the side panel beside it: found once, before any click. */
let windowId;

/**
 * What only this page knows: the name typed, a sign-in under way ("reconnect": giving this
 * browser to an agent of that name), why one failed, and a name taken (`{agent, reconnect}`).
 */
const ui = { name: "", signingIn: "", error: "", useCode: false, taken: null, setup: "connect", app: "vscode" };

/** The last state drawn, for drawing again after a sign-in without asking twice. */
let last = null;

/**
 * Open the side panel in this window. It must be called straight from the click (the
 * browser opens it only in answer to a gesture); when it cannot, the hint says where the bee is.
 */
function openPanel(hint) {
  const showHint = () => {
    hint.hidden = false;
  };
  try {
    chrome.sidePanel.open({ windowId }).catch(showHint);
  } catch {
    showHint();
  }
}

function link(url, props, ...children) {
  return el("a", { href: url, target: "_blank", rel: "noopener", ...props }, ...children);
}

/**
 * Sign in or sign up in the window the worker opens; paired, the page says so. "reconnect":
 * the person chose to give this browser to their agent of that name. Paired, the setup starts
 * at connecting an AI app.
 */
async function signIn(intent) {
  const name = ui.name.trim();
  if (!name || [...name].length > 60) {
    ui.error = t("pair.nameInvalid");
    draw(last);
    return;
  }
  ui.signingIn = intent;
  ui.error = "";
  // A reconnect keeps its question showing, as "Connecting…", until it is answered.
  if (intent !== "reconnect") ui.taken = null;
  draw(last);
  const res = await send(intent === "reconnect" ? { type: "reconnect_agent", name, replace: !!ui.taken?.replace } : { type: "sign_in", intent, name });
  ui.signingIn = "";
  ui.taken = null;
  if (res?.error === "name_taken" && res.agent) {
    ui.taken = { agent: res.agent, reconnect: !!res.reconnect, replace: !!res.replace };
  } else if (!res?.ok && res?.error !== "already") {
    ui.error = signInErrorText(res, last?.server || SERVER);
    ui.useCode = res?.error === "no_sign_in";
  }
  await render();
}

/** Go to step `key` of the setup. */
function goTo(key) {
  ui.setup = key;
  draw(last);
}

/** A line to copy — the MCP server's address, a prompt — with its copy button. */
function copyLine(text) {
  return el(
    "div",
    { class: "welcome-copy" },
    el("code", { text }),
    copyButton(text, t("welcome.setup.copy"), t("welcome.setup.copied")),
  );
}

/** The step's buttons: back (but on the first), and forward — `next`, then perhaps a skip. */
function stepButtons(back, next, skip) {
  return el(
    "div",
    { class: "row welcome-actions" },
    back ? el("button", { type: "button", class: "btn", text: t("welcome.setup.back"), onclick: () => goTo(back) }) : null,
    el("span", { class: "grow" }),
    skip ? el("button", { type: "button", class: "btn link", text: t(skip.label), onclick: () => goTo(skip.to) }) : null,
    next ? el("button", { type: "button", class: "btn primary", text: t(next.label), onclick: () => goTo(next.to) }) : null,
  );
}

/** Step 2: add Wysebee to an AI app, one tab each, with the guide on wysebee.com. */
function connectStep(server) {
  const app = APPS.find((a) => a.key === ui.app);
  const words = (key) => t(`welcome.setup.apps.${app.key}.${key}`);
  return [
    el("p", { class: "muted", text: t("welcome.setup.connect.intro") }),
    el(
      "div",
      { class: "tabs", role: "tablist" },
      APPS.map(({ key }) =>
        el("button", {
          type: "button",
          role: "tab",
          class: key === app.key ? "tab selected" : "tab",
          "aria-selected": String(key === app.key),
          text: t(`welcome.setup.apps.${key}.name`),
          onclick: () => {
            ui.app = key;
            draw(last);
          },
        }),
      ),
    ),
    el(
      "div",
      { class: "stack", role: "tabpanel" },
      app.key === "vscode"
        ? el("div", { class: "row" }, link(vscodeInstallUrl(server), { class: "btn primary", text: t("welcome.setup.apps.vscode.add") }))
        : null,
      el(
        "ol",
        { class: "welcome-howto" },
        Array.from({ length: app.steps }, (_, i) => el("li", { text: words(`step${i + 1}`) })),
      ),
      el("p", { class: "label", text: t("welcome.setup.connect.url") }),
      copyLine(mcpUrl(server)),
      el("p", { class: "small" }, link(app.docs, { text: t("welcome.setup.connect.docs") })),
    ),
    stepButtons(null, { label: "welcome.setup.connect.next", to: "try" }, { label: "welcome.setup.connect.skip", to: "try" }),
  ];
}

/** Step 3: ask the AI app for the agents, then for something small in this browser. */
function tryStep(agent) {
  const prompt = (key) =>
    el(
      "li",
      { class: "stack" },
      copyLine(t(`welcome.setup.try.${key}`, { name: agent.name })),
      el("p", { class: "muted small", text: t(`welcome.setup.try.${key}Then`, { label: agent.label || agent.name, name: agent.name }) }),
    );
  return [
    el("p", { class: "muted", text: t("welcome.setup.try.intro") }),
    el("ol", { class: "welcome-howto" }, prompt("list"), prompt("act")),
    stepButtons("connect", { label: "welcome.setup.try.worked", to: "done" }, { label: "welcome.setup.try.skip", to: "done" }),
  ];
}

/** The last step: all set, and where to go from here. */
function doneStep(server, hint) {
  return [
    el("p", { class: "muted", text: t("welcome.setup.done.text") }),
    el(
      "div",
      { class: "row" },
      link(server, { class: "btn primary", text: t("welcome.openCloud") }),
      link(USE_CASES, { class: "btn", text: t("welcome.setup.done.ideas") }),
      link(DOCS[0].url, { class: "btn", text: t("welcome.setup.done.guide") }),
      el("button", { type: "button", class: "btn", text: t("welcome.openPanel"), onclick: () => openPanel(hint) }),
    ),
    stepButtons("try", null, null),
  ];
}

/** Paired: who and as what, then the setup, one step at a time. */
function setupCard(state, agent, server, hint) {
  const who = state.account?.email || state.account?.name;
  const at = SETUP.indexOf(ui.setup);
  return el(
    "section",
    { class: "card welcome-setup" },
    el("p", { class: "notice", role: "status", text: t("welcome.paired", { label: agent.label || agent.name }) }),
    who ? el("p", { class: "muted small", text: t("signin.signedInAs", { account: who }) }) : null,
    el(
      "ol",
      { class: "welcome-progress" },
      SETUP.map((key, i) =>
        el(
          "li",
          { class: i < at ? "done" : i === at ? "current" : "", "aria-current": i === at ? "step" : null },
          el("span", { class: "step-number", text: i < at ? "✓" : String(i + 1) }),
          el("span", { text: t(`welcome.setup.steps.${key}`) }),
        ),
      ),
    ),
    el("h2", { class: "welcome-step-title", text: t("welcome.setup.stepOf", { n: at + 1, total: SETUP.length, title: t(`welcome.setup.steps.${ui.setup}`) }) }),
    ui.setup === "connect" ? connectStep(server) : ui.setup === "try" ? tryStep(agent) : doneStep(server, hint),
  );
}

/** The card at the top: sign up or sign in; once paired, the rest of the setup. */
function signInCard(state, server, hint) {
  const agent = state?.link?.phase === "paired" ? state.link.agent : null;
  if (agent) return setupCard(state, agent, server, hint);
  // Not paired (or unpaired since): a new pairing starts the setup again.
  ui.setup = "connect";
  const busy = !!ui.signingIn;
  const button = (intent, primary) =>
    el("button", {
      type: "button",
      class: primary ? "btn primary big" : "btn big",
      disabled: busy,
      text: t(ui.signingIn === intent ? "signin.waiting" : intent === "sign_up" ? "welcome.signUp" : "signin.signIn"),
      onclick: () => void signIn(intent),
    });
  return el(
    "section",
    { class: "card welcome-signin" },
    el("p", { class: "strong", text: t("welcome.getStarted") }),
    el("label", { for: "agent-name", class: "label", text: t("signin.nameLabel") }),
    el("input", {
      id: "agent-name",
      type: "text",
      maxlength: "60",
      autocomplete: "off",
      value: ui.name,
      disabled: busy,
      oninput: (e) => {
        ui.name = e.target.value;
      },
    }),
    ui.error ? el("p", { class: "error small", role: "alert", text: ui.error }) : null,
    ui.taken
      ? reconnectPrompt(ui.taken, {
          busy: ui.signingIn === "reconnect",
          onUse: () => void signIn("reconnect"),
          onOther: () => {
            ui.taken = null;
            draw(last);
          },
        })
      : null,
    el("div", { class: "row center" }, button("sign_up", true), button("sign_in", false)),
    el("p", { class: "muted small", text: t(busy ? "signin.windowHint" : "signin.hint") }),
    ui.useCode
      ? el(
          "div",
          { class: "row center" },
          el("button", { type: "button", class: "btn", text: t("welcome.openPanel"), onclick: () => openPanel(hint) }),
        )
      : null,
  );
}

/** Draw the page from the worker's state (null when it does not answer). */
function draw(state) {
  const server = state?.server || SERVER;
  const paired = state?.link?.phase === "paired" && !!state.link.agent;
  ui.name = ui.name || state?.defaultName || "";
  document.title = t("welcome.pageTitle");
  const hint = el("p", { class: "muted small", hidden: true, text: t("welcome.panelFallback") });
  fill(
    page(),
    el(
      "header",
      { class: "welcome-hero" },
      el("img", { src: "../icon.png", alt: "", width: 64, height: 64 }),
      el("h1", { text: t("welcome.title") }),
      el("p", { class: "lead", text: t("welcome.lead") }),
    ),
    signInCard(state, server, hint),
    hint,
    // Paired, the setup above says what comes next.
    !paired &&
    el(
      "section",
      { class: "stack" },
      el("h2", { text: t("welcome.steps.title") }),
      el(
        "ol",
        { class: "welcome-steps" },
        STEPS.map((key, i) =>
          el(
            "li",
            { class: "card" },
            el("span", { class: "step-number", text: String(i + 1) }),
            el(
              "div",
              { class: "stack grow" },
              el("p", { class: "strong", text: t(`welcome.steps.${key}.title`) }),
              el("p", { class: "muted", text: t(`welcome.steps.${key}.text`) }),
              key === "connect" && el("div", { class: "row" }, link(DOCS[1].url, { class: "btn", text: t("welcome.steps.connect.link") })),
              key === "control" &&
                el("div", { class: "row" }, el("button", { type: "button", class: "btn", text: t("welcome.openPanel"), onclick: () => openPanel(hint) })),
            ),
          ),
        ),
      ),
    ),
    el(
      "section",
      { class: "stack" },
      el("h2", { text: t("welcome.features.title") }),
      el(
        "div",
        { class: "welcome-grid" },
        FEATURES.map((key) =>
          el(
            "div",
            { class: "card" },
            el("p", { class: "strong", text: t(`welcome.features.${key}.title`) }),
            el("p", { class: "muted", text: t(`welcome.features.${key}.text`) }),
          ),
        ),
      ),
    ),
    el(
      "section",
      { class: "stack" },
      el("h2", { text: t("welcome.docs.title") }),
      el(
        "ul",
        { class: "card list" },
        DOCS.map(({ key, url }) =>
          el(
            "li",
            {},
            link(url, { class: "strong", text: t(`welcome.docs.${key}.title`) }),
            el("p", { class: "muted small", text: t(`welcome.docs.${key}.text`) }),
          ),
        ),
      ),
    ),
    el("p", { class: "muted small center", text: t("welcome.server", { server }) }),
  );
}

/** Ask the worker, then draw. */
export async function render() {
  const state = await send({ type: "get_state" });
  if (state) {
    useTheme(state.theme);
    await useLanguage(state.language);
  } else {
    await useBrowserLanguage();
  }
  last = state;
  draw(state);
}

chrome.tabs.getCurrent().then((tab) => {
  windowId = tab?.windowId;
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !ui.signingIn) void render();
});
void render();
