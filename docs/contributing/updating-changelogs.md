# Updating changelogs

Each package in this repo has a file named `CHANGELOG.md` which is used to
record consumer-facing changes that have been published over time. All
changelogs follow the ["Keep a Changelog"](https://keepachangelog.com/)
specification (enforced by `@metamask/auto-changelog`).

If a PR introduces a consumer-facing change to one or more packages, their changelogs must
be updated. This is enforced by CI. When updating changelogs, keep the following in mind:

- A changelog is not a git history; it is a summary of consumer-facing changes introduced by
  a particular release.
  - Consider each PR from the perspective of a consumer of an individual package. Changelog
    entries may differ between packages.
  - For example, if you're introducing feature X to package A, and it contains an incidental
    change Y to package B, the package changelogs should reflect this.
  - Describe entries in natural language; do not simply reuse the commit message.
- Unless you're cutting a new release, place new entries under the "Unreleased" section.
- Place changes into categories. Consult the ["Keep a Changelog"](https://keepachangelog.com/en/1.1.0/#how) specification for the list.
- Use a list nested under a changelog entry to enumerate more details about a change if need be.
- Include links (e.g. `[#123](https://github.com/Consensys-Incorporated/ocap-kernel/pull/123)`) to every pull request an entry covers.
- Combine like changes from multiple pull requests into a single changelog entry if necessary.
- Split disparate changes from the same pull request into multiple entries if necessary.

## Keep Unreleased a diff, not a log

The Unreleased section says how the next release differs from the last one. Its reader
is a consumer upgrading, who does not care how the change was reached. Before adding an
entry, read the package's Unreleased section:

- If your PR changes, renames, or reverts something that exists only in Unreleased, edit
  or delete that entry instead of adding one, and add your PR's link to it. "Add `X`" then
  "Rename `X` to `Y`" is one entry, "Add `Y`", citing both PRs. A change and its revert
  leave nothing.
- Breaking and fixed are relative to the last release. Changing an API that was never
  released breaks no one, and fixing a feature that was never released is part of adding
  it: put the fix's link on the entry that adds the feature. For example, `#942` logged
  "**BREAKING:** `MakeAllowedGlobals` now takes a `{ logger }` options bag" for a type
  `#941` had just added, and `#1335`'s fixes to the unreleased `IOListener` were logged as
  three Fixed entries.
- If your change makes an earlier entry obsolete, or a broader one subsumes it, merge them.
- Group minor fixes by area into one entry, with a sub-bullet per symptom a consumer could
  have hit, e.g. "Fix conditions that killed the run loop". Twenty entries that each end
  in "runs in a crank of its own" tell a consumer less than one that lists the calls.
- A dependency bumped by several PRs gets one entry, from the released range to the
  current one, citing each PR.
- A package that has never been released has one entry, "Initial release", citing the PRs
  that shaped it.

### Consumer-visible

An entry describes something a consumer can observe: the package's exports
(`src/index.ts` and the `exports` field of `package.json`), runtime behavior, config and
RPC formats, compatibility with persisted state, and dependency and engine requirements.
Check that a name is exported before writing it into an entry.

Omit internal classes and types consumers cannot reach, refactors, tests, tooling, and how
a fix works; the PR body is the place for those.

### Breaking changes

- One `**BREAKING:**` entry per change, first in its category, saying what a consumer has
  to do: rename a call, drop a config key, clear a store.
- A change that makes existing persisted state unusable is breaking, even when no API
  changed.

### Cutting a release

Compare the Unreleased section with `git diff <last-tag> -- packages/<name>/src
packages/<name>/package.json`, and apply the rules above to whatever the section still
logs rather than describes.

If your PR does not contain any consumer-facing changes, add the label `no-changelog`, and the
changelog validation CI job will be skipped.
