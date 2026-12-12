// Real keyboard presses, through the Chrome DevTools Protocol (browser_key).
//
// For walking a page by keyboard the way a person without a mouse does: Tab and
// Shift+Tab through what can take focus, Enter and Space to operate it, Escape to close,
// arrows inside menus and lists. background.js reports where focus landed after each
// press, which is what makes a keyboard check possible.
//
// Pure, like native_input.js: it never touches chrome.*. It is handed a `send(method,
// params)` that background.js wires to chrome.debugger.sendCommand.
//
// **KEY_METHODS is the boundary**, one method, kept apart from native_input.js's mouse
// list so neither can send the other's events. And only the keys in KEYS: this is for
// moving around a page, not typing (browser_type does that), and no Control, Alt or
// Meta, so no shortcut of the page's or the browser's can be pressed through it.

export const KEY_METHODS = new Set(["Input.dispatchKeyEvent"]);

// key -> [code, windowsVirtualKeyCode, text it types (if any)]
export const KEYS = {
  Tab: ["Tab", 9, ""],
  Enter: ["Enter", 13, "\r"],
  Escape: ["Escape", 27, ""],
  Space: ["Space", 32, " "],
  ArrowUp: ["ArrowUp", 38, ""],
  ArrowDown: ["ArrowDown", 40, ""],
  ArrowLeft: ["ArrowLeft", 37, ""],
  ArrowRight: ["ArrowRight", 39, ""],
  Home: ["Home", 36, ""],
  End: ["End", 35, ""],
  PageUp: ["PageUp", 33, ""],
  PageDown: ["PageDown", 34, ""],
};

export const MAX_REPEAT = 50;
const SHIFT = 8; // CDP's modifier bit for Shift

/**
 * A key as the agent gives it — "Tab", "Shift+Tab", "Enter", "ArrowDown", case ignored —
 * checked, with how many times to press it. Returns {key, shift, repeat}, or throws.
 */
export function parseKey(spec, repeat = 1) {
  const parts = String(spec ?? "").split("+").map((p) => p.trim()).filter(Boolean);
  let shift = false;
  if (parts.length === 2 && parts[0].toLowerCase() === "shift") {
    shift = true;
    parts.shift();
  }
  const name = parts.length === 1 ? Object.keys(KEYS).find((k) => k.toLowerCase() === parts[0].toLowerCase()) : null;
  if (!name) {
    throw new Error(`key must be one of ${Object.keys(KEYS).join(", ")}, optionally with Shift+ (e.g. "Shift+Tab").`);
  }
  const n = Number(repeat);
  if (!Number.isInteger(n) || n < 1 || n > MAX_REPEAT) {
    throw new Error(`repeat must be a whole number between 1 and ${MAX_REPEAT}.`);
  }
  return { key: name, shift, repeat: n };
}

/** Press and release one key, as Chrome delivers a person's keyboard. */
export async function pressKey({ key, shift }, send) {
  const [code, keyCode, text] = KEYS[key];
  const common = {
    key: key === "Space" ? " " : key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
    modifiers: shift ? SHIFT : 0,
  };
  // A key that types (Enter, Space) is a keyDown with its text, so the page sees the
  // keypress and a button's click; the others are rawKeyDown, as Chrome sends them.
  await send("Input.dispatchKeyEvent", text ? { type: "keyDown", text, unmodifiedText: text, ...common } : { type: "rawKeyDown", ...common });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
}
