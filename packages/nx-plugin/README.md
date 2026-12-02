# @cfq/nx-plugin

Nx generators for `@cfq/core` and `@cfq/cdk`. `init` adds the two packages to an Nx project. `dashboard`
writes a starter program for one QuickSight dashboard, and a jest test for it.

## Install

No package of this repository is on a registry, so install the plugin from a checkout, as the
[install page](../../docs/install.md) does for the other packages. Build the repository and the TypeScript tarballs of
`@cfq/core` and `@cfq/cdk`, then add `packages/nx-plugin` to your workspace with a `file:` reference:

```bash
git clone https://github.com/awslabs/constructs-for-quicksight.git
cd constructs-for-quicksight
yarn install
yarn build
yarn workspace @cfq/widgets vendor
yarn workspace @cfq/core package:js
yarn workspace @cfq/cdk package:js
cd /path/to/your/workspace
yarn add -D file:/path/to/constructs-for-quicksight/packages/nx-plugin
```

`yarn build` writes the `lib/` directory that the package ships, and the plugin has no generators to load without it.
The three `yarn workspace` commands are the TypeScript part of
[Build the packages](../../docs/install.md#build-the-packages): they write the two tarballs that `init` points the
dependencies at when you give it the checkout (see [init](#init)).
To install the plugin from a tarball instead, pack the package with `npm pack` and add the file that it writes:

```bash
npm pack /path/to/constructs-for-quicksight/packages/nx-plugin --pack-destination /path/to/tarballs
yarn add -D file:/path/to/tarballs/cfq-nx-plugin-<version>.tgz
```

No release attaches `cfq-nx-plugin-<version>.tgz` yet, so there is no Release asset to install the plugin from.

Do not install it with `nx add @cfq/nx-plugin`: nothing publishes that name yet, so `nx add` would resolve it on the
public registry and fetch a package someone else owns.

## Usage

Run `init` once for a project, then `dashboard` as often as you need. `init` has to be told where the packages come
from. Give it the checkout that you installed the plugin from, so that the packages and the plugin come from the same
source:

```bash
nx g @cfq/nx-plugin:init --project=<app> --checkout=/path/to/constructs-for-quicksight
nx g @cfq/nx-plugin:dashboard <name> --project=<app>
```

### init

`init` adds `@cfq/core`, and `@cfq/cdk` unless you turn it off, to the dependencies of the project. With `version` the
value of each entry is the URL of the npm tarball attached to the GitHub Release of that version, in the form the
install page uses:

```text
https://github.com/awslabs/constructs-for-quicksight/releases/download/v<version>/cfq-core-<version>.tgz
https://github.com/awslabs/constructs-for-quicksight/releases/download/v<version>/cfq-cdk-<version>.tgz
```

With `checkout` the value is `file:` and the path of the tarball that the checkout built, the file that
`yarn workspace @cfq/core package:js` and `yarn workspace @cfq/cdk package:js` write:

```text
file:<checkout>/packages/core/dist/js/core@<version>.jsii.tgz
file:<checkout>/packages/cdk/dist/js/cdk@<version>.jsii.tgz
```

Use `checkout` when you installed the plugin from a checkout, as the install section does. A checkout of the default
branch is ahead of the last release, so the assets of the release that has its version are not the packages it was built
with: a Release URL would pin an older `@cfq/core` than the one that the dashboard template and the peer ranges of the
plugin follow, and, once the version has been raised, a release that does not exist yet. For that reason `init` has no
default source: a run with neither `version` nor `checkout` is refused, and the message names `checkout` as the way
forward. The version of the plugin is not used as a default, because it names the right release only when the plugin
came from that release, and no release attaches the plugin tarball yet. `version` pins a release that you have chosen.
`init` refuses a `checkout` that is not an absolute path, one that is not a checkout of this repository, and one whose
tarballs are not built. It also refuses one whose dashboard templates, `files/construct` and `files/test`, are not the plugin's own,
because the packages of another commit may not fit the dashboards that `dashboard` writes: install the plugin from that
checkout, at its current commit, and run `init` again. `checkout` and `version` cannot be given together. The entries
name files on your machine, so they suit a local trial and not a `package.json` that others check out.

The entries go into the `package.json` of the project when your package manager installs that file, which it does for
a workspace member. Each package manager reads its members from one place: npm, yarn and bun from the `workspaces`
field of the workspace `package.json`, and pnpm from the `packages` list of `pnpm-workspace.yaml`. The generator reads
only the place that belongs to your package manager, so a `workspaces` field that a pnpm workspace still has, or a
`pnpm-workspace.yaml` that an npm or yarn workspace still has, covers no project. It takes the package manager from the
`cli.packageManager` setting of `nx.json` when the file has one, because Nx runs the install that follows with that
package manager. Without the setting it tells the package manager from the lockfile that the workspace holds, and the
first of `bun.lock`, `bun.lockb`, `yarn.lock`, `pnpm-lock.yaml`, `pnpm-lock.yml` and `package-lock.json` that exists
decides; a workspace with no lockfile counts as pnpm when it has a `pnpm-workspace.yaml`, and as npm otherwise. In every
other case the entries go into the `package.json` of the
workspace, including when the project has none of its own, because an install at the workspace root does not read a
nested `package.json` that no workspace entry covers. The generator logs one line that names the file it used and why.
What happens to an `@cfq/core` or `@cfq/cdk` entry that the file already has depends on the section that holds it:

- `dependencies`: the entry is set to the URL.
- `devDependencies`: the entry is set to the URL, where it is, and nothing moves to `dependencies`.
- `peerDependencies`: the entry is left as it is, no second entry is added under `dependencies`, and the generator
  logs a warning that names the package and the section.
- `optionalDependencies`: the same as `peerDependencies`.

A package that more than one section holds is set in `dependencies` if that has it, else in `devDependencies`, and
the entries in the other sections are left as they are. When only `peerDependencies` and `optionalDependencies` hold
it, the one warning names both sections. When `package.json` changed, the generator then runs your package manager's
install.

| Option     | Default        | What it does                                                                                                                            |
| ---------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `project`  | none, required | The Nx project to add the packages to.                                                                                                  |
| `withCdk`  | `true`         | Also add `@cfq/cdk`.                                                                                                                    |
| `version`  | none           | The release to pin, as its tag spells it without the `v`, such as `1.0.0` or `1.1.0-rc.1`. Required unless `checkout` is given.         |
| `checkout` | none           | The absolute path of a checkout whose tarballs are built. The entries are `file:` entries for them. Required unless `version` is given. |

Running `init` again with the same options changes nothing and starts no install. Running it with another `version`, or
another `checkout`, moves the entries it set to that release or checkout. With `withCdk` off, an `@cfq/cdk` entry that
the file `init` writes already has is left as it is, because that option says not to manage the package. When that entry
is not on the release of the run, the generator logs one warning that names its spec, its section, its file and the
release of the run, so that `@cfq/core` and `@cfq/cdk` do not end on different releases without a sign of it. Run `init`
again with `withCdk` on, or edit the entry, to put them on one release. A run with `withCdk` on sets an entry in
`dependencies` or `devDependencies` and leaves one in `peerDependencies` or `optionalDependencies` as it is, so the
warning for such an entry says to edit it and does not suggest a rerun.

When the file that `init` writes is a project's own `package.json` and lists no `@cfq/cdk`, the project takes
`@cfq/cdk` from the workspace `package.json`. An earlier run may have written it there, before the project became a
workspace member, together with an `@cfq/core` that the project's own file now overrides. If the workspace file lists
`@cfq/cdk`, the generator reads its `@cfq/core` and `@cfq/cdk` entries in `dependencies` and `devDependencies`, and logs
one warning that names the ones that are not on the release of the run, so that the program does not load two releases
of `@cfq/core`. `init` writes one file per run and does not write that one, so this warning does not say to run it
again: edit those entries to match the release of the run, or remove them. The other sections are not read, because
`init` never wrote an entry into them. A project `package.json` that no workspace entry covers is not read at all,
because no install reads it.

`init` does not add or change peer dependencies. `@cfq/core` and `@cfq/cdk` expect `constructs` `^10.5.0`, and
`@cfq/cdk` also expects `aws-cdk-lib` `^2.278.0`. These ranges are the ones that the two packages declare in the source
the plugin was built from, and each peer warning says so; a release that you pin with `version` may declare other
ranges. When neither the package.json that received the dependencies nor the workspace package.json lists one of them,
the generator logs a warning that names it. It also checks the entries that are there, in the nearest file: the
package.json that received the dependencies when it lists the peer in any section, and the workspace package.json when
it does not, because a project takes its own entry before the workspace's. The check compares the lowest version that a
spec allows with the lowest version of the range, so it is a floor check: `2.170.0` and `^2.170.0` are both below
`^2.278.0` and draw a warning that names the spec, and a spec above the range, such as `^3.0.0`, draws none. It reads an
exact version and the `^`, `~` and `>=` forms. The package managers differ on which entry of one file they install when
it lists a package in more than one section (npm takes the `devDependencies` spec of a project over its `dependencies`
spec), so the generator judges every entry of that file: each one below the floor draws its own warning, and an entry
that meets the floor does not clear the others. A spec it cannot read, such as a URL, a tag, a `workspace:` spec or a
value that is not a string, draws a warning that it could not compare that spec with the range, unless another entry of
the same file meets the floor.

### dashboard

`dashboard` writes two files for the dashboard `<name>`, such as `sales-overview`:

- `<name>.ts` is the program of the [quickstart](../../docs/quickstart.md): a data source, a data set with a DataPrep
  chain, and one dashboard with a KPI, followed by `app.synth()`. The name, in its class form and its file form,
  goes into the construct ids, the resource ids and the titles. Edit the table, the columns and the visual, and
  replace the placeholder account `123456789012`.
- `<name>.test.ts` loads the program with `CFQ_OUTDIR` set to a scratch directory and reads the assembly back: it
  checks that the synthesis finished with the three resources in dependency order and printed no rule warning.

| Option      | Default          | What it does                                                                                                                       |
| ----------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `name`      | none, required   | The dashboard name, the first argument. Words of letters and digits joined by hyphens, underscores or spaces, up to 40 characters. |
| `project`   | none, required   | The Nx project that receives the files.                                                                                            |
| `directory` | `src/dashboards` | The directory for the files, relative to the project root.                                                                         |
| `withTest`  | `true`           | Also write `<name>.test.ts`.                                                                                                       |

The generator never overwrites a file. It refuses a name or a directory whose file already exists, and writes
nothing in that case. It also refuses a name that the project already uses for a dashboard, in any directory. To find
one, it reads the `.ts` files under the project root, leaving out `node_modules`, `.git`, declaration files and files
over 1,000,000 bytes. In each it looks for a declaration in the form the generator writes,
`new Dashboard(app, '<ClassName>', { resourceId: '<file-name>', ...`. It refuses when `<ClassName>` is the name in its
class form, or `<file-name>` is the name in its file form, and the refusal names the file it found. That keeps apart
the ids of the dashboards that the generator writes. It does not recognize a dashboard written in another form, such
as `new cfq.Dashboard(...)` or one with `resourceId` after other properties.

Run the program with the `cfq` command, as the [CLI README](../cli/README.md) describes:

```bash
cfq synth src/dashboards/<name>.ts
```

The test needs `jest` and its types in the project, and `@cfq/core` from `init`.

## Supported Nx versions

The plugin depends on `@nx/devkit` 24.1.0, and `@nx/devkit` 24.1.0 accepts Nx versions in the range
`>= 23 <= 25 || ^24.0.0-0` as its `nx` peer. That range is the supported set: Nx 23, 24 and 25. The plugin does not
depend on `nx` itself. The workspace that runs the generators provides it, and this package installs `nx` only to run
its own tests.
