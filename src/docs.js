// Collect documentation by asking the `eyg` command about packages and files.
//
// Types come from `eyg check`. Parameter names come from `eyg eval`, which
// prints a function as `fn(list) { ... }`: giving it a dummy argument reveals
// the name of the next one. `eyg eval` runs without side effects.

import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { effectsOf, parseType, showType } from "./types.js";

const HUB = process.env.EYG_ORIGIN || "https://eyg.run";
const BUILTINS_GUIDE =
  "https://raw.githubusercontent.com/CrowdHailer/eyg-lang/HEAD/guides/builtins_reference.md";
const SKIP = new Set(["node_modules", "build", "dist"]);
const MAX_JOBS = 8;

let jobs = 0;
const waiting = [];

async function eyg(...args) {
  if (jobs >= MAX_JOBS) await new Promise((resolve) => waiting.push(resolve));
  else jobs++;
  try {
    return await new Promise((resolve) => {
      const options = { timeout: 20_000, maxBuffer: 32 * 1024 * 1024 };
      execFile("eyg", args, options, (error, stdout, stderr) => {
        if (error?.code === "ENOENT") stderr = "The `eyg` command was not found on your PATH.";
        else if (error?.killed) stderr = "`eyg` took too long and was stopped.";
        resolve({ ok: !error, stdout: stdout.trim(), stderr: stderr.trim() });
      });
    });
  } finally {
    // Hand the slot straight to the next job, if there is one.
    const nextJob = waiting.shift();
    if (nextJob) nextJob();
    else jobs--;
  }
}

async function fetchOk(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

// Every package in the hub's public release log, at its latest version.
export async function listPackages() {
  const versions = new Map();
  let since = 0;
  while (true) {
    const { entries } = await (await fetchOk(`${HUB}/packages/pull?since=${since}`)).json();
    for (const entry of entries) {
      if (entry.type !== "release") continue;
      const { package: name, version } = JSON.parse(entry.payload).content;
      versions.set(name, Math.max(version, versions.get(name) ?? 0));
    }
    const last = entries.at(-1)?.cursor;
    if (last === undefined || last <= since) break;
    since = last;
  }
  return [...versions].map(([name, version]) => ({ name, version })).sort((a, b) => a.name.localeCompare(b.name));
}

// The .eyg files under each path, with the folder each was found from.
export async function listFiles(paths) {
  const found = new Map();
  async function walk(file, root) {
    const info = await stat(file);
    if (info.isDirectory()) {
      for (const entry of await readdir(file, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || SKIP.has(entry.name)) continue;
        if (entry.isDirectory() || entry.name.endsWith(".eyg")) await walk(path.join(file, entry.name), root);
      }
    } else if (info.isFile()) {
      found.set(file, { file, name: path.relative(root, file), changed: info.mtimeMs });
    }
  }
  for (const given of paths) {
    const full = path.resolve(given);
    await walk(full, (await stat(full)).isDirectory() ? full : path.dirname(full));
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Flatten nested records into entries such as `list.map`.
function entriesOf(type, at = []) {
  if (type.kind === "record" && !type.tail && type.items.length && at.length < 4) {
    return type.items.flatMap((f) => entriesOf(f.type, [...at, f.name]));
  }
  return [{ path: at, type }];
}

// An argument that gets a function to show its next parameter. Records need
// their fields, because a parameter such as `{a, b}` is taken apart right away.
function dummy(type) {
  if (type.kind !== "record") return "{}";
  return `{${type.items.map((f) => `${f.name}: ${dummy(f.type)}`).join(", ")}}`;
}

// Fill in `params` and `builtin` for each function, one argument at a time.
async function nameParams(prelude, entries) {
  const usable = entries.filter((e) => e.type.kind === "fn" && e.path.length && e.path.every((p) => /^[a-z_]\w*$/.test(p)));

  async function ask(group, given) {
    if (!group.length) return;
    const fields = group.map((e, i) => {
      const args = e.type.params.slice(0, given).map((p) => `(${dummy(p.type)})`);
      return `p${i}: m.${e.path.join(".")}${args.join("")}`;
    });
    const { ok, stdout } = await eyg("eval", "-c", `let m = ${prelude}\n{${fields.join(", ")}}`);
    if (!ok) {
      // One function objected to its dummy argument. Split up to isolate it.
      if (group.length === 1) return;
      const half = group.length >> 1;
      await Promise.all([ask(group.slice(0, half), given), ask(group.slice(half), given)]);
      return;
    }
    for (const [, i, name, builtin] of stdout.matchAll(
      /\bp(\d+): (?:fn\(([^)]*)\)|Partial\(Builtin\d+\(identifier: "(\w+)"\))/g,
    )) {
      if (builtin) group[i].builtin = builtin;
      // `$` is a destructured argument, which has no name of its own.
      else group[i].params[given] = name === "$" ? "" : name;
    }
  }

  for (const entry of usable) entry.params = [];
  for (let given = 0; ; given++) {
    const open = usable.filter((e) => e.type.params.length > given && e.params.length === given);
    if (!open.length) return;
    await ask(open, given);
  }
}

// `//` comments directly above `let name =` or `name:` in a source file.
export function commentsIn(source) {
  const comments = new Map();
  let block = [];
  for (const line of source.split("\n")) {
    const comment = /^\s*\/\/ ?(.*)$/.exec(line);
    if (comment) {
      block.push(comment[1]);
      continue;
    }
    const name = /^\s*(?:let\s+(\w+)\s*=|(\w+)\s*:)/.exec(line);
    const key = name?.[1] ?? name?.[2];
    if (key && block.length && !comments.has(key)) comments.set(key, block.join("\n").trim());
    block = [];
  }
  return comments;
}

function present({ path: at, type, params = [], builtin, doc }) {
  return {
    path: at.join("."),
    kind: type.kind === "fn" ? "function" : "value",
    signature: showType(type, params),
    effects: effectsOf(type),
    ...(builtin && { builtin }),
    ...(doc && { doc }),
  };
}

async function describe(target, prelude, comments = new Map()) {
  const { ok, stdout, stderr } = await eyg("check", ...target);
  if (!ok || !stdout) return { entries: [], error: stderr || "`eyg check` printed nothing." };
  let type;
  try {
    type = parseType(stdout);
  } catch (error) {
    return { entries: [], error: `Could not read this type: ${error.message}\n\n${stdout}` };
  }

  let entries = entriesOf(type);
  let readme;
  const isReadme = (e) => e.path.join() === "readme" && e.type.name === "String";
  if (entries.some(isReadme)) {
    const result = await eyg("eval", "-c", `let m = ${prelude}\nm.readme`);
    try {
      readme = JSON.parse(result.stdout);
      entries = entries.filter((e) => !isReadme(e));
    } catch {
      // Leave it listed as an ordinary value.
    }
  }

  await nameParams(prelude, entries);
  for (const entry of entries) entry.doc = comments.get(entry.path.at(-1));
  return { entries: entries.map(present), readme };
}

export async function describePackage({ name, version }) {
  const ref = `@${name}`;
  return { id: ref, title: ref, group: "Packages", version, use: ref, ...(await describe([ref], ref)) };
}

export async function describeFile({ file, name }) {
  const prelude = `import ${JSON.stringify(file)}`;
  const comments = commentsIn(await readFile(file, "utf8"));
  return {
    id: name,
    title: name,
    group: "Files",
    use: `import ${JSON.stringify(name)}`,
    ...(await describe([file], prelude, comments)),
  };
}

// The guide supplies the names and notes; the types come from `eyg` itself.
export function parseBuiltinsGuide(markdown) {
  const builtins = [];
  let section = "";
  for (const line of markdown.split("\n")) {
    const heading = /^## (.+)/.exec(line);
    if (heading) section = heading[1].trim();
    const row = /^\|\s*`!(\w+)`\s*\|.*\|([^|]*)\|\s*$/.exec(line);
    if (row) builtins.push({ name: row[1], section, doc: row[2].trim() });
  }
  return builtins;
}

export async function describeBuiltins() {
  const base = { id: "builtins", title: "Builtins", group: "Language", use: "!" };
  let listed;
  try {
    listed = parseBuiltinsGuide(await (await fetchOk(BUILTINS_GUIDE)).text());
  } catch (error) {
    return { ...base, entries: [], error: `Could not fetch the builtins guide: ${error.message}` };
  }
  const entries = await Promise.all(
    listed.map(async ({ name, section, doc }) => {
      const { ok, stdout } = await eyg("check", "-c", `!${name}`);
      if (!ok) return null;
      return { ...present({ path: [name], type: parseType(stdout), doc }), section };
    }),
  );
  return { ...base, entries: entries.filter(Boolean) };
}
