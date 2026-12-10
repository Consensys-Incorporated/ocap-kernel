# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `languageModelService.listModels()`, backed by a `listModels` option to `makeKernelLanguageModelService`
- `makeLanguageModelSwitch()` gives a backend that asks whichever backend was set last, so the service registered at a kernel's start can change while it runs
- `makeOpenV1Backend({ fetch, baseUrl, apiKey, model })` asks an Open /v1 server, and asks for `model` when a request names `DEFAULT_MODEL` (`'default'`); `withModel` does that substitution for any backend
- `languageModelService.chatStream(params)` hands a vat a `ChatStreamReader`, an async iterator whose `next()` answers with every chunk since the last. The reader is released once the vat has drained it, taken its error, or returned it; returning it, or the subcluster going, aborts the upstream request. A backend supplies it as `chatStream` in `makeKernelLanguageModelService`'s options ([#1384](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1384))
- `makeChatStreamClient(lmsRef, defaultModel)` reads `chatStream` from a vat: `stream(params)` yields each chunk and `text(params)` each chunk's content. Leaving the loop early stops the request ([#1385](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1385))
- The open-v1 service's streaming `chat` takes `{ signal }`, which it passes to `fetch` ([#1384](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1384))
- `makeMockOpenV1Fetch` serves SSE to a request with `stream: true`, and takes a response as its chunks ([#1380](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1380))

### Changed

- **BREAKING:** `makeKernelLanguageModelService` returns a `{ name, factory }` registration for `Kernel.make`'s `kernelServices`, instead of a `{ name, service }` pair for `registerKernelServiceObject`; each subcluster naming the service gets an instance of its own ([#1383](https://github.com/Consensys-Incorporated/ocap-kernel/pull/1383))

## [0.1.0]

### Added

- Initial release

[Unreleased]: https://github.com/Consensys-Incorporated/ocap-kernel/compare/@consensys/kernel-language-model-service@0.1.0...HEAD
[0.1.0]: https://github.com/Consensys-Incorporated/ocap-kernel/releases/tag/@consensys/kernel-language-model-service@0.1.0
