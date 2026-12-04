# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Uncategorized

- refactor!: rename published packages to the @consensys scope ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- feat(kernel-language-model-service): add makeSampleLanguageModel and makeMockChat ([#1253](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1253))
- chore: replace depcheck with knip ([#1268](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1268))
- fix(kernel-agents): stop logging agent transcripts and REPL state at every step ([#1261](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1261))
- chore(deps): update dependency @metamask/auto-changelog to v7 ([#1243](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1243))
- fix(deps): bump @arethetypeswrong/cli to ^0.18.5 to pull in fflate 0.8.3 ([#1238](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1238))
- feat(service-matcher): rank via languageModelService instead of llm-bridge ([#1215](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1215))
- build(deps): bump the npm_and_yarn group across 1 directory with 7 updates ([#1223](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1223))
- chore: convert and prune lint-disable directives for oxlint ([#1196](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1196))
- test: type-check test files in CI ([#1195](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1195))
- build: bump TypeScript to 7 ([#1194](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1194))
- chore: Replace `eslint` and `prettier` with `oxc` ([#1192](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1192))
- chore: remove baseUrl from tsconfigs ([#1190](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1190))
- build: drop CommonJS and build with tsc instead of ts-bridge ([#1186](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1186))
- fix(deps): update npm dependencies (major) ([#1128](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1128))
- fix(deps): update npm dependencies ([#1112](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1112))
- chore: repoint repository references and fix npm publish permissions ([#1041](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1041))
- chore(ci): delete dead preview workflow, relax coverage and Slack requirements ([#1040](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1040))
- chore: migrate from Vite v7 to v8 (Rolldown/Oxc) ([#919](https://github.com/Consensys-Incorporated/ocap-kernel/pull/919))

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
