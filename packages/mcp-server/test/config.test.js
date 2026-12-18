import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ConfigError,
  DEFAULT_BUNDLE_SERVICE_URL,
  DEFAULT_BUNDLE_TIMEOUT_MS,
  DEFAULT_VALIDATION_TIMEOUT_MS,
  readConfig
} from "../dist/lib/config.js";

const DEFAULTS = {
  bundleServiceUrl: DEFAULT_BUNDLE_SERVICE_URL,
  bundleTimeoutMs: DEFAULT_BUNDLE_TIMEOUT_MS,
  allowedDirs: null,
  validationTimeoutMs: DEFAULT_VALIDATION_TIMEOUT_MS
};

let tmp;

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(tmpdir(), "oca-mcp-config-")));
  await mkdir(path.join(tmp, "data"));
  await mkdir(path.join(tmp, "out"));
  await writeFile(path.join(tmp, "file.txt"), "");
});

after(() => rm(tmp, { recursive: true, force: true }));

describe("readConfig", () => {
  test("defaults to the hosted bundle service used by OCA Composer", () => {
    assert.equal(DEFAULT_BUNDLE_SERVICE_URL, "https://api.adc.oca-repo.semanticengine.org");
    assert.deepEqual(readConfig({}), DEFAULTS);
    assert.deepEqual(
      readConfig({
        OCA_REPOSITORY_API_URL: " ",
        OCA_BUNDLE_TIMEOUT_MS: "",
        OCA_ALLOWED_DIRS: " ",
        OCA_VALIDATION_TIMEOUT_MS: ""
      }),
      DEFAULTS
    );
  });

  test("reads a custom service URL and timeouts", () => {
    assert.deepEqual(
      readConfig({
        OCA_REPOSITORY_API_URL: "http://localhost:8000/",
        OCA_BUNDLE_TIMEOUT_MS: "5000",
        OCA_VALIDATION_TIMEOUT_MS: "9000"
      }),
      {
        ...DEFAULTS,
        bundleServiceUrl: "http://localhost:8000",
        bundleTimeoutMs: 5000,
        validationTimeoutMs: 9000
      }
    );
  });

  test("rejects bad values with the variable name", () => {
    assert.throws(() => readConfig({ OCA_REPOSITORY_API_URL: "not a url" }), {
      name: "ConfigError",
      message: /OCA_REPOSITORY_API_URL is not a valid URL/
    });
    assert.throws(() => readConfig({ OCA_REPOSITORY_API_URL: "ftp://example.org" }), ConfigError);
    for (const name of ["OCA_BUNDLE_TIMEOUT_MS", "OCA_VALIDATION_TIMEOUT_MS"]) {
      for (const value of ["0", "-1", "1.5", "soon"]) {
        assert.throws(() => readConfig({ [name]: value }), {
          message: new RegExp(`${name} must be a positive whole number`)
        });
      }
    }
  });

  test("reads allowed folders as real paths, separated like PATH", () => {
    const value = [path.join(tmp, "data"), `${path.join(tmp, "out")}/../out/`].join(path.delimiter);
    assert.deepEqual(readConfig({ OCA_ALLOWED_DIRS: value }).allowedDirs, [
      path.join(tmp, "data"),
      path.join(tmp, "out")
    ]);
  });

  test("adds allowed folders passed as arguments, without duplicates", () => {
    const data = path.join(tmp, "data");
    const out = path.join(tmp, "out");
    assert.deepEqual(readConfig({}, [data, " "]).allowedDirs, [data]);
    assert.deepEqual(readConfig({ OCA_ALLOWED_DIRS: data }, [out, `${data}/`]).allowedDirs, [
      data,
      out
    ]);
    assert.equal(readConfig({}, []).allowedDirs, null);
    assert.throws(() => readConfig({}, [path.join(tmp, "nope")]), {
      message: /The Allowed folders setting lists ".*nope", which does not exist/
    });
  });

  test("rejects allowed folders that are relative, missing or files", () => {
    assert.throws(() => readConfig({ OCA_ALLOWED_DIRS: "data" }), {
      message: /must list absolute paths; "data" is not one/
    });
    assert.throws(() => readConfig({ OCA_ALLOWED_DIRS: path.join(tmp, "nope") }), {
      message: /which does not exist/
    });
    assert.throws(() => readConfig({ OCA_ALLOWED_DIRS: path.join(tmp, "file.txt") }), {
      message: /which is not a folder/
    });
  });
});
