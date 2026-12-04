# Releasing

Releases follow the [MetaMask/core release process](https://github.com/MetaMask/core/blob/d6ce6e1c917b1a05356df365281a5db83f500210/docs/processes/releasing.md),
with the differences below.

## Creating the release branch

Start from an up-to-date `main` with a clean working tree. The tool commits everything in
the tree into its `Initialize Release` commit.

```sh
yarn create-release-branch --formatter oxfmt --interactive
```

- `--formatter oxfmt` is required. The tool formats changelogs with Prettier by default,
  and this repo does not install Prettier.
- `--interactive` picks versions in a browser UI. Without it, the tool opens the release
  spec in `$EDITOR`, or `code --wait` if `EDITOR` is unset. It runs the editor through a
  shell without quoting, so the editor's resolved path must not contain spaces, and a
  `code` that resolves inside `/Applications/Visual Studio Code.app` fails.
- After a failed run, add `--reset` to discard the cached release spec.

## Fixing changelog links

The tool does not apply the package-rename settings in each package's `changelog:update`
script, and rewrites links to releases published under the `@metamask/` scope to
`@consensys/` tags that do not exist. Restore them:

```sh
yarn workspaces foreach --all --no-private run changelog:validate --fix
```

## Editing changelogs

The tool appends each released package's commits to its new release section under
`### Uncategorized`, as raw commit titles. Rewrite them following
[Cutting a release](./updating-changelogs.md#cutting-a-release), then run
`yarn changelog:validate`.

## Install scripts

`yarn install` runs on the release branch after the version bump. `@lavamoat/allow-scripts`
pins its allowlist entries to exact versions, so an install script in a workspace package
that the root depends on fails that install whenever the package's version changes. Run
install scripts from the root `postinstall` instead.

## Merging

Squash-merge the release PR with a commit message that starts with `Release <version>`,
e.g. the PR title `Release 8.0.0`. On `main`, publishing runs only for a commit whose
message starts that way.
