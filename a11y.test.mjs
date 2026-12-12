import test from "node:test";
import assert from "node:assert/strict";
import { MAX_NAME, MAX_NODES, checkTreeArgs, flattenTree } from "./a11y.js";

// A small tree as Accessibility.getFullAXTree gives it.
const node = (nodeId, role, name, childIds = [], extra = {}) => ({
  nodeId,
  role: { type: "role", value: role },
  name: { type: "computedString", value: name },
  childIds,
  ...extra,
});
const prop = (name, value) => ({ name, value: { type: typeof value === "number" ? "integer" : "boolean", value } });

const TREE = [
  node("1", "RootWebArea", "Paper", ["2", "3", "9"]),
  node("2", "heading", "Title", ["20"], { properties: [prop("level", 1), prop("readonly", true)] }),
  node("20", "StaticText", "Title"),
  node("3", "generic", "", ["4", "5", "6"]),
  node("4", "link", "", [], { properties: [prop("focusable", true), prop("url", "https://x/IgnoreMe")] }),
  node("5", "heading", "Deep", [], { properties: [prop("level", 3)], description: { value: "  a   note " } }),
  node("6", "image", "", [], { ignored: true }),
  node("9", "button", "Go", ["10"], { properties: [prop("disabled", false), prop("expanded", true)], value: { value: "v" } }),
  node("10", "img", "", ["9"]), // a cycle back to its parent is not followed twice
];

test("the tree is flattened in reading order, structure and text left out", () => {
  const out = flattenTree(TREE, checkTreeArgs({}));
  assert.deepEqual(
    out.nodes.map((n) => [n.depth, n.role, n.name]),
    [
      [0, "RootWebArea", "Paper"],
      [1, "heading", "Title"],
      [1, "link", ""],
      [1, "heading", "Deep"],
      [1, "button", "Go"],
      [2, "img", ""],
    ],
  );
  assert.equal(out.total, 6);
  assert.equal(out.next_offset, undefined);
  assert.deepEqual(out.nodes[1], { depth: 1, role: "heading", name: "Title", level: 1 });
  assert.deepEqual(out.nodes[2], { depth: 1, role: "link", name: "", url: "https://x/IgnoreMe", problem: "no accessible name" });
  assert.equal(out.nodes[3].description, "a note");
  assert.deepEqual(out.nodes[4], { depth: 1, role: "button", name: "Go", value: "v", expanded: true });
  assert.deepEqual(out.roles, { RootWebArea: 1, heading: 2, link: 1, button: 1, img: 1 });
  assert.deepEqual(out.unnamed, [
    { index: 2, role: "link", problem: "no accessible name" },
    { index: 5, role: "img", problem: "no accessible name" },
  ]);
  assert.deepEqual(out.heading_skips, [{ from: 1, to: 3, name: "Deep" }]);
});

test("text runs are kept when asked for", () => {
  const out = flattenTree(TREE, checkTreeArgs({ include_text: true }));
  assert.deepEqual(out.nodes[2], { depth: 2, role: "StaticText", name: "Title" });
});

test("roles filter and paging work over what is left", () => {
  const headings = flattenTree(TREE, checkTreeArgs({ roles: ["Heading"] }));
  assert.deepEqual(headings.nodes.map((n) => n.name), ["Title", "Deep"]);
  const first = flattenTree(TREE, checkTreeArgs({ limit: 2 }));
  assert.equal(first.nodes.length, 2);
  assert.equal(first.next_offset, 2);
  const last = flattenTree(TREE, checkTreeArgs({ offset: 4, limit: 2 }));
  assert.deepEqual(last.nodes.map((n) => n.role), ["button", "img"]);
  assert.equal(last.next_offset, undefined);
});

test("long names are clipped, and odd input does not break it", () => {
  const long = "x".repeat(MAX_NAME + 10);
  const out = flattenTree([node("1", "link", long), { nodeId: "2" }], checkTreeArgs({}));
  assert.equal(out.nodes[0].name, `${"x".repeat(MAX_NAME)}…`);
  assert.deepEqual(out.nodes[1], { depth: 0, role: "unknown", name: "" });
  assert.equal(flattenTree(null).total, 0);
  // A heading with no level is not counted as a skip.
  assert.deepEqual(flattenTree([node("1", "heading", "h")]).heading_skips, []);
  // Plain (unwrapped) values, a string property and an empty value are read too.
  const plain = flattenTree([
    { nodeId: "1", role: "checkbox", name: "Agree", value: "", properties: [{ name: "checked", value: "mixed" }, { name: "invalid", value: { value: "" } }] },
  ]);
  assert.deepEqual(plain.nodes[0], { depth: 0, role: "checkbox", name: "Agree", checked: "mixed" });
});

test("arguments are checked", () => {
  assert.deepEqual(checkTreeArgs(), { roles: null, offset: 0, limit: 200, includeText: false });
  assert.deepEqual(checkTreeArgs({ roles: [" link "], offset: 5, limit: MAX_NODES, include_text: 1 }), {
    roles: new Set(["link"]),
    offset: 5,
    limit: MAX_NODES,
    includeText: true,
  });
  assert.throws(() => checkTreeArgs({ offset: -1 }), /offset/);
  assert.throws(() => checkTreeArgs({ limit: 0 }), /limit/);
  assert.throws(() => checkTreeArgs({ limit: MAX_NODES + 1 }), /limit/);
  for (const roles of [[], "link", [""], [3]]) assert.throws(() => checkTreeArgs({ roles }), /roles/);
});

test("more than fifty nameless nodes are counted, the list stays short", () => {
  const many = [node("r", "RootWebArea", "p", Array.from({ length: 60 }, (_, i) => `b${i}`))];
  for (let i = 0; i < 60; i += 1) many.push(node(`b${i}`, "button", ""));
  const out = flattenTree(many, checkTreeArgs({}));
  assert.equal(out.unnamed.length, 50);
  assert.equal(out.roles.button, 60);
});
