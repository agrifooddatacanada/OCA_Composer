import { access, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import Papa from "papaparse";
import yaml from "js-yaml";
import {
  acceptOcaPackageOrNull,
  decodeBytesToString,
  normalizeInvertedExclamationAsDegree
} from "@oca-composer/oca-core";
import { schemaSpecSchema } from "./schemaSpec.js";

const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_DATASET_ROWS = 500000;
export const MAX_DATASET_COLUMNS = 2000;

/** An error caused by the caller's input; its message is returned to the assistant as-is. */
export class InputError extends Error {}

export function resolveUserPath(filePath) {
  const expanded = filePath.startsWith("~")
    ? path.join(homedir(), filePath.slice(1))
    : filePath;
  if (!path.isAbsolute(expanded)) {
    throw new InputError(
      `"${filePath}" is not an absolute path. Pass the full path to the file.`
    );
  }
  return path.resolve(expanded);
}

const isInside = (target, dir) =>
  target === dir || target.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/**
 * Fails unless the real path (with ".." and symbolic links resolved) is inside one of the
 * allowed folders. Returns the real path, which is what should be read or written.
 */
function checkAllowed(realPath, allowedDirs) {
  if (allowedDirs && !allowedDirs.some((dir) => isInside(realPath, dir))) {
    throw new InputError(
      `${realPath} is outside the folders this server may use (${allowedDirs.join(", ")}). ` +
        "Use a file in one of those folders, or ask the user to add its folder to the " +
        "server's allowed folders (OCA_ALLOWED_DIRS, or \"Allowed folders\" in the Claude " +
        "Desktop extension's settings)."
    );
  }
  return realPath;
}

/**
 * @param {string} filePath
 * @param {Object} [files]
 * @param {string[]|null} [files.allowedDirs] - Real paths of the folders files may be read from
 */
async function readUserFile(filePath, { allowedDirs = null } = {}) {
  let resolved = resolveUserPath(filePath);
  let info;
  try {
    if (allowedDirs) resolved = checkAllowed(await realpath(resolved), allowedDirs);
    info = await stat(resolved);
  } catch (err) {
    if (err instanceof InputError) throw err;
    throw new InputError(`File not found: ${resolved}`);
  }
  if (!info.isFile()) {
    throw new InputError(`Not a file: ${resolved}`);
  }
  if (info.size > MAX_FILE_BYTES) {
    throw new InputError(
      `${resolved} is ${(info.size / 1024 / 1024).toFixed(1)} MB; the limit is ${MAX_FILE_BYTES / 1024 / 1024} MB.`
    );
  }
  return { resolved, bytes: await readFile(resolved) };
}

function requireExactlyOne(args, pathKey, inlineKey) {
  const hasPath = typeof args[pathKey] === "string" && args[pathKey] !== "";
  const hasInline = typeof args[inlineKey] === "string" && args[inlineKey] !== "";
  if (hasPath === hasInline) {
    throw new InputError(`Provide exactly one of "${pathKey}" or "${inlineKey}".`);
  }
  return hasPath;
}

/**
 * Loads an OCA package from a JSON file path or inline JSON text.
 * Legacy top-level { bundle, dependencies } packages are coerced to the canonical shape.
 */
export async function loadOcaPackage({ package_path, package_json }, files = {}) {
  let text;
  let source;
  if (requireExactlyOne({ package_path, package_json }, "package_path", "package_json")) {
    const { resolved, bytes } = await readUserFile(package_path, files);
    text = decodeBytesToString(new Uint8Array(bytes));
    source = resolved;
  } else {
    text = package_json;
    source = "inline JSON";
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new InputError(`The OCA package (${source}) is not valid JSON: ${err.message}`);
  }

  const pkg = acceptOcaPackageOrNull(parsed);
  if (!pkg) {
    throw new InputError(
      `The JSON from ${source} is not an OCA package: no root bundle found at oca_bundle.bundle.`
    );
  }
  return pkg;
}

/** A zod issue path as checkSchemaSpec writes it: attributes[3].type */
export const formatIssuePath = (issuePath) =>
  issuePath.reduce(
    (text, key) => (typeof key === "number" ? `${text}[${key}]` : text ? `${text}.${key}` : key),
    ""
  );

/**
 * Returns the schema spec passed inline (already checked against schemaSpecSchema by the
 * tool's input schema) or read from a JSON file.
 */
export async function loadSchemaSpec({ spec, spec_path }, files = {}) {
  const hasPath = typeof spec_path === "string" && spec_path !== "";
  if (hasPath === (spec !== undefined)) {
    throw new InputError("Provide exactly one of \"spec\" or \"spec_path\".");
  }
  if (!hasPath) return spec;

  const { resolved, bytes } = await readUserFile(spec_path, files);
  let parsed;
  try {
    parsed = JSON.parse(decodeBytesToString(new Uint8Array(bytes)));
  } catch (err) {
    throw new InputError(`The schema spec (${resolved}) is not valid JSON: ${err.message}`);
  }
  const result = schemaSpecSchema.safeParse(parsed);
  if (!result.success) {
    const problems = result.error.issues.map((issue) =>
      issue.path.length ? `- ${formatIssuePath(issue.path)}: ${issue.message}` : `- ${issue.message}`
    );
    throw new InputError(
      `The schema spec in ${resolved} does not match the spec format:\n${problems.join("\n")}`
    );
  }
  return result.data;
}

/**
 * Resolves an output path and fails if the file exists, unless overwrite is set, or if it is
 * outside the allowed folders.
 */
export async function prepareOutputPath(outputPath, { overwrite = false, allowedDirs = null } = {}) {
  let resolved = resolveUserPath(outputPath);
  if (allowedDirs) {
    let real;
    try {
      real = await realpath(resolved);
    } catch {
      let folder;
      try {
        folder = await realpath(path.dirname(resolved));
      } catch {
        throw new InputError(`The folder ${path.dirname(resolved)} does not exist.`);
      }
      real = path.join(folder, path.basename(resolved));
    }
    resolved = checkAllowed(real, allowedDirs);
  }
  if (!overwrite) {
    const exists = await access(resolved).then(
      () => true,
      () => false
    );
    if (exists) {
      throw new InputError(
        `${resolved} already exists. Choose another path or set overwrite to true.`
      );
    }
  }
  return resolved;
}

export async function writeJsonFile(resolvedPath, data) {
  try {
    await writeFile(resolvedPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  } catch (err) {
    throw new InputError(`Could not write ${resolvedPath}: ${err.message}`);
  }
}

/** Loads a LinkML schema (YAML or JSON) from a file path or inline text. */
export async function loadLinkMLSchema({ linkml_path, linkml_text }, files = {}) {
  let text;
  let source;
  if (requireExactlyOne({ linkml_path, linkml_text }, "linkml_path", "linkml_text")) {
    const { resolved, bytes } = await readUserFile(linkml_path, files);
    text = decodeBytesToString(new Uint8Array(bytes));
    source = resolved;
  } else {
    text = linkml_text;
    source = "inline text";
  }

  let schema;
  try {
    schema = yaml.load(text);
  } catch (err) {
    throw new InputError(
      `The LinkML schema (${source}) is not valid YAML or JSON: ${err.message}`
    );
  }
  if (!schema || typeof schema !== "object" || (!schema.slots && !schema.classes)) {
    throw new InputError(
      `The document from ${source} does not look like a LinkML schema (no "slots" or "classes").`
    );
  }
  return schema;
}

function parseDelimitedText(text, delimiter) {
  const result = Papa.parse(text, {
    delimiter,
    header: true,
    skipEmptyLines: "greedy",
    transform: normalizeInvertedExclamationAsDegree,
    transformHeader: (header, index) =>
      normalizeInvertedExclamationAsDegree(
        header !== "" ? header : `header_empty_placeholder_${index}`
      )
  });
  return { headers: result.meta.fields ?? [], rows: result.data };
}

function checkDatasetSize(dataset) {
  const { source, headers, rows } = dataset;
  if (rows.length > MAX_DATASET_ROWS || headers.length > MAX_DATASET_COLUMNS) {
    throw new InputError(
      `${source} has ${rows.length.toLocaleString("en")} rows and ${headers.length.toLocaleString("en")} ` +
        `columns; the limits are ${MAX_DATASET_ROWS.toLocaleString("en")} rows and ` +
        `${MAX_DATASET_COLUMNS.toLocaleString("en")} columns. Split the file, or use a sample.`
    );
  }
  return dataset;
}

/** Reads a dataset from a CSV or TSV file or inline CSV text. */
export async function loadDataset({ dataset_path, dataset_csv }, files = {}) {
  if (!requireExactlyOne({ dataset_path, dataset_csv }, "dataset_path", "dataset_csv")) {
    if (Buffer.byteLength(dataset_csv) > MAX_FILE_BYTES) {
      throw new InputError(
        `The CSV text is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB. Pass a file path instead, or use a sample.`
      );
    }
    return checkDatasetSize({ source: "inline CSV", ...parseDelimitedText(dataset_csv, "") });
  }

  const { resolved, bytes } = await readUserFile(dataset_path, files);
  const ext = path.extname(resolved).toLowerCase();

  if (ext === ".csv" || ext === ".tsv" || ext === ".txt") {
    const text = decodeBytesToString(new Uint8Array(bytes));
    const delimiter = ext === ".tsv" ? "\t" : ext === ".csv" ? "," : "";
    return checkDatasetSize({ source: resolved, ...parseDelimitedText(text, delimiter) });
  }

  if (ext === ".xlsx" || ext === ".xls") {
    throw new InputError(
      "Excel files are not supported yet. Save the sheet as CSV (File > Save As > CSV UTF-8) " +
        "and pass that file instead."
    );
  }

  throw new InputError(`Unsupported dataset type "${ext || "(none)"}". Use .csv or .tsv.`);
}
