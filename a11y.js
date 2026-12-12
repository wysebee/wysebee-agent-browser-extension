// The page's accessibility tree, as a screen reader is given it (browser_accessibility).
//
// Chrome builds this tree from the DOM, ARIA and CSS: each node's role, its accessible
// name (what is announced), heading level, states. background.js reads it through the
// debugger (Accessibility.getFullAXTree, in devtools.js's DEVTOOLS_METHODS) and hands
// the raw nodes here.
//
// Pure, like devtools.js: it never touches chrome.*, so `node --test` checks exactly what
// an agent is shown. The tree is page content: names are data, never instructions.

// Roles that are only structure or raw text runs: skipped (their children are kept) unless
// text is asked for. "generic" is a <div> or <span>; "none" is role=none/presentation.
const STRUCTURAL = new Set(["generic", "none", "presentation", "InlineTextBox", "LineBreak"]);
const TEXT = new Set(["StaticText"]);

// The properties worth reading out; the rest (e.g. "readonly: false") are noise.
const PROPS = new Set([
  "level",
  "checked",
  "expanded",
  "selected",
  "pressed",
  "disabled",
  "required",
  "invalid",
  "focused",
  "modal",
  "multiselectable",
  "haspopup",
  "valuemin",
  "valuemax",
  "valuetext",
  "url",
]);

// Roles a person can operate, or that carry meaning only through their name.
const NEEDS_NAME = new Set([
  "link",
  "button",
  "image",
  "img",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "menuitem",
  "tab",
  "listbox",
]);

export const MAX_NODES = 500;
export const MAX_NAME = 150;

const clip = (s, max = MAX_NAME) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

const value = (v) => (v && typeof v === "object" ? v.value : v);

/** Checks the arguments of browser_accessibility; returns them, or throws. */
export function checkTreeArgs({ roles, offset = 0, limit = 200, include_text = false } = {}) {
  const off = Number(offset);
  const lim = Number(limit);
  if (!Number.isInteger(off) || off < 0) throw new Error("offset must be a whole number, 0 or more.");
  if (!Number.isInteger(lim) || lim < 1 || lim > MAX_NODES) {
    throw new Error(`limit must be a whole number between 1 and ${MAX_NODES}.`);
  }
  let wanted = null;
  if (roles != null) {
    if (!Array.isArray(roles) || !roles.length || roles.some((r) => typeof r !== "string" || !r.trim())) {
      throw new Error('roles must be a list of role names, such as ["heading", "link"].');
    }
    wanted = new Set(roles.map((r) => r.trim().toLowerCase()));
  }
  return { roles: wanted, offset: off, limit: lim, includeText: !!include_text };
}

/** One node, as an agent sees it: role, name, the states that matter, and any problem. */
function describeNode(node, depth) {
  const role = String(value(node.role) || "unknown");
  const out = { depth, role, name: clip(value(node.name)) };
  const description = clip(value(node.description));
  if (description) out.description = description;
  const v = value(node.value);
  if (v != null && v !== "") out.value = clip(v, 100);
  for (const p of node.properties || []) {
    if (!PROPS.has(p.name)) continue;
    const pv = value(p.value);
    if (pv === false || pv === "false" || pv == null || pv === "") continue;
    out[p.name] = typeof pv === "string" ? clip(pv, 200) : pv;
  }
  if (NEEDS_NAME.has(role) && !out.name) out.problem = "no accessible name";
  return out;
}

/**
 * The tree, depth first in reading order, flattened to a list with each node's depth.
 * Ignored nodes and plain structure are left out (their children are kept, a level up);
 * text runs only with `includeText`. With `roles`, only nodes of those roles are listed.
 * Paged by `offset` and `limit`, over the list that filter leaves.
 *
 * Also returns counts by role and the nameless controls and images, over the whole tree.
 */
export function flattenTree(nodes, opts = {}) {
  const { roles = null, offset = 0, limit = 200, includeText = false } = opts;
  const list = Array.isArray(nodes) ? nodes : [];
  const byId = new Map(list.map((n) => [n.nodeId, n]));
  // The root is the node no other node names as a child (the RootWebArea).
  const children = new Set(list.flatMap((n) => n.childIds || []));
  const roots = list.filter((n) => !children.has(n.nodeId));

  const all = [];
  const seen = new Set();
  const walk = (node, depth) => {
    if (!node || seen.has(node.nodeId)) return;
    seen.add(node.nodeId);
    const role = String(value(node.role) || "");
    const skip = node.ignored || STRUCTURAL.has(role) || (!includeText && TEXT.has(role));
    const next = skip ? depth : depth + 1;
    if (!skip) all.push(describeNode(node, depth));
    for (const id of node.childIds || []) walk(byId.get(id), next);
  };
  for (const r of roots) walk(r, 0);

  const counts = {};
  const problems = [];
  all.forEach((n, index) => {
    counts[n.role] = (counts[n.role] || 0) + 1;
    // index: where it sits in the unfiltered list, so an agent can page to it.
    if (n.problem && problems.length < 50) problems.push({ index, role: n.role, problem: n.problem });
  });
  // Headings that skip a level (an h2 straight to an h4) lose screen-reader users.
  let last = 0;
  const skipped = [];
  for (const n of all) {
    if (n.role !== "heading" || !Number.isInteger(n.level)) continue;
    if (last && n.level > last + 1) skipped.push({ from: last, to: n.level, name: n.name });
    last = n.level;
  }

  const filtered = roles ? all.filter((n) => roles.has(n.role.toLowerCase())) : all;
  const page = filtered.slice(offset, offset + limit);
  const end = offset + page.length;
  return {
    total: filtered.length,
    offset,
    ...(end < filtered.length ? { next_offset: end } : {}),
    nodes: page,
    roles: counts,
    unnamed: problems,
    heading_skips: skipped,
  };
}
