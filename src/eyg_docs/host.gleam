//// The effects an EYG program can perform when run by this project.
////
//// Those that the `eyg` command also has (`ReadFile`, `Fetch`, ...) behave the
//// same way. The rest are what a docs server needs and `eyg` does not offer:
////
//// - `Eyg(List(List(String)))` runs the `eyg` command once per argument list,
////   several at a time, giving `{ok, stdout, stderr}` for each
//// - `Stat(String)` gives `Ok({type, size, modified})` or `Error(String)`
//// - `Listen({host, port})` starts a web server, giving `Ok(port)`
//// - `Accept({})` waits for the next request
//// - `Respond({status, headers, body})` answers the request last accepted

import envoy
import eyg/interpreter/break
import eyg/interpreter/cast
import eyg/interpreter/state
import eyg/interpreter/value as v
import eyg_docs/server
import filepath
import gleam/bit_array
import gleam/dict
import gleam/erlang/process.{type Subject}
import gleam/httpc
import gleam/int
import gleam/io
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result.{try}
import gleam/string
import simplifile
import touch_grass/decode_json
import touch_grass/env
import touch_grass/file_system/read_directory
import touch_grass/file_system/read_file
import touch_grass/file_system/write_file
import touch_grass/http

const max_jobs = 8

const command_timeout = 20_000

const fetch_timeout = 10_000

pub opaque type Host {
  Host(inbox: Subject(server.Pending), current: Option(server.Pending))
}

pub fn new() -> Host {
  Host(inbox: process.new_subject(), current: None)
}

@external(erlang, "eyg_docs_ffi", "run_all")
fn run_all(
  program: String,
  commands: List(List(String)),
  max: Int,
  timeout: Int,
) -> List(#(Bool, BitArray, BitArray))

@external(erlang, "erlang", "halt")
fn halt(status: Int) -> a

/// Run one `eyg` command and return what it printed.
pub fn eyg(arguments: List(String)) -> Result(String, String) {
  case run_all("eyg", [arguments], 1, command_timeout) {
    [#(True, stdout, _)] -> Ok(text(stdout))
    [#(_, _, stderr)] -> Error(text(stderr))
    _ -> Error("")
  }
}

/// Perform an effect. Relative paths start from `directory`.
pub fn perform(
  label: String,
  lift: state.Value(m),
  directory: String,
  host: Host,
) -> Result(#(state.Value(m), Host), state.Reason(m)) {
  let pure = fn(value) { Ok(#(value, host)) }
  let at = fn(path) {
    case filepath.is_absolute(path) {
      True -> path
      False -> filepath.join(directory, path)
    }
  }
  case label {
    "CWD" ->
      case simplifile.current_directory() {
        Ok(path) -> pure(v.ok(v.String(path)))
        Error(_) -> pure(v.error(v.unit()))
      }
    "DecodeJSON" -> {
      use raw <- try(decode_json.decode(lift))
      pure(decode_json.sync(raw))
    }
    "Env" -> {
      use name <- try(env.decode(lift))
      pure(env.encode(option.from_result(envoy.get(name))))
    }
    "Exit" -> {
      use status <- try(cast.as_integer(lift))
      halt(status)
    }
    "Fetch" -> {
      use request <- try(http.request_to_gleam(lift))
      let sent =
        httpc.configure()
        |> httpc.timeout(fetch_timeout)
        |> httpc.dispatch_bits(request)
      case sent {
        Ok(response) -> pure(v.ok(http.response_to_eyg(response)))
        Error(reason) -> pure(v.error(v.String(describe(reason))))
      }
    }
    "ReadDirectory" -> {
      use path <- try(read_directory.decode(lift))
      pure(read_directory.encode(list_directory(at(path))))
    }
    "ReadFile" -> {
      use input <- try(read_file.decode(lift))
      simplifile.read_bits(at(input.path))
      |> result.map(slice(_, input.offset, input.limit))
      |> result.map_error(simplifile.describe_error)
      |> read_file.encode
      |> pure
    }
    "StandardError" -> {
      use text <- try(cast.as_string(lift))
      io.print_error(text)
      pure(v.unit())
    }
    "StandardOut" -> {
      use text <- try(cast.as_string(lift))
      io.print(text)
      pure(v.unit())
    }
    "WriteFile" -> {
      use input <- try(write_file.decode(lift))
      simplifile.write_bits(at(input.path), input.contents)
      |> result.map_error(simplifile.describe_error)
      |> write_file.encode
      |> pure
    }

    "Eyg" -> {
      use commands <- try(
        cast.as_list_of(lift, cast.as_list_of(_, cast.as_string)),
      )
      run_all("eyg", commands, max_jobs, command_timeout)
      |> list.map(fn(done) {
        let #(ok, stdout, stderr) = done
        record([
          #("ok", v.bool(ok)),
          #("stdout", v.String(text(stdout))),
          #("stderr", v.String(text(stderr))),
        ])
      })
      |> v.LinkedList
      |> pure
    }
    "Stat" -> {
      use path <- try(cast.as_string(lift))
      pure(stat(at(path)))
    }
    "Listen" -> {
      use address <- try(cast.field("host", cast.as_string, lift))
      use port <- try(cast.field("port", cast.as_integer, lift))
      case server.listen(address, port, host.inbox) {
        Ok(port) -> pure(v.ok(v.Integer(port)))
        Error(reason) -> pure(v.error(v.String(reason)))
      }
    }
    "Accept" -> {
      let pending = process.receive_forever(host.inbox)
      let host = Host(..host, current: Some(pending))
      Ok(#(http.request_to_eyg(pending.request), host))
    }
    "Respond" -> {
      use response <- try(http.response_to_gleam(lift))
      case host.current {
        Some(server.Pending(reply:, ..)) -> process.send(reply, response)
        None -> Nil
      }
      Ok(#(v.unit(), Host(..host, current: None)))
    }
    _ -> Error(break.UnhandledEffect(label, lift))
  }
}

fn record(fields) {
  v.Record(dict.from_list(fields))
}

fn text(bytes: BitArray) -> String {
  bit_array.to_string(bytes)
  |> result.unwrap("`eyg` printed something that is not UTF-8.")
  |> string.trim
}

fn slice(bytes: BitArray, offset: Int, limit: Int) -> BitArray {
  let left = int.max(0, bit_array.byte_size(bytes) - offset)
  bit_array.slice(bytes, offset, int.min(limit, left))
  |> result.unwrap(<<>>)
}

// Links are listed as files, so that walking a tree cannot go round in circles.
fn list_directory(path: String) -> read_directory.Output {
  simplifile.read_directory(path)
  |> result.map(
    list.filter_map(_, fn(name) {
      use info <- result.map(simplifile.link_info(filepath.join(path, name)))
      case simplifile.file_info_type(info) {
        simplifile.Directory -> #(name, read_directory.Directory)
        _ -> #(name, read_directory.File(info.size))
      }
    }),
  )
  |> result.map_error(simplifile.describe_error)
}

fn stat(path: String) -> state.Value(m) {
  case simplifile.file_info(path) {
    Ok(info) -> {
      let type_ = case simplifile.file_info_type(info) {
        simplifile.Directory -> "Directory"
        simplifile.File -> "File"
        _ -> "Other"
      }
      v.ok(
        record([
          #("type", v.Tagged(type_, v.unit())),
          #("size", v.Integer(info.size)),
          #("modified", v.Integer(info.mtime_seconds)),
        ]),
      )
    }
    Error(reason) -> v.error(v.String(simplifile.describe_error(reason)))
  }
}

fn describe(reason: httpc.HttpError) -> String {
  case reason {
    httpc.InvalidUtf8Response -> "the response is not UTF-8"
    httpc.ResponseTimeout -> "the server took too long to answer"
    httpc.FailedToConnect(..) -> "could not connect"
  }
}
