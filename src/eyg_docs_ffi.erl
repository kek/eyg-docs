-module(eyg_docs_ffi).
-export([run_all/4, probe/1]).

%% Run a program once per argument list, at most Max at a time, and return
%% {Ok, Stdout, Stderr} for each in the order given.
run_all(Program, Commands, Max, Timeout) ->
    case os:find_executable(binary_to_list(Program)) of
        false ->
            Reason = <<"The `", Program/binary, "` command was not found on your PATH.">>,
            [{false, <<>>, Reason} || _ <- Commands];
        Path ->
            Jobs = lists:enumerate(Commands),
            Done = drain(Path, Timeout, Jobs, Max, 0, #{}),
            [maps:get(I, Done) || {I, _} <- Jobs]
    end.

drain(_, _, [], _, 0, Done) ->
    Done;
drain(Path, Timeout, [{I, Args} | Jobs], Max, Active, Done) when Active < Max ->
    Parent = self(),
    spawn_link(fun() -> Parent ! {?MODULE, I, run(Path, Args, Timeout)} end),
    drain(Path, Timeout, Jobs, Max, Active + 1, Done);
drain(Path, Timeout, Jobs, Max, Active, Done) ->
    receive
        {?MODULE, I, Result} ->
            drain(Path, Timeout, Jobs, Max, Active - 1, Done#{I => Result})
    end.

%% Ports cannot tell stdout from stderr, so stderr goes through a file.
run(Path, Args, Timeout) ->
    Name = ["eyg-docs-", os:getpid(), "-", integer_to_list(erlang:unique_integer([positive]))],
    Errors = filename:join(tmp_dir(), lists:flatten(Name)),
    Script = "exec \"$@\" 2>\"$0\" </dev/null",
    Port = open_port({spawn_executable, "/bin/sh"},
                     [binary, exit_status, hide, {args, ["-c", Script, Errors, Path | Args]}]),
    {os_pid, Pid} = erlang:port_info(Port, os_pid),
    Deadline = erlang:monotonic_time(millisecond) + Timeout,
    Result = collect(Port, Pid, Deadline, []),
    Stderr = case file:read_file(Errors) of
        {ok, Bytes} -> Bytes;
        {error, _} -> <<>>
    end,
    _ = file:delete(Errors),
    case Result of
        {exit, Status, Out} -> {Status =:= 0, Out, Stderr};
        timeout -> {false, <<>>, <<"`eyg` took too long and was stopped.">>}
    end.

collect(Port, Pid, Deadline, Acc) ->
    Left = max(0, Deadline - erlang:monotonic_time(millisecond)),
    receive
        {Port, {data, Data}} -> collect(Port, Pid, Deadline, [Data | Acc]);
        {Port, {exit_status, Status}} -> {exit, Status, iolist_to_binary(lists:reverse(Acc))}
    after Left ->
        _ = os:cmd("kill -9 " ++ integer_to_list(Pid)),
        timeout
    end.

tmp_dir() ->
    case os:getenv("TMPDIR") of
        false -> "/tmp";
        "" -> "/tmp";
        Dir -> Dir
    end.

%% Find out whether a port can be listened on, as Mist does not pass on why not.
probe(Port) ->
    case gen_tcp:listen(Port, [{ip, {127, 0, 0, 1}}, {reuseaddr, true}]) of
        {ok, Socket} ->
            ok = gen_tcp:close(Socket),
            {ok, nil};
        {error, Reason} ->
            {error, unicode:characters_to_binary(inet:format_error(Reason))}
    end.
