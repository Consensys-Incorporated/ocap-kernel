# `@ocap/remote-agent-demo`

An agent spread over three kernels, linked by ocap URLs:

- **Inference** (K1): a daemon with the language model service. Its inference
  vat hands out the model.
- **Harness** (K2): a daemon with some directories to share. Its harness vat
  runs tasks, in which the model works in those directories as far as each
  task's permissions allow.
- **Console** (K3): where the user directs the agent: the extension's Agent
  tab, or `yarn drive` in a terminal. Its console vat connects to the
  harness, introduces it to the model, and starts tasks.

The harness redeems the model's URL itself, so it reaches the inference
kernel directly, not through the console's.

Each task sets read and write, per shared directory, to `on`, `ask` or
`off`. On `ask` the agent waits for the user to approve or decline.

The harness keeps its tasks across restarts: each one's conversation with
the model, its log, and the approval it waits on. The extension's Agent tab
lists them, and replays the one picked. A task the harness was working on
when it restarted is interrupted: resume it, answer the approval it was
waiting on, or send it feedback.

## Running it

All three kernels connect out to a relay. Run one where all three can reach
it; on one machine:

```sh
yarn build
yarn ocap relay start
```

Each daemon needs its own `OCAP_HOME` when they share a machine.

**Inference**, with a model on an Open /v1 server (a local Ollama by default):

```sh
OCAP_HOME=~/.ocap-inference yarn workspace @ocap/remote-agent-demo \
  serve:inference --model llama3.2
```

**Harness**, with the directories to share:

```sh
OCAP_HOME=~/.ocap-harness yarn workspace @ocap/remote-agent-demo \
  serve:harness --dir ~/notes --dir ~/drafts --dir ~/private
```

Each prints its ocap URL. Run them again to print another; the daemon and
its vat keep running.

**Console**, from the extension: build it, load `packages/extension/dist`
unpacked in Chrome, open its **Agent** tab, and paste both URLs. It
remembers them, and reconnects when it opens. With the relay elsewhere,
build it with that relay:

```sh
OCAP_RELAY=/ip4/<server ip>/tcp/9001/ws/p2p/<relay peer id> \
OCAP_ALLOWED_WS_HOSTS=<server ip> \
yarn workspace @ocap/extension build
```

**Console**, from a terminal:

```sh
OCAP_HOME=~/.ocap-console yarn workspace @ocap/remote-agent-demo drive \
  --harness <harness URL> --model <model URL> \
  --allow ~/notes=on,off --allow ~/drafts=on,ask \
  "Summarize my notes into drafts/summary.md"
```

Pass `--relay <multiaddr>` to each when the relay is elsewhere, and
`--allow-ws-host <host>` where it is reached by plain `ws://` at a public
address. Traffic between kernels is encrypted end to end either way.
