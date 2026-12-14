#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import { parseArgs } from "node:util";
import { describeBuiltins, describeFile, describePackage, listFiles, listPackages } from "../src/docs.js";

const HELP = `eyg-docs — browse the API of EYG packages and files

usage: eyg-docs [options] [file or folder...]

Shows the builtins, every package on the hub, and the .eyg files you name
(default: the current folder). Files reload in the browser when they change.

options:
  -p, --port <n>    port to listen on (default: 4400)
  -o, --out <file>  write a single HTML file instead of starting a server
  -h, --help        show this message

environment:
  EYG_ORIGIN        the hub to list packages from (default: https://eyg.run)
`;

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string", short: "p", default: "4400" },
      out: { type: "string", short: "o" },
      help: { type: "boolean", short: "h" },
    },
  });
} catch (error) {
  fail(error.message);
}
if (args.values.help) {
  console.log(HELP);
  process.exit();
}
const port = Number(args.values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`not a port: ${args.values.port}`);
const paths = args.positionals.length ? args.positionals : ["."];

async function loadPublished() {
  const packages = listPackages().then(
    (found) => Promise.all(found.map(describePackage)),
    (error) => {
      console.error(`warning: could not list packages, showing @standard only (${error.message})`);
      return Promise.all([describePackage({ name: "standard" })]);
    },
  );
  const [builtins, described] = await Promise.all([describeBuiltins(), packages]);
  return [...described, builtins];
}

const stampOf = (files) => files.map((f) => `${f.name}:${f.changed}`).join("\n");

async function loadFiles() {
  const files = await listFiles(paths);
  return { stamp: stampOf(files), modules: await Promise.all(files.map(describeFile)) };
}

// `<` is escaped so that no text in the data can end the script element.
async function render(data) {
  const page = await readFile(new URL("../src/page.html", import.meta.url), "utf8");
  return page.replace("/*DATA*/null", () => JSON.stringify(data).replaceAll("<", "\\u003c"));
}

await listFiles(paths).catch((error) => fail(error.message));
console.error("Reading packages…");
const published = loadPublished();

if (args.values.out) {
  const [modules, files] = await Promise.all([published, loadFiles()]);
  await writeFile(args.values.out, await render({ modules: [...files.modules, ...modules], stamp: null }));
  console.error(`Wrote ${args.values.out}`);
} else {
  let files = await loadFiles();

  const server = http.createServer(async (request, response) => {
    const send = (status, type, body) => {
      response.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" });
      response.end(body);
    };
    try {
      // Refuse other host names, so a web page cannot read local files' docs
      // by pointing its own domain at this machine.
      const host = (request.headers.host ?? "").replace(/:\d+$/, "");
      if (host !== "localhost" && host !== "127.0.0.1") return send(403, "text/plain", "Forbidden");
      const { pathname } = new URL(request.url, "http://localhost");
      if (pathname === "/stamp") return send(200, "text/plain", stampOf(await listFiles(paths)));
      if (pathname !== "/") return send(404, "text/plain", "Not found");
      if (stampOf(await listFiles(paths)) !== files.stamp) files = await loadFiles();
      const modules = [...files.modules, ...(await published)];
      send(200, "text/html", await render({ modules, stamp: files.stamp }));
    } catch (error) {
      console.error(error);
      send(500, "text/plain", error.message);
    }
  });
  server.on("error", (error) =>
    fail(error.code === "EADDRINUSE" ? `port ${port} is in use, pick another with --port` : error.message),
  );
  server.listen(port, "127.0.0.1", () => console.error(`Docs at http://localhost:${server.address().port}`));
}
