// The welcome page: the tab the worker opens once, when the extension is first installed.
// First it asks the person to sign up or sign in to Wysebee (2026-12-09): signed in, this
// browser pairs by itself as a new agent (auth.js, background.js's signIn). Then it says what
// Wysebee Agent and Wysebee Cloud are for, what comes next, and where the documentation is.
//
// The Wysebee Cloud it names is the worker's (the Server tab's, else the build's), so a
// self-hosted or local build sends people to their own server. Drawn again whenever the page
// comes back into view, so it says "paired" once the person has paired in the side panel.

import { SERVER } from "../server.js";
import { el, fill, reconnectPrompt, send, signInErrorText, t, useBrowserLanguage, useLanguage, useTheme } from "./shared.js";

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

const page = () => document.getElementById("welcome");

/** This tab's window, for opening the side panel beside it: found once, before any click. */
let windowId;

/**
 * What only this page knows: the name typed, a sign-in under way ("reconnect": giving this
 * browser to an agent of that name), why one failed, and a name taken (`{agent, reconnect}`).
 */
const ui = { name: "", signingIn: "", error: "", useCode: false, taken: null };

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
 * the person chose to give this browser to their agent of that name.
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

/** The card at the top: sign up or sign in; once paired, who and as what. */
function signInCard(state, server, hint) {
  const agent = state?.link?.phase === "paired" ? state.link.agent : null;
  if (agent) {
    const who = state.account?.email || state.account?.name;
    return el(
      "section",
      { class: "card welcome-signin" },
      el("p", { class: "notice", role: "status", text: t("welcome.paired", { label: agent.label || agent.name }) }),
      who ? el("p", { class: "muted small", text: t("signin.signedInAs", { account: who }) }) : null,
      el("div", { class: "row center" }, link(server, { class: "btn primary big", text: t("welcome.openCloud") })),
    );
  }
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
