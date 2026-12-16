# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `makeMockOpenV1Fetch` serves SSE to a request with `stream: true`, and takes a response as its chunks ([#1380](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1380))
- `languageModelService.chatStream(params)` hands a vat a `ChatStreamReader`, an async iterator whose `next()` answers with every chunk since the last. The reader is released once the vat has drained it, taken its error, or returned it, or has left it alone for `readerIdleTimeoutMs` (a minute by default); all but the first abort the upstream request. A backend supplies it as `chatStream` in `makeKernelLanguageModelService`'s options, with the `host` from `kernel.makeKernelObjectHost`, or registers with `makeKernelLanguageModelServiceRegistration`, which `Kernel.make` gives a host ([#1384](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1384))
- `makeChatStreamClient(lmsRef, defaultModel)` reads `chatStream` from a vat: `stream(params)` yields each chunk and `text(params)` each chunk's content. Leaving the loop early stops the request ([#1385](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1385))
- The open-v1 service's streaming `chat` takes `{ signal }`, which it passes to `fetch` ([#1384](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1384))

### Changed

- Bump `ses` from `^2.3.0` to `^2.4.0` ([#1390](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1390))

## [0.1.0]

### Added

- Initial release

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-language-model-service@0.1.0...HEAD
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@consensys/kernel-language-model-service@0.1.0
