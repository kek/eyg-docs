# eyg-docs

An automatic API docs browser for [EYG](https://eyg.run). It shows the builtins, every package published on the hub, and your own `.eyg` files.

```sh
node bin/eyg-docs.js                 # docs at http://localhost:4400, with .eyg files from this folder
node bin/eyg-docs.js ~/src/aoc2026   # files from somewhere else
node bin/eyg-docs.js -o docs.html    # one self-contained HTML file, no server
npm test
```

Needs Node 22 or later and the `eyg` command. There are no other dependencies.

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
