// Parse the types printed by `eyg check`, and print them in a readable form.
//
// `eyg check` prints `(List(152) <..153>, (152 <..154>) -> 155 <..154>) -> List(155)`.
// We show that as `(List(a), (a) -> b) -> List(b)`.

const PUNCTUATION = ["->", "..", "↑", "↓", ..."(){}[]<>|,:"];

function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    const mark = PUNCTUATION.find((p) => text.startsWith(p, i));
    if (mark) {
      tokens.push(mark);
      i += mark.length;
      continue;
    }
    const word = /^(?:"(?:[^"\\]|\\.)*"|[\p{L}\p{N}_$@#!?'/]+)/u.exec(text.slice(i));
    if (!word) throw new Error(`unexpected ${JSON.stringify(text[i])} in type at ${i}`);
    tokens.push(word[0]);
    i += word[0].length;
  }
  return tokens;
}

export function parseType(text) {
  const tokens = tokenize(text);
  let at = 0;
  const peek = () => tokens[at];
  const next = () => tokens[at++];
  const expect = (token) => {
    const got = next();
    if (got !== token) throw new Error(`expected ${token} in type, got ${got ?? "end of input"}`);
  };
  const accept = (token) => (peek() === token ? (at++, true) : false);

  // Items up to `close`, with an optional `..tail` row variable.
  function row(close, separator, item) {
    const items = [];
    let tail = null;
    while (!accept(close)) {
      if (accept("..")) tail = next();
      else items.push(item());
      if (!accept(separator) && peek() !== close) expect(close);
    }
    return { items, tail };
  }

  const field = () => {
    const name = next();
    expect(":");
    return { name, type: type() };
  };

  const effect = () => {
    const name = next();
    expect("(");
    expect("↑");
    const lift = type();
    expect("↓");
    const lower = type();
    expect(")");
    return { name, lift, lower };
  };

  function param() {
    const of = type();
    const effects = accept("<") ? row(">", ",", effect) : { items: [], tail: null };
    return { type: of, effects };
  }

  function type() {
    if (accept("(")) {
      const params = row(")", ",", param).items;
      expect("->");
      return { kind: "fn", params, result: type() };
    }
    if (accept("{")) {
      const { items, tail } = row("}", ",", field);
      return { kind: "record", items, tail };
    }
    if (accept("[")) {
      const { items, tail } = row("]", "|", field);
      return { kind: "union", items, tail };
    }
    const name = next();
    if (name === undefined || PUNCTUATION.includes(name)) {
      throw new Error(`expected a type, got ${name ?? "end of input"}`);
    }
    if (/^\d+$/.test(name)) return { kind: "var", id: name };
    const args = accept("(") ? row(")", ",", type).items : [];
    return { kind: "name", name, args };
  }

  const result = type();
  if (at !== tokens.length) throw new Error(`unexpected ${peek()} after type`);
  return result;
}

// Call `visit` with every type variable, in reading order. Effect rows are
// skipped because their variables are never shown.
function eachVar(type, visit) {
  const go = (t) => eachVar(t, visit);
  switch (type.kind) {
    case "var":
      return visit(type.id);
    case "name":
      return type.args.forEach(go);
    case "fn":
      type.params.forEach((p) => go(p.type));
      return go(type.result);
    default:
      type.items.forEach((item) => go(item.type));
      if (type.tail) visit(type.tail);
  }
}

const isUnit = (t) => t.kind === "record" && t.items.length === 0 && !t.tail;

function letter(n) {
  const c = String.fromCharCode(97 + (n % 26));
  return n < 26 ? c : c + Math.floor(n / 26);
}

const WIDTH = 72;

// Print a type with letters for variables and effects left out. `names` are
// parameter names for the outermost function.
export function showType(type, names = []) {
  const count = new Map();
  eachVar(type, (id) => count.set(id, (count.get(id) ?? 0) + 1));
  const letters = new Map();
  const nameOf = (id) => {
    if (!letters.has(id)) letters.set(id, letter(letters.size));
    return letters.get(id);
  };

  // A row variable used only once just means "maybe more". That matters for
  // what a function accepts, but is noise in what it returns.
  const tailOf = (id, output) => {
    if (!id) return [];
    if (count.get(id) > 1) return [".." + nameOf(id)];
    return output ? [] : [".."];
  };

  const isBoolean = (t) =>
    t.kind === "union" &&
    t.items.length === 2 &&
    ["True", "False"].every((n) => t.items.some((i) => i.name === n)) &&
    t.items.every((i) => isUnit(i.type) || (i.type.kind === "var" && count.get(i.type.id) === 1));

  // Build nested groups first, so letters are handed out in reading order,
  // then lay them out to fit the width.
  function build(t, output, paramNames = []) {
    switch (t.kind) {
      case "var":
        return nameOf(t.id);
      case "name":
        if (!t.args.length) return t.name;
        return group(t.name + "(", t.args.map((a) => build(a, output)), ")");
      case "fn": {
        const params = t.params.map((p, i) => {
          const shown = build(p.type, !output);
          return paramNames[i] ? [paramNames[i] + ": ", shown] : shown;
        });
        return { fn: group("(", params, ")"), result: build(t.result, output) };
      }
      case "record":
        return group(
          "{",
          [...t.items.map((f) => [f.name + ": ", build(f.type, output)]), ...tailOf(t.tail, output)],
          "}",
        );
      case "union": {
        if (isBoolean(t)) return "Boolean";
        const items = t.items.map((v) => group(v.name + "(", [build(v.type, output)], ")"));
        const all = [...items, ...tailOf(t.tail, output)];
        return all.length ? { choices: all } : "[]";
      }
    }
  }

  const group = (open, items, close) => ({ open, items, close });

  function flat(doc) {
    if (typeof doc === "string") return doc;
    if (Array.isArray(doc)) return doc.map(flat).join("");
    if (doc.choices) return doc.choices.map(flat).join(" | ");
    if (doc.fn) return `${flat(doc.fn)} -> ${flat(doc.result)}`;
    return doc.open + doc.items.map(flat).join(", ") + doc.close;
  }

  function layout(doc, indent, column) {
    const line = flat(doc);
    if (column + line.length <= WIDTH || typeof doc === "string") return line;
    const pad = "  ".repeat(indent + 1);
    const inner = (d) => layout(d, indent + 1, pad.length);
    if (Array.isArray(doc)) {
      let out = "";
      for (const part of doc) {
        const used = out.includes("\n") ? out.length - out.lastIndexOf("\n") - 1 : column + out.length;
        out += layout(part, indent, used);
      }
      return out;
    }
    if (doc.fn) {
      // Wrap the arguments if that leaves room for the result on one line.
      const tail = `) -> ${flat(doc.result)}`;
      const wrap = doc.fn.items.length && indent * 2 + tail.length <= WIDTH;
      return wrap ? `${spread(doc.fn, indent, inner)} -> ${flat(doc.result)}` : layout([doc.fn, " -> ", doc.result], indent, column);
    }
    if (doc.choices) return doc.choices.map((c) => `\n${pad}| ${inner(c)}`).join("");
    if (!doc.items.length) return line;
    // A lone argument hugs its brackets: `Ok({` rather than `Ok(` and `{`.
    if (doc.items.length === 1 && doc.items[0].open) {
      return doc.open + layout(doc.items[0], indent, column + doc.open.length) + doc.close;
    }
    return spread(doc, indent, inner);
  }

  // One item per line.
  function spread(doc, indent, inner) {
    const pad = "  ".repeat(indent);
    return `${doc.open}\n${doc.items.map((d) => `${pad}  ${inner(d)},\n`).join("")}${pad}${doc.close}`;
  }

  return layout(build(type, true, names), 0, 0).replace(/ +\n/g, "\n");
}

// Names of the concrete effects a call to this function performs.
export function effectsOf(type) {
  if (type.kind !== "fn") return [];
  const names = type.params.flatMap((p) => p.effects.items.map((e) => e.name));
  return [...new Set(names)];
}
