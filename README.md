# eyg-docs

An automatic API docs browser for [EYG](https://eyg.run), written in EYG. It shows the builtins, every package published on the hub, and your own `.eyg` files.

```sh
bin/eyg-docs                 # docs at http://localhost:4400, with .eyg files from this folder
bin/eyg-docs ~/src/aoc2026   # files from somewhere else
bin/eyg-docs -o docs.html    # one self-contained HTML file, no server
bin/test
```

Needs Gleam, Erlang and the `eyg` command. The first run builds the host; run `gleam build` after changing anything in `src/`. Changes in `eyg/` need no build.

## Using it

- Press `/` to search names, types and comments. `map` and `(a) -> Boolean` both work.
- Pages reload when a file changes. A file that doesn't check shows the error instead.
- `//` comments directly above `let name =` or `name:` become that function's description.

## Reading signatures

Types are simplified from what `eyg check` prints:

- Type variables are letters instead of numbers.
- Effects are listed next to the name ("performs Fetch") instead of inside the type.
- `Boolean` stands for a union of `True` and `False`.
- `..` means a record or union may have more fields or tags.

## Where it comes from

| What | Source |
|---|---|
| Types | `eyg check` |
| Parameter names | `eyg eval`, giving each function dummy arguments to reveal the next name. `eval` runs without side effects. |
| Package list | the hub's public release log |
| Builtin names and notes | the [builtins reference](https://eyg.run/guides/builtins-reference) |
| Readmes | a package's own `readme` field, if it has one |

Packages are read once at startup, so restart to see new releases. Published packages don't carry comments, so only files have descriptions.

## How it is built

The program is in `eyg/`:

| File | What it does |
|---|---|
| `main.eyg` | arguments, loading, answering requests |
| `docs.eyg` | finds packages and files, and asks `eyg` about them |
| `types.eyg` | parses and prints types |
| `text.eyg` | string, list and path helpers |
| `page.html` | the page, with its JavaScript |

The `eyg` command cannot run other programs or listen on a port, so `src/` is a small Gleam host that can. It uses EYG's own parser and interpreter from Hex, and adds these effects:

| Effect | Takes | Gives |
|---|---|---|
| `Eyg` | a list of argument lists for `eyg`, run side by side | a list of `{ok, stdout, stderr}` |
| `Stat` | a path | `Ok({type, size, modified})` or `Error(reason)` |
| `Listen` | `{host, port}` | `Ok(port)` or `Error(reason)` |
| `Accept` | `{}` | the next request |
| `Respond` | `{status, headers, body}` | `{}` |

It also has the standard effects the program uses, such as `ReadFile` and `Fetch`, but not all of those in `eyg`. Package references must be pinned (`@name:version:hash`). `eyg check eyg/main.eyg` still type checks everything.

Requests are answered one at a time. File times are in whole seconds, so two edits within a second that leave a file the same size count as one.

The earlier version, in Node, is the first commit in this history.
