//// A web server that hands requests out one at a time, so that a sequential
//// EYG program can answer them with `Accept` and `Respond`.

import gleam/bytes_tree
import gleam/erlang/process.{type Subject}
import gleam/http/request.{type Request}
import gleam/http/response.{type Response}
import gleam/int
import gleam/result
import gleam/string
import mist

/// How long a browser waits for the program, which may still be loading.
const patience = 120_000

pub type Pending {
  Pending(request: Request(BitArray), reply: Subject(Response(BitArray)))
}

@external(erlang, "eyg_docs_ffi", "probe")
fn probe(port: Int) -> Result(Nil, String)

/// Start listening and return the port, which the system picks if given 0.
pub fn listen(
  host: String,
  port: Int,
  inbox: Subject(Pending),
) -> Result(Int, String) {
  use Nil <- result.try(
    probe(port)
    |> result.map_error(fn(reason) {
      "port "
      <> int.to_string(port)
      <> ": "
      <> reason
      <> ", pick another with --port"
    }),
  )
  let bound = process.new_subject()
  let started =
    mist.new(fn(request) { handle(request, inbox) })
    |> mist.bind(host)
    |> mist.port(port)
    |> mist.after_start(fn(port, _scheme, _address) {
      process.send(bound, port)
    })
    |> mist.start
  case started {
    Ok(_) -> process.receive(bound, 5000) |> result.unwrap(port) |> Ok
    Error(reason) -> Error(string.inspect(reason))
  }
}

// The program only needs the request line and headers, so bodies are dropped.
fn handle(request, inbox) {
  let reply = process.new_subject()
  process.send(inbox, Pending(request.set_body(request, <<>>), reply))
  case process.receive(reply, patience) {
    Ok(response) -> response
    Error(Nil) -> response.new(504) |> response.set_body(<<"Timed out">>)
  }
  |> response.map(fn(body) { mist.Bytes(bytes_tree.from_bit_array(body)) })
}
