# Install

Each release is a GitHub Release of the tag with every language's build artifacts attached. The
release workflow publishes to no package registry (see [RELEASE.md](../RELEASE.md)), and the
package names for Java, .NET and Go are placeholders until a registry release is decided. You
install any language from the Release assets, pinned by the release tag, or build the packages from
a checkout and install the local artifacts. This page lists the identifier of every package and the
steps for each route.

## Requirements

| What                   | Version                                                                                                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node                   | 22.13 or later (`engines.node` in the root and the six packages under `packages/`; `.nvmrc` pins 22)                                                                         |
| yarn                   | 1 (classic), to build from a checkout                                                                                                                                        |
| `constructs`           | `^10.5.0` in a checkout, a peer dependency of `@cfq/core`, `@cfq/cdk` and `@cfq/cli`, and `^10.0.0` in the Release `v1.0.0`, a peer dependency of `@cfq/core` and `@cfq/cdk` |
| `aws-cdk-lib`          | `^2.278.0` in a checkout, a peer dependency of `@cfq/cdk`, and `^2.156.0` in the Release `v1.0.0`, a peer dependency of `@cfq/cdk`                                           |
| Python, Java, .NET, Go | The toolchains of the languages you build bindings for; `yarn pacmak` needs all four                                                                                         |

The jsii runtime of every non-TypeScript language starts a Node process, so Node must be on `PATH`
when a Python, Java, .NET or Go program runs.

## Package identifiers

`@cfq/core` and `@cfq/cdk` are compiled with jsii and built for five languages. Both are at
version 1.0.0 with stability `stable`. `@cfq/cdk` depends on `@cfq/core` and bundles
`@cfq/widgets`, so you install the widgets package only if you use it on its own.

| Language   | `@cfq/core`                                               | `@cfq/cdk`                                               |
| ---------- | --------------------------------------------------------- | -------------------------------------------------------- |
| TypeScript | `@cfq/core`                                               | `@cfq/cdk`                                               |
| Python     | distribution `cfq-core`, module `cfq_core`                | distribution `cfq-cdk`, module `cfq_cdk`                 |
| Java       | `software.amazon.constructsforquicksight:cfq-core`        | `software.amazon.constructsforquicksight:cfq-cdk`        |
| .NET       | `Cfq.Core`, namespace `Cfq.Core`                          | `Cfq.Cdk`, namespace `Cfq.Cdk`                           |
| Go         | `github.com/awslabs/constructs-for-quicksight-go/cfqcore` | `github.com/awslabs/constructs-for-quicksight-go/cfqcdk` |

The Java packages are `software.amazon.constructsforquicksight.core` and
`software.amazon.constructsforquicksight.cdk`. The Go module path uses the `awslabs` GitHub organization. The plain TypeScript packages are
`@cfq/cli` (the `cfq` binary), `@cfq/mcp` (the `cfq-mcp` binary) and `@cfq/widgets`.

## Install from a GitHub Release

Every asset of a release has a URL under the tag of that release:
`https://github.com/awslabs/constructs-for-quicksight/releases/download/v<version>/<asset name>`.
The tag in the URL is the version pin, and the assets and the tag of a Release that GitHub reports
as immutable cannot change.

Download the assets of the release you want from
`https://github.com/awslabs/constructs-for-quicksight/releases/tag/v<version>` and check them
against the `SHA256SUMS` file attached beside them: `sha256sum -c --ignore-missing SHA256SUMS`, run
in the directory that holds the files you downloaded. In the commands below, `<release>` is
`https://github.com/awslabs/constructs-for-quicksight/releases/download/v<version>` and `1.0.0`
stands for the version you downloaded.

Release immutability applies only to the Releases that were published after the setting was
switched on, so confirm that GitHub reports the Release you install from as immutable:

<!-- doctest: illustrative reason="calls the GitHub API" -->

```bash
gh api repos/awslabs/constructs-for-quicksight/releases/tags/v1.0.0 --jq .immutable
```

The command prints `true` for a Release that is immutable, which the Release page shows as an
Immutable label below its title. Without the GitHub CLI, the public API answers the same question
with no login, and Node (22.13 or later, as above) reads the answer as JSON whatever way the API
lays it out:

<!-- doctest: illustrative reason="calls the GitHub API" -->

```bash
node -e 'fetch(process.argv[1]).then((response) => { if (!response.ok) throw new Error("GitHub answered " + response.status); return response.json(); }).then((release) => console.log(release.immutable))' https://api.github.com/repos/awslabs/constructs-for-quicksight/releases/tags/v1.0.0
```

That command prints `true` for a Release that is immutable, too, and stops with an error that names
the HTTP status when GitHub answers with anything but success. Only `true` confirms it: `false`
means the Release can still be changed, so its tag and its `SHA256SUMS` pin nothing, and
`undefined`, an error or no output confirms nothing. Do not install from a Release until you have
read `true`.

### TypeScript

Name both tarballs in one command: `@cfq/cdk` has `@cfq/core` as a peer dependency, and npm would
otherwise try to fetch that name from the registry.

<!-- doctest: illustrative reason="downloads the Release tarballs from GitHub" -->

```bash
npm install \
  <release>/cfq-core-1.0.0.tgz \
  <release>/cfq-cdk-1.0.0.tgz \
  constructs aws-cdk-lib
```

### Python

This project publishes nothing to PyPI, so no one here controls the names `cfq-core`, `cfq-cdk` and
`cfq-sqlalchemy` there. A lookup by name, whether `pip install cfq-core` or a dependency that pip
resolves by name, fetches whatever another party has registered under that name. `cfq-cdk` and
`cfq-sqlalchemy` both depend on `cfq-core` by name, so the requirements file below lists the core
wheel beside the others, and pip meets that dependency from the Release and not from an index. Each
wheel is also pinned to the digest that `SHA256SUMS` lists for it: pip checks the downloaded file
against a `#sha256=` fragment on its URL and refuses a file that does not match.

The file names of the Python wheels and sdists carry the PEP 440 spelling of the version. For a
pre-release tag such as `v1.1.0-rc.1` that is `1.1.0rc1`, as in `cfq_core-1.1.0rc1-py3-none-any.whl`
and `cfq_core-1.1.0rc1.tar.gz`, while the files of the other languages keep the spelling of the tag.
Set `tag` to the tag you install and `version` to that spelling of its version; `release` is then
the `<release>` of the other commands. The commands read the digest of each wheel from the
`SHA256SUMS` file of the same Release, by the file name of the wheel, and write a requirements file
with one pinned line for each wheel:

<!-- doctest: illustrative reason="downloads SHA256SUMS from the GitHub Release" -->

```bash
tag=v1.0.0
version=1.0.0
release=https://github.com/awslabs/constructs-for-quicksight/releases/download/${tag}
curl -fsSLO "${release}/SHA256SUMS"
wheel_sha() { awk -v file="$1" '$2 == file { print $1 }' SHA256SUMS; }
core_sha="$(wheel_sha "cfq_core-${version}-py3-none-any.whl")"
cdk_sha="$(wheel_sha "cfq_cdk-${version}-py3-none-any.whl")"
sqlalchemy_sha="$(wheel_sha "cfq_sqlalchemy-${version}-py3-none-any.whl")"
cat > requirements-cfq-${version}.txt.new <<EOF && mv requirements-cfq-${version}.txt.new requirements-cfq-${version}.txt
cfq-core @ ${release}/cfq_core-${version}-py3-none-any.whl#sha256=${core_sha:?}
cfq-cdk @ ${release}/cfq_cdk-${version}-py3-none-any.whl#sha256=${cdk_sha:?}
cfq-sqlalchemy @ ${release}/cfq_sqlalchemy-${version}-py3-none-any.whl#sha256=${sqlalchemy_sha:?}
EOF
```

A wheel that has no line in `SHA256SUMS` leaves its variable empty, as every wheel does when
`version` is spelled as the tag spells a pre-release (`1.1.0-rc.1`). The `${...:?}` then makes the
command that writes the file fail and name the variable, and the `mv` after it does not run, so a
`requirements-cfq-${version}.txt` that you kept from an earlier run for that version stays as it
was. An empty `requirements-cfq-${version}.txt.new` is all that such a run leaves.

The file lists the three wheels. Delete the line of a wheel you do not use, and keep the `cfq-core`
line whichever lines you delete, because the other two depend on it by name. A line that names one
of the three without a URL, such as `cfq-core==1.0.0` from earlier instructions, is a lookup by
name: delete it, because pip would look the name up on an index. The SQLAlchemy adapter
`cfq-sqlalchemy` is for use with `cfq-core` and, when you use it, `cfq-cdk`. Its wheel carries the
version of the Release, as the other wheels do: the release workflow stops unless the version of the
adapter is the one of the tag. Install the file of that `version` into a new virtual environment,
in the shell where you set it. The block deletes the directory `.venv` and builds it again, so it
removes what `.venv` holds now, and it stops while `.venv` is the virtual environment that is
active in the shell: run `deactivate` first.

<!-- doctest: illustrative reason="installs the Release wheels from GitHub" -->

```bash
if test -s requirements-cfq-${version}.txt; then
  if test "${VIRTUAL_ENV:-}" -ef .venv; then
    echo ".venv is the active environment, and this block deletes it: run deactivate first" >&2
    false
  else
    python3 -m venv --clear .venv
    .venv/bin/pip install -r requirements-cfq-${version}.txt
  fi
else
  echo "requirements-cfq-${version}.txt is missing or empty" >&2
  false
fi
```

The block stops, with a message on stderr and a status that is not 0, when the file of that
`version` is missing or empty, because pip installs nothing from an empty file and exits 0, and it
does so before it touches `.venv`, so a `.venv` that is there stays as it was. A script that runs
the block under `set -e` stops there as well. The file is named by the version, so
the install reads the file of that version only: the file of an earlier version is never installed
in its place, and when the block above failed and no file of that version was kept, the install
stops. The digest in each `#sha256=` fragment comes from the `SHA256SUMS` of the same Release that
serves the wheel, so the fragment shows that the wheel and the `SHA256SUMS` of the Release agree; it
is not a pin to bytes that you checked yourself. Keep `requirements-cfq-${version}.txt` with its
digests, and install from it later and in CI, so that those installs are held to the bytes it names
and not to whatever the Release serves then.

`--clear` empties `.venv` when it exists, and the install needs that: pip keeps a package of the
same version that the environment already holds. It downloads the wheel and checks its digest, and
then installs nothing, so a `cfq-core`, `cfq-cdk` or `cfq-sqlalchemy` of that version that an
earlier install put there stays, and what runs is not the wheel that the digest names. An
environment that has ever installed one of these names by name is rebuilt, not reused.

To check the files before they are installed instead, download the wheels you use and
`SHA256SUMS`, run `sha256sum -c --ignore-missing SHA256SUMS` beside them, and give `pip install`
the paths of the local wheels, the core wheel among them. Install them into an environment that
`python3 -m venv --clear .venv` made: pip skips a local wheel when the environment already holds the
same version, and then the wheel you checked is not the one that is installed.

### Java

Add the jar and pom to your local Maven repository, then depend on the coordinates as in the
Java section below (`software.amazon.constructsforquicksight:cfq-core`, and `cfq-cdk` for the CDK
constructs):

<!-- doctest: illustrative reason="needs Maven and the downloaded jar and pom files" -->

```bash
mvn install:install-file -Dfile=cfq-core-1.0.0.jar -DpomFile=cfq-core-1.0.0.pom
mvn install:install-file -Dfile=cfq-cdk-1.0.0.jar -DpomFile=cfq-cdk-1.0.0.pom
```

### .NET

NuGet searches every configured source for a package unless a mapping says otherwise, and
`Cfq.Cdk` depends on `Cfq.Core` by name. A directory of downloaded `.nupkg` files added beside
nuget.org would therefore leave it open which source serves a name, and a package of the same name
that someone else publishes on nuget.org could be installed in place of the file you checked
against `SHA256SUMS`. Put the downloaded files in one directory and save a `nuget.config` beside
your project that reads `Cfq.*` packages from that directory only and every other package from
nuget.org:

```xml
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
    <add key="cfq-release" value="/path/to/downloaded/nupkg" />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="nuget.org">
      <package pattern="*" />
    </packageSource>
    <packageSource key="cfq-release">
      <package pattern="Cfq.*" />
    </packageSource>
  </packageSourceMapping>
</configuration>
```

Package source mapping needs the .NET SDK 6.0.100 or later (NuGet 6.0); older tooling ignores it.
NuGet takes a package that is already in the global packages folder without a look-up in any
source, so if you restored these names before you saved the file, delete the folders `cfq.core` and
`cfq.cdk` (NuGet writes a package id in lower case) from the folder that
`dotnet nuget locals global-packages --list` prints, and restore again. That removes those two
packages and leaves every other package of the folder as it is.

Then reference the packages in your project file (`Cfq.Cdk` only if you use the CDK constructs),
and do not add them with `dotnet add package` (`dotnet package add` in the .NET 10 SDK), which
sends the package names to every configured source, nuget.org included, whatever the mapping says:

```xml
<PackageReference Include="Cfq.Core" Version="1.0.0" />
<PackageReference Include="Cfq.Cdk" Version="1.0.0" />
```

### Go

Extract the Go archive of the Release and point the module at it with a `replace` directive:

<!-- doctest: illustrative reason="needs a Go module and the extracted Release archive" -->

```bash
go mod edit -replace github.com/awslabs/constructs-for-quicksight-go/cfqcore=/path/to/extracted/cfqcore
go mod tidy
```

`@cfq/cdk` follows the same pattern with `cfqcdk`.

## Build the packages

Building from a checkout is the second route. From the repository root:

<!-- doctest: illustrative reason="runs from the repository root and installs dependencies from the network" -->

```bash
yarn install
yarn build
```

`yarn build` compiles both jsii libraries and the plain TypeScript packages. The `@cfq/cdk`
artifacts bundle `@cfq/widgets`, whose vendored assets only the `vendor` step writes, so run it
before packaging:

<!-- doctest: illustrative reason="runs from the repository root and needs the Python, Java, .NET and Go toolchains" -->

```bash
yarn workspace @cfq/widgets vendor
yarn pacmak
```

`yarn pacmak` runs `jsii-pacmak` for `packages/core` and `packages/cdk` for every language, so it
needs the Python, Java, .NET and Go toolchains locally. `yarn release:build` runs the build, the
vendor step, `yarn pacmak` and the release checks in one command.

If you only need the TypeScript tarballs, package just that target (this needs none of the other
toolchains):

<!-- doctest: illustrative reason="runs from the repository root and rewrites its dist directories" -->

```bash
yarn workspace @cfq/core package:js
yarn workspace @cfq/cdk package:js
```

The artifacts land in each package's `dist/` directory:

| Language   | Path under `packages/core/dist/` (the same layout under `packages/cdk/dist/`) |
| ---------- | ----------------------------------------------------------------------------- |
| TypeScript | `js/core@1.0.0.jsii.tgz`                                                      |
| Python     | `python/cfq_core-1.0.0-py3-none-any.whl` and a source distribution            |
| Java       | `java/software/amazon/constructsforquicksight/cfq-core/1.0.0/`                |
| .NET       | `dotnet/Cfq.Core.1.0.0.nupkg`                                                 |
| Go         | `go/cfqcore/`, a Go module directory                                          |

The artifact names carry the package version, so a later version changes the file names.

## Use the packages from a checkout

### TypeScript

Install the tarballs with your package manager, from a project of your own. Name both in one
command: `@cfq/cdk` has `@cfq/core` as a peer dependency, and npm would otherwise try to fetch that
name from the registry.

<!-- doctest: illustrative reason="installs tarballs from a built checkout at a placeholder path" -->

```bash
npm install \
  /path/to/constructs-for-quicksight/packages/core/dist/js/core@1.0.0.jsii.tgz \
  /path/to/constructs-for-quicksight/packages/cdk/dist/js/cdk@1.0.0.jsii.tgz \
  constructs aws-cdk-lib
```

For `@cfq/core` alone, install only the first tarball and `constructs`.

### Python

The wheels of a checkout come from no index, and `cfq-cdk` and `cfq-sqlalchemy` depend on
`cfq-core` by name. Name the local core wheel in the same command as the wheel you install, so that
the dependency is met by that file and not by a lookup of the name (the warning in the Python
section of "Install from a GitHub Release" applies here as well). The core wheel alone:

<!-- doctest: illustrative reason="installs a wheel from a built checkout at a placeholder path" -->

```bash
uv venv .venv
uv pip install --python .venv /path/to/constructs-for-quicksight/packages/core/dist/python/cfq_core-*.whl
```

For `cfq-cdk`, name both wheels in one command, `cfq-core` first:

<!-- doctest: illustrative reason="installs wheels from a built checkout at a placeholder path" -->

```bash
uv pip install --python .venv \
  /path/to/constructs-for-quicksight/packages/core/dist/python/cfq_core-*.whl \
  /path/to/constructs-for-quicksight/packages/cdk/dist/python/cfq_cdk-*.whl
```

The ORM adapter `cfq-sqlalchemy` is not part of `yarn pacmak`, so a checkout has no wheel for it
until you build one. Build it against the hashed build requirements that the release workflow uses
(`tools/adapter-build-constraints.txt`, which `uv build` requires every build package to match by
hash), then install its wheel and the core wheel in one command, `cfq-core` first. The build goes
to a new temporary directory, so the pattern that names the adapter wheel finds one file and not
the wheels that earlier builds left behind:

<!-- doctest: illustrative reason="builds the adapter wheel with uv from a checkout at a placeholder path" -->

```bash
adapter_dist="$(mktemp -d)"
uv build --require-hashes \
  --build-constraints /path/to/constructs-for-quicksight/tools/adapter-build-constraints.txt \
  --out-dir "${adapter_dist}" \
  /path/to/constructs-for-quicksight/adapters/python/cfq-sqlalchemy
uv pip install --python .venv \
  /path/to/constructs-for-quicksight/packages/core/dist/python/cfq_core-*.whl \
  "${adapter_dist}"/cfq_sqlalchemy-*.whl
```

To work on the adapter itself, use the editable install in its README
([adapters/python/cfq-sqlalchemy](../adapters/python/cfq-sqlalchemy/README.md)), which names the
core wheel in the same command as well.

### Java

The pacmak output is a Maven repository on disk. Declare each one you use as a repository and
depend on `software.amazon.constructsforquicksight:cfq-core`, and on
`software.amazon.constructsforquicksight:cfq-cdk` if you use the CDK constructs:

```xml
<repositories>
  <repository>
    <id>cfq-pacmak-core</id>
    <url>file:///path/to/constructs-for-quicksight/packages/core/dist/java</url>
  </repository>
  <repository>
    <id>cfq-pacmak-cdk</id>
    <url>file:///path/to/constructs-for-quicksight/packages/cdk/dist/java</url>
  </repository>
</repositories>

<dependencies>
  <dependency>
    <groupId>software.amazon.constructsforquicksight</groupId>
    <artifactId>cfq-core</artifactId>
    <version>1.0.0</version>
  </dependency>
  <dependency>
    <groupId>software.amazon.constructsforquicksight</groupId>
    <artifactId>cfq-cdk</artifactId>
    <version>1.0.0</version>
  </dependency>
</dependencies>
```

To install the jar into your local Maven repository instead, use `mvn install:install-file` with
the jar and pom from that layout, as [the JPA adapter](../adapters/java/cfq-jpa/README.md) does. The jsii
runtime and `constructs` resolve from your configured remote repository.

### .NET

Register the pacmak output directories as NuGet sources. A `nuget.config` that reads only those
directories for `Cfq.*` packages and nuget.org for everything else:

```xml
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
    <add key="cfq-pacmak-core" value="/path/to/constructs-for-quicksight/packages/core/dist/dotnet" />
    <add key="cfq-pacmak-cdk" value="/path/to/constructs-for-quicksight/packages/cdk/dist/dotnet" />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="nuget.org">
      <package pattern="*" />
    </packageSource>
    <packageSource key="cfq-pacmak-core">
      <package pattern="Cfq.*" />
    </packageSource>
    <packageSource key="cfq-pacmak-cdk">
      <package pattern="Cfq.*" />
    </packageSource>
  </packageSourceMapping>
</configuration>
```

Then reference the packages in your project file (`Cfq.Cdk` only if you use the CDK constructs):

```xml
<PackageReference Include="Cfq.Core" Version="1.0.0" />
<PackageReference Include="Cfq.Cdk" Version="1.0.0" />
```

### Go

Point the module at the pacmak output with a `replace` directive:

<!-- doctest: illustrative reason="needs a Go module and a checkout built with yarn pacmak" -->

```bash
go mod edit -replace github.com/awslabs/constructs-for-quicksight-go/cfqcore=/path/to/constructs-for-quicksight/packages/core/dist/go/cfqcore
go mod tidy
```

`@cfq/cdk` follows the same pattern with `cfqcdk` and `packages/cdk/dist/go/cfqcdk`. `go mod tidy`
also resolves the jsii Go runtime (`github.com/aws/jsii-runtime-go`).

## Run the command line and the MCP server

`@cfq/cli` and `@cfq/mcp` are plain TypeScript packages. After `yarn build`, run them from the
checkout. Nothing puts `cfq` on your `PATH`, so define it as a shell alias; the README quick start
and the other pages write `cfq` for this command:

<!-- doctest: illustrative reason="starts the MCP server from a placeholder path" -->

```bash
alias cfq='node /path/to/constructs-for-quicksight/packages/cli/lib/bin/cfq.js'
cfq --help
node /path/to/constructs-for-quicksight/packages/mcp/dist/bin.js
```

`cfq synth` runs an entry file with the matching runtime: `.ts` through ts-node, `.js`, `.cjs` and
`.mjs` through Node, and `.py` through `python3`. Any other extension is refused.

The [CLI README](../packages/cli/README.md) documents every command, and the
[MCP README](../packages/mcp/README.md) documents the tools and how to register the server with
Claude Desktop or Claude Code. Do not run `npx @cfq/mcp` or `npx @cfq/cli`: nothing publishes
those names yet, so an unversioned `npx` run would fetch a package someone else owns.

## ORM adapters

Each adapter lives in its own language directory and depends on the `@cfq/core` binding for that
language, built as above.

| Adapter                | Language   | README                                                                        |
| ---------------------- | ---------- | ----------------------------------------------------------------------------- |
| `@cfq/adapter-prisma`  | TypeScript | [adapters/typescript/prisma](../adapters/typescript/prisma/README.md)         |
| `@cfq/adapter-drizzle` | TypeScript | [adapters/typescript/drizzle](../adapters/typescript/drizzle/README.md)       |
| `@cfq/adapter-typeorm` | TypeScript | [adapters/typescript/typeorm](../adapters/typescript/typeorm/README.md)       |
| `cfq-sqlalchemy`       | Python     | [adapters/python/cfq-sqlalchemy](../adapters/python/cfq-sqlalchemy/README.md) |
| `cfq-jpa`              | Java       | [adapters/java/cfq-jpa](../adapters/java/cfq-jpa/README.md)                   |
| `Cfq.EfCore`           | .NET       | [adapters/dotnet/Cfq.EfCore](../adapters/dotnet/Cfq.EfCore/README.md)         |
| `cfqgorm`              | Go         | [adapters/go/cfq-gorm](../adapters/go/cfq-gorm/README.md)                     |
| `cfqent`               | Go         | [adapters/go/cfq-ent](../adapters/go/cfq-ent/README.md)                       |

[adapters/README.md](../adapters/README.md) lists the entry points and the rules every adapter
shares. `@cfq/adapter-common` holds what the three TypeScript adapters share and is installed with
them.

## Next

The [quickstart](quickstart.md) builds a first app, and [concepts](concepts.md) explains what
`cfq synth` writes.
