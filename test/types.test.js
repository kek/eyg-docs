import assert from "node:assert/strict";
import { test } from "node:test";
import { effectsOf, parseType, showType } from "../src/types.js";

const show = (text, names) => showType(parseType(text), names);

test("variables become letters and open effects disappear", () => {
  assert.equal(
    show("(List(152) <..153>, (152 <..154>) -> 155 <..154>) -> List(155)"),
    "(List(a), (a) -> b) -> List(b)",
  );
});

test("parameter names label the outer function only", () => {
  assert.equal(
    show("(List(1) <..2>, (1 <..3>) -> 4 <..3>) -> List(4)", ["list", "f"]),
    "(list: List(a), f: (a) -> b) -> List(b)",
  );
});

test("unions read like constructors", () => {
  assert.equal(show("(List(126) <..127>) -> [Ok: 126 | Error: {} | ..128]"), "(List(a)) -> Ok(a) | Error({})");
});

test("booleans are recognised whatever their payload", () => {
  assert.equal(
    show("((1 <..2>) -> [True: 3 | False: 4] <..5>, List(1) <..6>) -> List(1)"),
    "((a) -> Boolean, List(a)) -> List(a)",
  );
  assert.equal(show("([True: 1 | False: 2] <..3>) -> 1"), "(True(a) | False(b)) -> a");
});

test("open rows show in inputs, and by name when reused", () => {
  assert.equal(show("({path: 38, ..39} <..40>, 41 <..42>) -> {path: 41, ..39}"), "({path: a, ..b}, c) -> {path: c, ..b}");
  assert.equal(show("({mime: 1, ..2} <..3>) -> 1"), "({mime: a, ..}) -> a");
});

test("concrete effects are reported", () => {
  const type = parseType("(62 <Fetch(↑62 ↓{a: 63}), Log(↑String ↓{}), ..64>) -> 63");
  assert.deepEqual(effectsOf(type), ["Fetch", "Log"]);
  assert.equal(showType(type), "(a) -> b");
});

test("trailing commas and line breaks parse", () => {
  assert.equal(show("{\n  a: Integer,\n  b: List(\n    {k: 1, v: 2}\n  ),\n}"), "{a: Integer, b: List({k: a, v: b})}");
});

test("long types wrap", () => {
  const fields = Array.from({ length: 8 }, (_, i) => `field_number_${i}: String`).join(", ");
  const out = show(`(String <..1>) -> {${fields}}`);
  assert.ok(out.split("\n").length > 8);
  assert.ok(out.split("\n").every((line) => line.length <= 72));
});

test("garbage is an error, not a wrong answer", () => {
  assert.throws(() => parseType("List("));
  assert.throws(() => parseType("{a 1}"));
  assert.throws(() => parseType("Integer Integer"));
});

test("arguments wrap before a short result does", () => {
  const pairs = "List({key: 1, value: 2})";
  assert.equal(
    show(`(${pairs} <..3>, 1 <..4>, 2 <..5>) -> ${pairs}`, ["dict", "key", "value"]),
    `(
  dict: List({key: a, value: b}),
  key: a,
  value: b,
) -> List({key: a, value: b})`,
  );
});
