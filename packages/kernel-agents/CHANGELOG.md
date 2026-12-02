# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add the REPL strategy as `@ocap/kernel-agents/repl`, replacing `@ocap/kernel-agents-repl`, which is removed ([#1334](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1334))

### Changed

- The built-in capabilities (`math`, `end`, `examples`) are now pattern-guarded discoverable exos authored with the `described*()` combinators, so their argument shapes are enforced by the exo's interface guard at invocation rather than only described in the prompt ([#959](https://github.com/Consensys-Incorporated/ocap-kernel/pull/959))

### Removed

- **BREAKING:** Remove the `capability()` authoring helper from `@ocap/kernel-agents/capabilities/capability`. Author capabilities as pattern-guarded discoverable exos (via the `described*()` combinators in `@consensys/kernel-utils`) and convert them with `discover`, so the exo's interface guard is the sole argument enforcer ([#960](https://github.com/Consensys-Incorporated/ocap-kernel/pull/960))

### Fixed

- `agent.task` no longer reads `Date.now()` for its default seed, which throws inside a vat. The default is now the task's index; a caller wanting unpredictable REPL delimiters passes `seed` ([#1254](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1254))
- The chat agent sends a copy of its message history to `chat`, so a chat that hardens its arguments, as one across a kernel boundary does, no longer freezes the history the agent must keep appending to ([#1254](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1254))
- The example `getMoonPhase` capability no longer calls `Math.random()`, which throws inside a vat; successive calls cycle through the phases ([#1254](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1254))

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/
