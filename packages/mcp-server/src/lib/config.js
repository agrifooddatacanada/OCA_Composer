import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DEFAULT_BUNDLE_TIMEOUT_MS, OCA_REPOSITORY_API_URL } from "@oca-composer/oca-core";

export const DEFAULT_BUNDLE_SERVICE_URL = OCA_REPOSITORY_API_URL;
export { DEFAULT_BUNDLE_TIMEOUT_MS };
export const DEFAULT_VALIDATION_TIMEOUT_MS = 120000;

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

function readBundleServiceUrl(value) {
  if (value === undefined || value.trim() === "") return DEFAULT_BUNDLE_SERVICE_URL;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ConfigError(`OCA_REPOSITORY_API_URL is not a valid URL: "${value}".`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConfigError(`OCA_REPOSITORY_API_URL must be an http(s) URL, got "${value}".`);
  }
  return url.href.replace(/\/+$/, "");
}

function readMilliseconds(name, value, defaultValue) {
  if (value === undefined || value.trim() === "") return defaultValue;
  const milliseconds = Number(value);
  if (!Number.isInteger(milliseconds) || milliseconds <= 0) {
    throw new ConfigError(
      `${name} must be a positive whole number of milliseconds, got "${value}".`
    );
  }
  return milliseconds;
}

function readAllowedDir(entry, source) {
  const expanded = entry.startsWith("~") ? path.join(homedir(), entry.slice(1)) : entry;
  if (!path.isAbsolute(expanded)) {
    throw new ConfigError(`${source} must list absolute paths; "${entry}" is not one.`);
  }
  let real;
  try {
    real = realpathSync.native(expanded);
  } catch {
    throw new ConfigError(`${source} lists "${entry}", which does not exist.`);
  }
  if (!statSync(real).isDirectory()) {
    throw new ConfigError(`${source} lists "${entry}", which is not a folder.`);
  }
  return real;
}

/**
 * The real paths of the folders in OCA_ALLOWED_DIRS (separated like PATH: ":" on macOS and
 * Linux, ";" on Windows) and in the server's arguments, or null when file access is not
 * restricted.
 */
function readAllowedDirs(value, args) {
  const fromEnv = (value ?? "")
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => readAllowedDir(entry, "OCA_ALLOWED_DIRS"));
  const fromArgs = args
    .filter((arg) => arg.trim() !== "")
    .map((arg) => readAllowedDir(arg, "The Allowed folders setting"));
  const dirs = [...new Set([...fromEnv, ...fromArgs])];
  return dirs.length > 0 ? dirs : null;
}

/**
 * Server settings from environment variables, set in the MCP client's server config. Any
 * arguments are extra allowed folders (the Claude Desktop extension passes them this way).
 */
export function readConfig(env = process.env, args = []) {
  return {
    bundleServiceUrl: readBundleServiceUrl(env.OCA_REPOSITORY_API_URL),
    bundleTimeoutMs: readMilliseconds(
      "OCA_BUNDLE_TIMEOUT_MS",
      env.OCA_BUNDLE_TIMEOUT_MS,
      DEFAULT_BUNDLE_TIMEOUT_MS
    ),
    allowedDirs: readAllowedDirs(env.OCA_ALLOWED_DIRS, args),
    validationTimeoutMs: readMilliseconds(
      "OCA_VALIDATION_TIMEOUT_MS",
      env.OCA_VALIDATION_TIMEOUT_MS,
      DEFAULT_VALIDATION_TIMEOUT_MS
    )
  };
}
