# OCA Composer MCP server

An [MCP](https://modelcontextprotocol.io) server that lets AI assistants such as Claude create
[OCA (Overlays Capture Architecture)](https://oca.colossi.network) schemas and validate datasets
against them, using the same logic as [OCA Composer](https://github.com/agrifooddatacanada/OCA_Composer).

With it, you can ask your assistant to:

- draft a schema from a CSV file, refine it with you, and build a publishable OCA package
- build a schema from a description, with labels and descriptions in several languages, units,
  format rules and entry codes
- validate a dataset against an OCA package and explain what to fix
- inspect a package, look up UCUM units and format rules, or convert a LinkML schema

The assistant never writes OCA JSON or digests itself: the server builds packages exactly as
OCA Composer exports them.

## Requirements

- An MCP client that runs local servers, such as Claude Desktop, Claude Code or Cursor. ChatGPT
  and the claude.ai website can't use local servers.
- Node.js 20 or later, except with the Claude Desktop extension, which uses Claude's own.

## Setup

### Claude Desktop

1. Get the extension file, `oca-composer-<version>.mcpb`, from the OCA Composer team.
2. Double-click it, or drag it onto Claude Desktop's Settings > Extensions page, and click
   Install.
3. Under **Allowed folders**, click to choose each folder OCA Composer may use (see
   [Files](#files)). You can change them later in Settings > Extensions > OCA Composer.

If the extension doesn't start and **Allowed folders** shows `${DOCUMENTS}` or `${DESKTOP}`
instead of real folders, remove those entries and choose the folders again. Earlier builds of
the extension suggested Documents and Desktop this way, and Claude Desktop saves the text
literally instead of turning it into folder paths, which the server can't use.

To run it from npm instead, open Settings > Developer > Edit Config and add:

```json
{
  "mcpServers": {
    "oca-composer": {
      "command": "npx",
      "args": ["-y", "@agrifooddatacanada/oca-composer-mcp"]
    }
  }
}
```

Quit Claude Desktop completely and reopen it. If the server doesn't start and you installed
Node with nvm or a similar tool, replace `npx` with its full path (run `which npx` to find it).

### Claude Code

```
claude mcp add oca-composer -- npx -y @agrifooddatacanada/oca-composer-mcp
```

### Cursor

Add to `.cursor/mcp.json` in your project, or `~/.cursor/mcp.json` for all projects:

```json
{
  "mcpServers": {
    "oca-composer": {
      "command": "npx",
      "args": ["-y", "@agrifooddatacanada/oca-composer-mcp"]
    }
  }
}
```

### Try it

> Create an OCA schema for /Users/me/data/survey.csv in English and French, and save it to
> /Users/me/data/survey_schema.json.

Give files as full paths. Files attached to the chat can't be read by the server.

## What leaves your computer

- **Your data never does.** Datasets are read and validated locally.
- **Schemas you build do.** `build_oca_package` sends the schema (names, labels, descriptions,
  rules, entry codes and examples, but no data) to the OCA bundle service, which computes the
  digests (SAIDs). Built schemas are stored there and anyone with the SAID can retrieve them, so
  don't put confidential information in schema text or examples. Assistants are instructed to
  ask before building.
- Every other tool works offline.

## Files

The server reads files at the paths the assistant passes to it, and writes JSON files (built
packages, drafts, converted schemas) only where you ask. It never overwrites a file unless the
assistant explicitly asks it to.

We recommend limiting it to the folders you work in. Text inside a dataset or package could try
to trick an assistant into reading or writing other files; with allowed folders set, the server
refuses any path outside them, including paths that lead out through `..` or symbolic links.

The Claude Desktop extension always asks for allowed folders. Otherwise, set
`OCA_ALLOWED_DIRS`, or pass the folders as arguments after the package name. For example, in
Claude Desktop's config file:

```json
{
  "mcpServers": {
    "oca-composer": {
      "command": "npx",
      "args": ["-y", "@agrifooddatacanada/oca-composer-mcp"],
      "env": { "OCA_ALLOWED_DIRS": "/Users/me/data:/Users/me/schemas" }
    }
  }
}
```

Separate folders with `:` on macOS and Linux, and `;` on Windows.

## Tools

| Tool | What it does |
|---|---|
| `infer_schema_from_dataset` | Drafts a schema spec from a CSV or TSV file: types, format rules every value passes, entry codes, required and sensitive suggestions, with the evidence for each column |
| `validate_schema_spec` | Checks a schema spec and previews the OCA it turns into |
| `build_oca_package` | Builds a publishable OCA package from a schema spec |
| `validate_dataset` | Validates a CSV or TSV file against an OCA package, with OCA Composer's validator. Values of sensitive attributes are withheld from the results |
| `inspect_oca_package` | Summarizes a package and checks its digests |
| `search_ucum_units` | Finds valid UCUM unit codes |
| `search_format_rules` | Finds OCA Composer's predefined format rules, optionally tested against sample values |
| `convert_linkml_to_oca` | Converts a LinkML schema into an OCA package for review in OCA Composer |

**Prompts:** `draft_schema_from_dataset` (dataset to validated package, step by step) and
`validate_and_explain`.

**Resources:** the schema spec format (`oca://reference/schema-spec`), validation error codes,
and the predefined format rules.

## Settings

Set these as environment variables, for example with an `"env"` entry in the client's config.

| Variable | Default | Meaning |
|---|---|---|
| `OCA_ALLOWED_DIRS` | not set (no restriction) | Folders the server may read from and write to (see [Files](#files)) |
| `OCA_REPOSITORY_API_URL` | `https://api.adc.oca-repo.semanticengine.org` | The OCA bundle service used to build packages |
| `OCA_BUNDLE_TIMEOUT_MS` | `30000` | How long to wait for the bundle service, in milliseconds |
| `OCA_VALIDATION_TIMEOUT_MS` | `120000` | How long `validate_dataset` may run before it is stopped, in milliseconds. Protects against format rules that are extremely slow on some values |

Invalid settings stop the server at startup, with a message in the client's MCP log.

## Limitations

- One schema at a time. Child schemas, framing, ranges, data separators and form layout aren't
  supported yet; use OCA Composer for those.
- Existing packages can be inspected and validated against, but not edited.
- Datasets must be CSV or TSV. Save Excel sheets as CSV first.
- Files can be up to 50 MB, and datasets up to 500,000 rows and 2,000 columns.

## Development

This package lives in the OCA Composer repository and bundles its shared logic
(`packages/oca-core`) at build time.

```
npm install                                       # at the repository root
npm test --workspace @agrifooddatacanada/oca-composer-mcp     # builds, then runs the tests
```

Tests replay recorded bundle-service responses from `test/fixtures/recordings`. After changing
what a schema turns into, re-record with `OCA_RECORD_BUNDLES=1`. `OCA_LIVE_BUNDLE_SERVICE=1`
also runs a test against the hosted service. `test/manual-test-prompts.md` has prompts for
testing with a real assistant.

### Releasing

1. Bump `version` in this `package.json` and merge the change into `agreeable-mushroom`.
2. Tag that commit and push the tag:

   ```
   git tag mcp-server-v0.1.1
   git push origin mcp-server-v0.1.1
   ```

The [release workflow](../../.github/workflows/mcp-server-release.yml) checks the tag matches the
version, runs the tests and the package check, builds the Claude Desktop extension, publishes to
npm with provenance, and creates a GitHub release with the extension attached. It publishes
through npm trusted publishing, so no npm token is stored in GitHub.

`npm run build:mcpb` builds the extension locally (`dist/oca-composer-<version>.mcpb`) from
`mcpb/manifest.json`, filling in the version and tools.

## License

[EUPL-1.2](LICENSE)
