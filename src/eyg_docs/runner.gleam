//// Run an EYG program, loading the modules it refers to as they are needed.

import eyg/interpreter/break
import eyg/interpreter/expression
import eyg/interpreter/simple_debug
import eyg/interpreter/state
import eyg/interpreter/value as v
import eyg/ir/dag_json
import eyg/ir/tree as ir
import eyg/parser
import eyg_docs/host.{type Host}
import filepath
import gleam/dict.{type Dict}
import gleam/json
import gleam/list
import gleam/result.{try}
import gleam/string
import multiformats/cid/v1
import simplifile

/// Where an expression was written. `path` is empty for a published module.
pub type Location {
  Location(path: String, span: #(Int, Int))
}

type Value =
  state.Value(Location)

pub opaque type Runner {
  Runner(host: Host, modules: Dict(String, Value))
}

pub fn new() -> Runner {
  Runner(host: host.new(), modules: dict.new())
}

/// Call the `script` field of a module with a list of arguments.
pub fn script(
  path: String,
  arguments: List(String),
  runner: Runner,
) -> Result(Value, String) {
  let arguments = v.LinkedList(list.map(arguments, v.String))
  let here = Location("", #(0, 0))
  use #(module, runner) <- try(load_file(path, runner))
  expression.call_field(module, "script", here, [#(arguments, here)])
  |> loop(runner, True)
  |> result.map(fn(done) { done.0 })
}

fn loop(
  return: Result(Value, state.Debug(Location)),
  runner: Runner,
  effects: Bool,
) -> Result(#(Value, Runner), String) {
  case return {
    Ok(value) -> Ok(#(value, runner))
    Error(#(reason, at, env, k)) ->
      case reason {
        break.UndefinedReference(reference) -> {
          use #(value, runner) <- try(load(reference, at, runner))
          expression.resume(value, env, k) |> loop(runner, effects)
        }
        break.UnhandledEffect(label, lift) if effects -> {
          let directory = filepath.directory_name(at.path)
          case host.perform(label, lift, directory, runner.host) {
            Ok(#(value, host)) ->
              expression.resume(value, env, k)
              |> loop(Runner(..runner, host:), effects)
            Error(reason) -> Error(render(reason, at))
          }
        }
        _ -> Error(render(reason, at))
      }
  }
}

fn load(
  reference: ir.Reference,
  at: Location,
  runner: Runner,
) -> Result(#(Value, Runner), String) {
  case reference {
    ir.Relative(location:) -> {
      let path = case filepath.is_absolute(location) {
        True -> location
        False -> filepath.join(filepath.directory_name(at.path), location)
      }
      load_file(path, runner)
    }
    ir.Pinned(ir.Release(module: cid, ..)) | ir.Content(cid:) ->
      load_published(v1.to_string(cid), runner)
    ir.Package(_) | ir.Version(..) ->
      Error(
        "error: "
        <> ir.reference_to_string(reference)
        <> " must be pinned, as in @name:version:hash",
      )
  }
}

fn load_file(path: String, runner: Runner) {
  use <- cached(path, runner)
  use code <- try(
    simplifile.read(path)
    |> result.map_error(fn(reason) {
      "error: " <> path <> ": " <> simplifile.describe_error(reason)
    }),
  )
  parser.all_from_string(code)
  |> result.map(ir.map_annotation(_, Location(path, _)))
  |> result.map_error(fn(reason) {
    path <> "\n" <> parser.format_error(reason, code)
  })
}

// `eyg` downloads published modules, and checks their hashes.
fn load_published(cid: String, runner: Runner) {
  use <- cached(cid, runner)
  fetch(cid, 3)
  |> result.map_error(fn(reason) {
    "error: could not fetch module " <> cid <> "\n" <> reason
  })
}

// `eyg fetch` has been seen to succeed with incomplete output, so try again
// if the module cannot be read.
fn fetch(cid: String, attempts: Int) -> Result(ir.Node(Location), String) {
  let module = {
    use source <- try(host.eyg(["fetch", cid]))
    json.parse(source, dag_json.decoder(Location("", #(0, 0))))
    |> result.map_error(string.inspect)
  }
  case module {
    Error(_) if attempts > 1 -> fetch(cid, attempts - 1)
    _ -> module
  }
}

// Modules are pure, so each needs evaluating only once.
fn cached(
  key: String,
  runner: Runner,
  source: fn() -> Result(ir.Node(Location), String),
) -> Result(#(Value, Runner), String) {
  case dict.get(runner.modules, key) {
    Ok(value) -> Ok(#(value, runner))
    Error(Nil) -> {
      use source <- try(source())
      use #(value, runner) <- result.map(
        expression.execute(source, []) |> loop(runner, False),
      )
      let modules = dict.insert(runner.modules, key, value)
      #(value, Runner(..runner, modules:))
    }
  }
}

fn render(reason: state.Reason(Location), at: Location) -> String {
  let message = simple_debug.describe(reason)
  let code = simplifile.read(at.path) |> result.unwrap("")
  let span = case code {
    "" -> #(0, 0)
    _ -> at.span
  }
  at.path
  <> "\n"
  <> parser.render_error(message, simple_debug.hint(reason), code, span)
}
