import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  BundleServiceError,
  findMissingLinkMLEnums,
  mapLinkMLToOCABundle,
  transformToPackage
} from "@oca-composer/oca-core";
import { DEFAULT_VALIDATION_TIMEOUT_MS, readConfig } from "./lib/config.js";
import { DEFAULT_MAX_ENTRY_CODES, inferSchemaFromDataset } from "./lib/inference.js";
import {
  InputError,
  loadDataset,
  loadLinkMLSchema,
  loadOcaPackage,
  loadSchemaSpec,
  prepareOutputPath,
  writeJsonFile
} from "./lib/inputs.js";
import { findLanguage } from "./lib/languages.js";
import { summarizePackage } from "./lib/schemaSummary.js";
import { checkSchemaSpec, schemaSpecSchema } from "./lib/schemaSpec.js";
import { buildPackageFromSpec, diffReadBack, previewDsl } from "./lib/specPackage.js";
import { validateDatasetWithTimeout } from "./lib/validation.js";
import {
  FORMAT_RULE_TYPES,
  listFormatRules,
  searchFormatRules,
  searchUcumUnits
} from "./lib/lookups.js";
import { SCHEMA_SPEC_REFERENCE_MARKDOWN } from "./resources/schemaSpecReference.js";
import { VALIDATION_ERROR_CODES_MARKDOWN } from "./resources/validationErrorCodes.js";
import { version } from "../package.json";

export const SERVER_NAME = "oca-composer";
export const SERVER_VERSION = version;

function log(message) {
  process.stderr.write(`[oca-composer-mcp] ${message}\n`);
}

function asJsonResult(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function asErrorResult(err) {
  let text = err.message || "The OCA Composer tool failed.";
  if (err instanceof BundleServiceError) {
    if (err.kind === "network" || err.kind === "timeout") {
      text +=
        "\nCheck the internet connection. To use another bundle service, start the server " +
        "with OCA_REPOSITORY_API_URL.";
    }
  } else if (!(err instanceof InputError)) {
    log(err.stack ?? String(err));
  }
  return { isError: true, content: [{ type: "text", text }] };
}

function withErrors(handler) {
  return async (args) => {
    try {
      return await handler(args);
    } catch (err) {
      return asErrorResult(err);
    }
  };
}

const packageInput = {
  package_path: z
    .string()
    .optional()
    .describe("Absolute path to an OCA package JSON file, as exported by OCA Composer."),
  package_json: z
    .string()
    .optional()
    .describe(
      "The OCA package JSON as text. Use instead of package_path when there is no file."
    )
};

const datasetInput = {
  dataset_path: z
    .string()
    .optional()
    .describe(
      "Absolute path to a .csv or .tsv file. Excel files must be saved as CSV first."
    ),
  dataset_csv: z
    .string()
    .optional()
    .describe("Comma-separated data as text, with a header row. Use instead of dataset_path.")
};

const specInput = {
  spec: schemaSpecSchema
    .optional()
    .describe("The schema spec. Read oca://reference/schema-spec for the format."),
  spec_path: z
    .string()
    .optional()
    .describe("Absolute path to a schema spec JSON file. Use instead of spec.")
};

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

const formatProblems = (problems) =>
  problems.map(({ path, message }) => `- ${path}: ${message}`).join("\n");

/**
 * @param {Object} [options]
 * @param {Object} [options.config] - Settings from readConfig(); read from the environment by default
 * @param {Function} [options.fetch] - fetch used for the OCA bundle service
 */
export function createServer({ config = readConfig(), fetch } = {}) {
  const bundleService = {
    baseUrl: config.bundleServiceUrl,
    timeoutMs: config.bundleTimeoutMs,
    ...(fetch ? { fetch } : {})
  };
  const files = { allowedDirs: config.allowedDirs ?? null };
  const validationTimeoutMs = config.validationTimeoutMs ?? DEFAULT_VALIDATION_TIMEOUT_MS;
  const output = (args) =>
    prepareOutputPath(args.output_path, { overwrite: args.overwrite, ...files });

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "Tools for OCA (Overlays Capture Architecture) schemas, backed by OCA Composer's own " +
        "logic. Never write OCA JSON, digests or validation results yourself: call these tools. " +
        "To create a schema, write a schema spec (oca://reference/schema-spec), or draft one " +
        "from a dataset with infer_schema_from_dataset, check it with " +
        "validate_schema_spec until it has no errors, then call build_oca_package. " +
        "build_oca_package publishes the schema (never any data) to the OCA bundle service, " +
        "where anyone with its SAID can retrieve it: ask the user before calling it. " +
        "File arguments must be absolute paths on the user's machine."
    }
  );

  server.registerTool(
    "inspect_oca_package",
    {
      title: "Inspect an OCA package",
      description:
        "Summarize an OCA schema package: name, languages, digest integrity, and every " +
        "attribute with its type, required flag, sensitivity, format rule, entry codes, unit " +
        "and range. Use this before validating data or explaining a schema.",
      inputSchema: packageInput,
      annotations: READ_ONLY
    },
    withErrors(async (args) => asJsonResult(summarizePackage(await loadOcaPackage(args, files))))
  );

  server.registerTool(
    "validate_dataset",
    {
      title: "Validate a dataset against an OCA schema",
      description:
        "Validate a CSV or TSV dataset against an OCA package with the same validator " +
        "OCA Composer uses (format, entry codes, required entries, character encoding, ranges, " +
        "array delimiters). Returns counts by error type and attribute plus a page of " +
        "individual issues; page through more with offset. Rows are numbered from 1, " +
        "excluding the header row. Values of sensitive attributes are withheld. 'passed' " +
        "ignores warnings, as the Composer does.",
      inputSchema: {
        ...packageInput,
        ...datasetInput,
        column_mapping: z
          .record(z.string(), z.string().nullable())
          .optional()
          .describe(
            "Map dataset column names to schema attribute names when they differ. Map a column " +
              "to null to skip it. Unmapped columns are matched by name."
          ),
        attribute: z
          .string()
          .optional()
          .describe(
            "Only list issues for this attribute. Summary counts still cover everything."
          ),
        include_warnings: z.boolean().default(true),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(500).default(50)
      },
      annotations: READ_ONLY
    },
    withErrors(async (args) => {
      const pkg = await loadOcaPackage(args, files);
      const dataset = await loadDataset(args, files);
      if (dataset.headers.length === 0) {
        throw new InputError(`No header row found in ${dataset.source}.`);
      }
      const report = await validateDatasetWithTimeout(
        pkg,
        dataset,
        {
          columnMapping: args.column_mapping,
          attribute: args.attribute,
          includeWarnings: args.include_warnings,
          offset: args.offset,
          limit: args.limit
        },
        { timeoutMs: validationTimeoutMs }
      );
      return asJsonResult(report);
    })
  );

  server.registerTool(
    "search_ucum_units",
    {
      title: "Search UCUM units",
      description:
        "Look up valid UCUM unit codes by code, name or description (e.g. 'kg', 'gram', " +
        "'milligrams per decilitre'). Use the returned code in schemas; never invent unit codes.",
      inputSchema: {
        query: z.string().min(1),
        limit: z.number().int().min(1).max(20).default(10)
      },
      annotations: READ_ONLY
    },
    withErrors(async ({ query, limit }) =>
      asJsonResult({ query, results: searchUcumUnits(query, limit) })
    )
  );

  server.registerTool(
    "search_format_rules",
    {
      title: "Search predefined format rules",
      description:
        "Find OCA Composer's predefined format rules (regular expressions, date formats and " +
        "media types) by data type and keyword. Pass sample_values to see which rules accept " +
        "real data, best matches first, using the validator's own matching.",
      inputSchema: {
        type: z.enum(FORMAT_RULE_TYPES).optional(),
        query: z
          .string()
          .optional()
          .describe("Keyword, e.g. 'date', 'email', 'integer'."),
        sample_values: z
          .array(z.string())
          .max(200)
          .optional()
          .describe("Example values from the data to test each rule against.")
      },
      annotations: READ_ONLY
    },
    withErrors(async ({ type, query, sample_values }) =>
      asJsonResult(searchFormatRules({ type, query, sampleValues: sample_values }))
    )
  );

  server.registerTool(
    "convert_linkml_to_oca",
    {
      title: "Convert a LinkML schema to an OCA package",
      description:
        "Translate a LinkML schema (YAML or JSON) into an OCA package with OCA Composer's " +
        "LinkML translator. The result has provisional identifiers, not final digests: open " +
        "it in OCA Composer to review and publish it. Writes to output_path when given, " +
        "otherwise returns the package JSON.",
      inputSchema: {
        linkml_path: z
          .string()
          .optional()
          .describe("Absolute path to a LinkML .yaml/.json file."),
        linkml_text: z.string().optional().describe("The LinkML schema as text."),
        output_path: z
          .string()
          .optional()
          .describe("Absolute path to write the OCA package JSON to."),
        overwrite: z.boolean().default(false)
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    withErrors(async (args) => {
      const linkml = await loadLinkMLSchema(args, files);
      const missingEnums = findMissingLinkMLEnums(linkml);
      const pkg = transformToPackage(mapLinkMLToOCABundle(linkml));
      const result = {
        summary: summarizePackage(pkg),
        warnings: missingEnums.map(
          (name) =>
            `Enum "${name}" is referenced but not defined; its entry codes are missing.`
        )
      };

      if (!args.output_path) {
        return asJsonResult({ ...result, package: pkg });
      }

      const outputPath = await output(args);
      await writeJsonFile(outputPath, pkg);
      return asJsonResult({ ...result, written_to: outputPath });
    })
  );

  server.registerTool(
    "infer_schema_from_dataset",
    {
      title: "Draft a schema spec from a dataset",
      description:
        "Draft a schema spec from a CSV or TSV dataset, without any model and without " +
        "sending data anywhere. Suggests each column's type, a format rule only when every " +
        "value already passes it, entry codes for columns with a few repeated values, and " +
        "required and sensitive flags, with the evidence for each column. Labels are the " +
        "column headers; descriptions, translations and units are left to you. Review the " +
        "draft with the user, then check it with validate_schema_spec. Pass the returned " +
        "column_mapping to validate_dataset, since some headers become different attribute names.",
      inputSchema: {
        ...datasetInput,
        languages: z
          .array(z.string())
          .min(1)
          .default(["en"])
          .describe("Language codes for the schema, primary language first, e.g. [\"en\", \"fr\"]."),
        schema_name: z
          .string()
          .optional()
          .describe("Schema name in the primary language. Defaults to the file name."),
        max_entry_codes: z
          .number()
          .int()
          .min(0)
          .max(100)
          .default(DEFAULT_MAX_ENTRY_CODES)
          .describe("Most distinct values a Text column can have to get entry codes. 0 turns them off."),
        output_path: z
          .string()
          .optional()
          .describe("Absolute path to also write the draft spec JSON to."),
        overwrite: z.boolean().default(false)
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    withErrors(async (args) => {
      const languages = args.languages.map((code) => {
        const language = findLanguage(code);
        if (!language) {
          throw new InputError(
            `Unknown language "${code}". See the languages table in oca://reference/schema-spec.`
          );
        }
        return language;
      });
      const duplicate = languages.find(
        (language, index) => languages.findIndex((other) => other.code === language.code) !== index
      );
      if (duplicate) throw new InputError(`Language "${duplicate.code}" is listed twice.`);

      const outputPath = args.output_path
        ? await output(args)
        : null;
      const dataset = await loadDataset(args, files);
      if (dataset.headers.length === 0) {
        throw new InputError(`No header row found in ${dataset.source}.`);
      }
      const schemaName =
        args.schema_name?.trim() ||
        (args.dataset_path ? path.basename(args.dataset_path, path.extname(args.dataset_path)) : "") ||
        "Dataset";

      const result = inferSchemaFromDataset(dataset, {
        languages,
        schemaName,
        maxEntryCodes: args.max_entry_codes
      });
      if (outputPath) await writeJsonFile(outputPath, result.draft_spec);
      return asJsonResult({ ...result, ...(outputPath ? { written_to: outputPath } : {}) });
    })
  );

  server.registerTool(
    "validate_schema_spec",
    {
      title: "Check a schema spec",
      description:
        "Check a schema spec before building it, without contacting any service: unknown " +
        "languages, units or classification codes, invalid format rules, rules that do not " +
        "fit an attribute's type, missing entry-code labels, and text OCA Composer would " +
        "change. Returns errors (must fix), warnings (worth reviewing) and, when there are " +
        "no errors, the OCA DSL the spec turns into. Read oca://reference/schema-spec first.",
      inputSchema: specInput,
      annotations: READ_ONLY
    },
    withErrors(async (args) => {
      const spec = await loadSchemaSpec(args, files);
      const { errors, warnings } = checkSchemaSpec(spec);
      return asJsonResult({
        valid: errors.length === 0,
        errors,
        warnings,
        ...(errors.length === 0 ? { dsl_preview: previewDsl(spec) } : {})
      });
    })
  );

  server.registerTool(
    "build_oca_package",
    {
      title: "Build an OCA package from a schema spec",
      description:
        "Build a publishable OCA package from a schema spec, exactly as OCA Composer exports " +
        "one. The schema (never any data) is sent to the OCA bundle service, which computes " +
        "the digests. Refuses specs that validate_schema_spec reports errors for. Returns the " +
        "schema SAID, a summary and the spec's warnings. Writes to output_path when given " +
        "(refusing to overwrite unless overwrite is true), otherwise returns the package JSON.",
      inputSchema: {
        ...specInput,
        output_path: z
          .string()
          .optional()
          .describe("Absolute path to write the OCA package JSON to."),
        overwrite: z.boolean().default(false)
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    },
    withErrors(async (args) => {
      const spec = await loadSchemaSpec(args, files);
      const { errors, warnings } = checkSchemaSpec(spec);
      if (errors.length > 0) {
        throw new InputError(
          `The spec has ${errors.length} error${errors.length === 1 ? "" : "s"}, so nothing ` +
            `was built. Fix them and call validate_schema_spec again:\n${formatProblems(errors)}`
        );
      }
      const outputPath = args.output_path
        ? await output(args)
        : null;

      const { ocaPackage, said } = await buildPackageFromSpec(spec, { bundleService });

      const readBackDifferences = diffReadBack(spec, ocaPackage);
      if (readBackDifferences.length > 0) {
        log(`read-back differs for ${said}: ${readBackDifferences.join(", ")}`);
      }
      const result = {
        said,
        summary: summarizePackage(ocaPackage),
        warnings: [
          ...warnings,
          ...(readBackDifferences.length > 0
            ? [
                {
                  path: "",
                  message:
                    "OCA Composer reads the built package back differently from the spec " +
                    `(${readBackDifferences.join(", ")}). Compare it in OCA Composer before ` +
                    "publishing, and report this as a bug."
                }
              ]
            : [])
        ]
      };

      if (!outputPath) {
        return asJsonResult({ ...result, package: ocaPackage });
      }
      await writeJsonFile(outputPath, ocaPackage);
      return asJsonResult({ ...result, written_to: outputPath });
    })
  );

  server.registerResource(
    "validation-error-codes",
    "oca://reference/validation-error-codes",
    {
      title: "Validation error codes",
      description: "What each validate_dataset error type means and how to fix it.",
      mimeType: "text/markdown"
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: VALIDATION_ERROR_CODES_MARKDOWN
        }
      ]
    })
  );

  server.registerResource(
    "schema-spec",
    "oca://reference/schema-spec",
    {
      title: "Schema spec format",
      description:
        "How to write a schema spec for validate_schema_spec and build_oca_package, with the " +
        "supported languages and classification codes.",
      mimeType: "text/markdown"
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: SCHEMA_SPEC_REFERENCE_MARKDOWN
        }
      ]
    })
  );

  server.registerResource(
    "format-rules",
    "oca://reference/format-rules",
    {
      title: "Predefined format rules",
      description: "Every predefined format rule in OCA Composer, by data type.",
      mimeType: "application/json"
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(listFormatRules(), null, 2)
        }
      ]
    })
  );

  server.registerPrompt(
    "validate_and_explain",
    {
      title: "Validate a dataset and explain the problems",
      description:
        "Validate a dataset against an OCA schema and walk through how to fix it.",
      argsSchema: {
        package_path: z.string().describe("Absolute path to the OCA package JSON"),
        dataset_path: z
          .string()
          .describe("Absolute path to the CSV or TSV dataset")
      }
    },
    ({ package_path, dataset_path }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Validate the dataset at ${dataset_path} against the OCA schema at ${package_path}.\n\n` +
              "1. Call inspect_oca_package to understand the schema.\n" +
              "2. Call validate_dataset. If columns are reported as unmatched and they clearly " +
              "correspond to schema attributes, call it again with column_mapping.\n" +
              "3. Summarize the result: whether it passed, the most common problems, and which " +
              "attributes are affected. Read oca://reference/validation-error-codes for what " +
              "each error type means.\n" +
              "4. For each kind of problem, show a few example rows and propose a concrete fix. " +
              "Do not modify any files."
          }
        }
      ]
    })
  );

  server.registerPrompt(
    "draft_schema_from_dataset",
    {
      title: "Draft an OCA schema from a dataset",
      description:
        "Draft a schema from a dataset, refine it with you, build the OCA package and check " +
        "the data against it.",
      argsSchema: {
        dataset_path: z
          .string()
          .describe("Absolute path to the CSV or TSV dataset"),
        output_path: z
          .string()
          .optional()
          .describe("Absolute path to save the OCA package JSON to"),
        languages: z
          .string()
          .optional()
          .describe("Comma-separated language codes, primary first, e.g. en,fr")
      }
    },
    ({ dataset_path, output_path, languages }) => {
      const languageCodes = (languages || "")
        .split(",")
        .map((code) => code.trim())
        .filter(Boolean);
      const languageArgument = languageCodes.length
        ? ` and languages ${JSON.stringify(languageCodes)}`
        : "";
      const saveTo = output_path
        ? `output_path "${output_path}"`
        : "an output_path the user chooses (ask them)";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text:
                `Create an OCA schema for the dataset at ${dataset_path}.\n\n` +
                `1. Call infer_schema_from_dataset with dataset_path${languageArgument}. Read ` +
                "oca://reference/schema-spec for the spec format.\n" +
                "2. Show the user a short table of the draft: column, type, format rule, " +
                "required, sensitive, entry codes, plus any column notes. Ask them to confirm " +
                "the required and sensitive flags and any ambiguous date formats; do not guess.\n" +
                "3. Improve the draft: clear labels and a description for every attribute in " +
                "every language, entry-code labels in every language, and units for " +
                "measurements found with search_ucum_units (never invent unit codes). Keep the " +
                "attribute names so the data still matches.\n" +
                "4. Call validate_schema_spec and fix every error. Go through the warnings with " +
                "the user.\n" +
                "5. Tell the user that building sends the schema, never the data, to the OCA " +
                "bundle service and that examples are published with it. With their go-ahead, " +
                `call build_oca_package with ${saveTo}.\n` +
                "6. Call validate_dataset with the new package and the same dataset, passing " +
                "the column_mapping from step 1 if there was one. Report whether the data " +
                "passed; if not, explain whether the schema or the data should change."
            }
          }
        ]
      };
    }
  );

  return server;
}
