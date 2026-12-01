# Install

Each release is a GitHub Release of the tag with every language's build artifacts attached. The
release workflow publishes to no package registry (see [RELEASE.md](../RELEASE.md)), and the
package names for Java, .NET and Go are placeholders until a registry release is decided. You
install any language from the Release assets, pinned by the release tag, or build the packages from
a checkout and install the local artifacts. This page lists the identifier of every package and the
steps for each route.

## Requirements

| What                   | Version                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| Node                   | 22.13 or later (`engines.node` in the root and the six packages under `packages/`; `.nvmrc` pins 22)         |
| yarn                   | 1 (classic), to build from a checkout                                                                        |
| `constructs`           | `^10.0.0`, a peer dependency of `@cfq/core` and `@cfq/cdk`                                                   |
| `aws-cdk-lib`          | `^2.156.0`, a peer dependency of `@cfq/cdk`, the release that added `S3BucketOrigin.withOriginAccessControl` |
| Python, Java, .NET, Go | The toolchains of the languages you build bindings for; `yarn pacmak` needs all four                         |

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

```bash
gh api repos/awslabs/constructs-for-quicksight/releases/tags/v1.0.0 --jq .immutable
```

The command prints `true` for a Release that is immutable, which the Release page shows as an
Immutable label below its title. Any other answer means the Release can still be changed, so its
tag and its `SHA256SUMS` pin nothing: do not install from it.

### TypeScript

Name both tarballs in one command: `@cfq/cdk` has `@cfq/core` as a peer dependency, and npm would
otherwise try to fetch that name from the registry.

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
`cfq-sqlalchemy` both depend on `cfq-core` by name, so every command below names the core wheel
beside the wheel it installs, and pip meets that dependency from the Release and not from an index.
Each wheel is also pinned to the digest that `SHA256SUMS` lists for it: pip checks the downloaded
file against a `#sha256=` fragment on its URL and refuses a file that does not match. Never install
one of these wheels without the core wheel in the same command.

Read the digests from the `SHA256SUMS` file of the same Release. The `${...:?}` in the commands
below stops a command when a wheel has no line in that file, so no wheel is installed unpinned. For
a pre-release tag such as `v1.1.0-rc.1`, the wheel names carry the PEP 440 spelling of the version
(`cfq_core-1.1.0rc1-py3-none-any.whl`), while the other assets carry the spelling of the tag, so
write the wheel names that way in every command below; a name spelled as the tag spells it finds no
line in `SHA256SUMS`, and the `${...:?}` stops the command:

```bash
curl -fsSLO https://github.com/awslabs/constructs-for-quicksight/releases/download/v1.0.0/SHA256SUMS
core_sha="$(awk '$2 == "cfq_core-1.0.0-py3-none-any.whl" { print $1 }' SHA256SUMS)"
cdk_sha="$(awk '$2 == "cfq_cdk-1.0.0-py3-none-any.whl" { print $1 }' SHA256SUMS)"
sqlalchemy_sha="$(awk '$2 == "cfq_sqlalchemy-1.0.0-py3-none-any.whl" { print $1 }' SHA256SUMS)"
```

Install the core wheel from its tag-pinned URL:

```bash
python3 -m venv .venv
.venv/bin/pip install "https://github.com/awslabs/constructs-for-quicksight/releases/download/v1.0.0/cfq_core-1.0.0-py3-none-any.whl#sha256=${core_sha:?}"
```

For `cfq-cdk`, name both wheels in the same command, `cfq-core` first:

```bash
.venv/bin/pip install \
  "https://github.com/awslabs/constructs-for-quicksight/releases/download/v1.0.0/cfq_core-1.0.0-py3-none-any.whl#sha256=${core_sha:?}" \
  "https://github.com/awslabs/constructs-for-quicksight/releases/download/v1.0.0/cfq_cdk-1.0.0-py3-none-any.whl#sha256=${cdk_sha:?}"
```

The SQLAlchemy adapter `cfq-sqlalchemy` is installed after `cfq-core` and, when you use it,
`cfq-cdk`. Its wheel carries the version of the Release, as the other wheels do: the release
workflow stops unless the version of the adapter is the one of the tag. Name the core wheel in the
same command, so that the dependency of the adapter on `cfq-core` is met by the wheel you name:

```bash
.venv/bin/pip install \
  "https://github.com/awslabs/constructs-for-quicksight/releases/download/v1.0.0/cfq_core-1.0.0-py3-none-any.whl#sha256=${core_sha:?}" \
  "https://github.com/awslabs/constructs-for-quicksight/releases/download/v1.0.0/cfq_sqlalchemy-1.0.0-py3-none-any.whl#sha256=${sqlalchemy_sha:?}"
```

The digest in each `#sha256=` fragment comes from the `SHA256SUMS` of the same Release that serves
the wheel, so the fragment shows that the wheel and the `SHA256SUMS` of the Release agree; it is not
a pin to bytes that you checked yourself. After the first install, record the lines in a
requirements file of your own, one for each wheel you use and with the digest written out, so that
later installs and CI are held to the bytes you checked and not to whatever the Release serves
then:

```text
cfq-core @ https://github.com/awslabs/constructs-for-quicksight/releases/download/v1.0.0/cfq_core-1.0.0-py3-none-any.whl#sha256=<digest>
```

To check the files before they are installed instead, download the wheels you use and
`SHA256SUMS`, run `sha256sum -c --ignore-missing SHA256SUMS` beside them, and give `pip install`
the paths of the local wheels, the core wheel among them.

### Java

Add the jar and pom to your local Maven repository, then depend on the coordinates as in the
Java section below (`software.amazon.constructsforquicksight:cfq-core`, and `cfq-cdk` for the CDK
constructs):

```bash
mvn install:install-file -Dfile=cfq-core-1.0.0.jar -DpomFile=cfq-core-1.0.0.pom
mvn install:install-file -Dfile=cfq-cdk-1.0.0.jar -DpomFile=cfq-cdk-1.0.0.pom
```

### .NET

Put the downloaded `.nupkg` files in one directory and add it as a NuGet source, then add the
packages:

```bash
dotnet nuget add source /path/to/downloaded/nupkg --name cfq-release
dotnet add package Cfq.Core --version 1.0.0
dotnet add package Cfq.Cdk --version 1.0.0
```

### Go

Extract the Go archive of the Release and point the module at it with a `replace` directive:

```bash
go mod edit -replace github.com/awslabs/constructs-for-quicksight-go/cfqcore=/path/to/extracted/cfqcore
go mod tidy
```

`@cfq/cdk` follows the same pattern with `cfqcdk`.

## Build the packages

Building from a checkout is the second route. From the repository root:

```bash
yarn install
yarn build
```

`yarn build` compiles both jsii libraries and the plain TypeScript packages. The `@cfq/cdk`
artifacts bundle `@cfq/widgets`, whose vendored assets only the `vendor` step writes, so run it
before packaging:

```bash
yarn workspace @cfq/widgets vendor
yarn pacmak
```

`yarn pacmak` runs `jsii-pacmak` for `packages/core` and `packages/cdk` for every language, so it
needs the Python, Java, .NET and Go toolchains locally. `yarn release:build` runs the build, the
vendor step, `yarn pacmak` and the release checks in one command.

If you only need the TypeScript tarballs, package just that target (this needs none of the other
toolchains):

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

```bash
uv venv .venv
uv pip install --python .venv /path/to/constructs-for-quicksight/packages/core/dist/python/cfq_core-*.whl
```

For `cfq-cdk`, name both wheels in one command, `cfq-core` first:

```bash
uv pip install --python .venv \
  /path/to/constructs-for-quicksight/packages/core/dist/python/cfq_core-*.whl \
  /path/to/constructs-for-quicksight/packages/cdk/dist/python/cfq_cdk-*.whl
```

The ORM adapter `cfq-sqlalchemy` is not part of `yarn pacmak`, so a checkout has no wheel for it
until you build one. Build it against the hashed build requirements that the release workflow uses
(`tools/adapter-build-constraints.txt`, which `uv build` requires every build package to match by
hash), then install its wheel and the core wheel in one command, `cfq-core` first:

```bash
uv build --require-hashes \
  --build-constraints /path/to/constructs-for-quicksight/tools/adapter-build-constraints.txt \
  --out-dir /path/to/constructs-for-quicksight/adapters/python/cfq-sqlalchemy/dist \
  /path/to/constructs-for-quicksight/adapters/python/cfq-sqlalchemy
uv pip install --python .venv \
  /path/to/constructs-for-quicksight/packages/core/dist/python/cfq_core-*.whl \
  /path/to/constructs-for-quicksight/adapters/python/cfq-sqlalchemy/dist/cfq_sqlalchemy-*.whl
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
