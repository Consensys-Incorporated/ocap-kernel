# `@ocap/kernel-test`

Run tests on the kernel that involve interaction with vats

## Performance profiles

`src/performance/` holds profiles, which `yarn test` skips. They run weekly
in the `performance` workflow with the repository's other `*.perf.test.ts`
files. Run them locally after `yarn build` with:

```sh
yarn workspace @ocap/kernel-test test:perf
```

The full suite takes about 15 minutes and 10 GB of memory. Each profile
writes its results table, with the platform it ran on, to `logs/performance/`
after every step, and prints it at the end. In the weekly `performance` workflow, the first
trial shows those tables in the run summary, and each trial uploads the
directory as a `report-N` artifact.

`kref-scaling.perf.test.ts` times message delivery against a growing number
of live krefs, spread over several holder/minter vat pairs.
`concurrent-load.perf.test.ts` holds a fixed number of live krefs and sends
from many clients at once, each sending its next message when its last is
answered, recording throughput and latency. To run one profile, name it:
`yarn workspace @ocap/kernel-test test:perf concurrent-load`.

`gc-under-load.perf.test.ts` counts what the store keeps after rounds of
messages, each followed by a reap of every vat. It runs four workloads over
a fixed number of live krefs, and fails one that leaves more per message than
[`gc-under-load.thresholds.json`](./src/performance/gc-under-load.thresholds.json)
allows: objects, promises, c-list rows, vatstore rows and KV rows in all. The
thresholds are what the kernel leaks today, so a change that leaks more
fails, and one that leaks less should lower them.

Their settings are in
[`src/performance/constants.ts`](./src/performance/constants.ts), and an
environment variable of the same name overrides any one of them for a run,
for example `KREF_PERF_MAX_EXPONENT=4 yarn workspace @ocap/kernel-test
test:perf kref-scaling`. A malformed value fails the run before it starts.

Past about 3e6 krefs a vat holding them exhausts V8's default 4 GB heap. Vat
state lives in an in-memory map in the vat's worker, so virtual objects do not
avoid this.

## Local language model tests

`test/local/` runs the agent vat against a locally hosted language model
rather than a scripted one, and asserts on what the agent does with real
answers. `yarn test` skips them, and they do not run in CI. With
[Ollama set up](./test/local/SETUP.md), run them after `yarn build` with:

```sh
yarn workspace @ocap/kernel-test test:e2e:local
```

`LMS_PROVIDER=llama-cpp` runs the chat agent against a llama.cpp server
instead, `LMS_MODEL` picks another model, and `LOGGER_IGNORE` (a
comma-separated list of log tags, or `all`) quiets the console. The run
fails at once if the server or model is missing. Model output varies, so an
occasional failure need not mean a bug; see
[TROUBLESHOOTING.md](./test/local/TROUBLESHOOTING.md).

## Contributing

This package is part of a monorepo. Instructions for contributing can be found in the [monorepo README](https://github.com/Consensys-Incorporated/ocap-kernel#readme).
