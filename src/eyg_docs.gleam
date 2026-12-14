//// Runs `eyg/main.eyg`, which is the actual program. See `eyg_docs/host` for
//// the effects this adds to those of the `eyg` command.

import argv
import envoy
import eyg/interpreter/simple_debug
import eyg/interpreter/value as v
import eyg_docs/runner
import gleam/io
import gleam/result

@external(erlang, "erlang", "halt")
fn halt(status: Int) -> a

pub fn main() -> Nil {
  let program = envoy.get("EYG_DOCS_PROGRAM") |> result.unwrap("eyg/main.eyg")
  case runner.script(program, argv.load().arguments, runner.new()) {
    Ok(v.Integer(status)) -> halt(status)
    Ok(other) -> {
      io.println_error(
        "error: expected an exit status, got " <> simple_debug.inspect(other),
      )
      halt(1)
    }
    Error(message) -> {
      io.println_error(message)
      halt(1)
    }
  }
}
