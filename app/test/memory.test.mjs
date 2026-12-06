// Unit tests for what sine remembers (src/api/memory.ts). No network.
// Run: npm test   (Node 22.18+ strips the TypeScript types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});

const M = await import("../src/api/memory.ts");

const note = { id: "n1", text: "I only trade majors", source: "Your note", at: "2026-12-03T10:00:00Z", editable: true, removable: true };
const rule = { id: "r1", text: "Maximum leverage 10×", source: "Settings", at: null, editable: false, removable: false };

test("memory: items need an id and words; flags are only true when said", () => {
  assert.deepEqual(M.toMemoryItem(note), note);
  assert.equal(M.toMemoryItem({ ...note, id: "" }), null);
  assert.equal(M.toMemoryItem({ ...note, text: "  " }), null);
  const loose = M.toMemoryItem({ id: "x", text: "t", editable: "yes", at: "not a date" });
  assert.deepEqual(loose, { id: "x", text: "t", source: "", at: null, editable: false, removable: false });
});

test("memory: a bad item is dropped, an empty group is left out, a non-answer is null", () => {
  const m = M.toMemory({
    as_of: "2026-12-06T00:00:00Z",
    groups: [
      { key: "notes", title: "Your notes", items: [note, { id: 3 }] },
      { key: "rules", title: "Your rules", items: [rule] },
      { key: "empty", title: "Nothing", items: [] },
      { title: "No key", items: [note] },
    ],
  });
  assert.equal(m.groups.length, 2);
  assert.deepEqual(m.groups[0].items, [note]);
  assert.equal(M.toMemory({}), null);
  assert.equal(M.toMemory(null), null);
});

test("memory: the origin line says where from and when", () => {
  const now = new Date(2026, 11, 6, 12);
  assert.equal(M.dayText(new Date(2026, 11, 6, 8).toISOString(), now), "today");
  assert.equal(M.dayText(new Date(2026, 11, 5, 23).toISOString(), now), "yesterday");
  assert.equal(M.dayText(new Date(2026, 11, 3, 9).toISOString(), now), "3 Dec");
  assert.equal(M.dayText(new Date(2025, 0, 9, 9).toISOString(), now), "9 Jan 2025");
  assert.equal(M.dayText(null, now), "");
  assert.equal(M.originLine({ source: "Settings", at: null }, now), "Settings");
  assert.equal(M.originLine({ source: "", at: new Date(2026, 11, 3).toISOString() }, now), "3 Dec");
});

test("memory: notes are trimmed and capped; replace and remove keep the rest", () => {
  assert.equal(M.cleanNote("   "), null);
  assert.equal(M.cleanNote("  hi  "), "hi");
  assert.equal(M.cleanNote("x".repeat(600)).length, M.MAX_NOTE);
  const m = M.toMemory({ as_of: "", groups: [{ key: "notes", title: "Notes", items: [note] }, { key: "rules", title: "Rules", items: [rule] }] });
  const edited = M.replaceItem(m, "n1", { ...note, text: "Majors only" });
  assert.equal(edited.groups[0].items[0].text, "Majors only");
  const removed = M.replaceItem(m, "n1", null);
  assert.deepEqual(removed.groups.map((g) => g.key), ["rules"]);
});
