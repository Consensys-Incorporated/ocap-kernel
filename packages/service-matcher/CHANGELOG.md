# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Uncategorized

- refactor!: rename published packages to the @consensys scope ([#1363](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1363))
- chore: make service-discovery-types private ([#1374](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1374))
- chore: replace depcheck with knip ([#1268](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1268))
- chore(deps): update dependency @metamask/auto-changelog to v7 ([#1243](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1243))
- fix(deps): bump @arethetypeswrong/cli to ^0.18.5 to pull in fflate 0.8.3 ([#1238](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1238))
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
- feat: agentmask + service discovery infrastructure ([#952](https://github.com/Consensys-Incorporated/ocap-kernel/pull/952))

### Changed

- **BREAKING:** The matcher vat ranks via the daemon's `languageModelService` kernel service instead of the external `@ocap/llm-bridge` process; ranking is stateless (each `findServices` call carries the full current registry in one chat-completion request) and registrations no longer involve the LLM ([#1215](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1215))
- **BREAKING:** `makeMatcherClusterConfig` requires a `model` option, passed to the matcher vat as its `model` parameter ([#1215](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1215))
- `start-matcher.sh` provisions the daemon's `llm.json` instead of spawning an llm-bridge process ([#1215](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1215))

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/
