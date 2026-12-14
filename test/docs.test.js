import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { commentsIn, describeFile, listFiles, parseBuiltinsGuide } from "../src/docs.js";

test("comments attach to the definition right below them", () => {
  const found = commentsIn("// Adds one.\n// Really.\nlet inc = 1\n\n// stray\n\nlet other = 2\n{\n  // A field.\n  x: 1\n}");
  assert.deepEqual([...found], [["inc", "Adds one.\nReally."], ["x", "A field."]]);
});

test("builtins guide rows survive pipes inside the signature", () => {
  const guide = "## Integers\n| `!int_parse` | `(String) -> Ok(Int) | Error({})` | On bad input. |\n";
  assert.deepEqual(parseBuiltinsGuide(guide), [{ name: "int_parse", section: "Integers", doc: "On bad input." }]);
});

test("a file is documented through the real eyg command", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "eyg-docs-"));
  try {
    await writeFile(
      path.join(dir, "m.eyg"),
      `// Adds things.
let add = (left, right) -> { !int_add(left, right) }
{add, fold: !list_fold, nested: {pair: ({a, b}, other) -> { [a, b, other] }}, size: 3}`,
    );
    await writeFile(path.join(dir, "broken.eyg"), "let x = ");
    const [broken, good] = await Promise.all((await listFiles([dir])).map(describeFile));
    assert.match(broken.error, /unexpected end of input/);
    assert.deepEqual(good.entries, [
      { path: "add", kind: "function", signature: "(left: Integer, right: Integer) -> Integer", effects: [], doc: "Adds things." },
      { path: "fold", kind: "function", signature: "(List(a), b, (a, b) -> b) -> b", effects: [], builtin: "list_fold" },
      { path: "nested.pair", kind: "function", signature: "({a: a, b: a, ..}, other: a) -> List(a)", effects: [] },
      { path: "size", kind: "value", signature: "Integer", effects: [] },
    ]);
  } finally {
    await rm(dir, { recursive: true });
  }
});
