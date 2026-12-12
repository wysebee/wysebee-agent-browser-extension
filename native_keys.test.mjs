import test from "node:test";
import assert from "node:assert/strict";
import { KEYS, KEY_METHODS, MAX_REPEAT, parseKey, pressKey } from "./native_keys.js";
import { ALLOWED_METHODS } from "./native_input.js";

function recorder() {
  const sent = [];
  return { sent, send: async (method, params) => sent.push({ method, ...params }) };
}

test("key presses send only the whitelisted method, apart from the mouse's", async () => {
  assert.deepEqual([...KEY_METHODS], ["Input.dispatchKeyEvent"]);
  for (const m of KEY_METHODS) assert.ok(!ALLOWED_METHODS.has(m));
  const { sent, send } = recorder();
  for (const key of Object.keys(KEYS)) await pressKey({ key, shift: false }, send);
  assert.equal(sent.length, Object.keys(KEYS).length * 2);
  assert.ok(sent.every((e) => KEY_METHODS.has(e.method)));
});

test("a key is parsed case-blind, with Shift the only modifier", () => {
  assert.deepEqual(parseKey("Tab"), { key: "Tab", shift: false, repeat: 1 });
  assert.deepEqual(parseKey("shift+tab", 3), { key: "Tab", shift: true, repeat: 3 });
  assert.deepEqual(parseKey(" Shift + ArrowDown ", "2"), { key: "ArrowDown", shift: true, repeat: 2 });
  for (const bad of ["Ctrl+Tab", "a", "", undefined, "Shift+", "Shift+Tab+Enter", "Alt+F4", "Meta+w"]) {
    assert.throws(() => parseKey(bad), /key must be one of/, String(bad));
  }
  for (const bad of [0, MAX_REPEAT + 1, 1.5, "x"]) {
    assert.throws(() => parseKey("Tab", bad), /repeat must be/, String(bad));
  }
});

test("Tab is a raw key down and up; Shift sets the modifier", async () => {
  const { sent, send } = recorder();
  await pressKey({ key: "Tab", shift: true }, send);
  assert.deepEqual(
    sent.map((e) => [e.type, e.key, e.code, e.windowsVirtualKeyCode, e.modifiers, e.text]),
    [
      ["rawKeyDown", "Tab", "Tab", 9, 8, undefined],
      ["keyUp", "Tab", "Tab", 9, 8, undefined],
    ],
  );
});

test("Enter and Space type their text, so a button's click fires", async () => {
  const { sent, send } = recorder();
  await pressKey({ key: "Enter", shift: false }, send);
  await pressKey({ key: "Space", shift: false }, send);
  assert.deepEqual(
    sent.map((e) => [e.type, e.key, e.text]),
    [
      ["keyDown", "Enter", "\r"],
      ["keyUp", "Enter", undefined],
      ["keyDown", " ", " "],
      ["keyUp", " ", undefined],
    ],
  );
});
