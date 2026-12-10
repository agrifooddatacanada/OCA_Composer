import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { access, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../dist/server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(here, "fixtures", name);

const clients = [];
let tmp;
let allowed;
let outside;

async function connect(config) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer({ config }).connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  clients.push(client);
  return async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    const { text } = result.content[0];
    return result.isError ? { error: text } : JSON.parse(text);
  };
}

const exists = (file) =>
  access(file).then(
    () => true,
    () => false
  );

let restricted;
let unrestricted;

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(tmpdir(), "oca-mcp-hardening-")));
  allowed = path.join(tmp, "allowed");
  outside = path.join(tmp, "outside");
  await mkdir(allowed);
  await mkdir(outside);
  await copyFile(fixture("trial_package.json"), path.join(allowed, "trial_package.json"));
  await copyFile(fixture("trial_data.csv"), path.join(allowed, "trial_data.csv"));
  await copyFile(fixture("trial_data.csv"), path.join(outside, "secret.csv"));
  await symlink(path.join(outside, "secret.csv"), path.join(allowed, "secret-link.csv"));
  await symlink(outside, path.join(allowed, "link-out"));

  restricted = await connect({ allowedDirs: [allowed] });
  unrestricted = await connect({});
});

after(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await rm(tmp, { recursive: true, force: true });
});

describe("allowed folders", () => {
  test("reads and writes inside the allowed folders", async () => {
    const report = await restricted("validate_dataset", {
      package_path: path.join(allowed, "trial_package.json"),
      dataset_path: path.join(allowed, "trial_data.csv")
    });
    assert.equal(report.rows_checked, 4);

    const draftPath = path.join(allowed, "draft.json");
    const draft = await restricted("infer_schema_from_dataset", {
      dataset_path: path.join(allowed, "trial_data.csv"),
      output_path: draftPath
    });
    assert.equal(draft.written_to, draftPath);
    assert.ok(await exists(draftPath));
  });

  test("refuses files outside them, however the path gets there", async () => {
    const datasetPaths = [
      path.join(outside, "secret.csv"),
      path.join(allowed, "..", "outside", "secret.csv"),
      path.join(allowed, "secret-link.csv"),
      path.join(allowed, "link-out", "secret.csv"),
      fixture("trial_data.csv")
    ];
    const results = await Promise.all(
      datasetPaths.map((datasetPath) =>
        restricted("infer_schema_from_dataset", { dataset_path: datasetPath })
      )
    );
    results.forEach((result, i) => {
      assert.match(result.error, /is outside the folders this server may use/, datasetPaths[i]);
      assert.match(result.error, /OCA_ALLOWED_DIRS/);
    });
    const pkg = await restricted("inspect_oca_package", { package_path: fixture("trial_package.json") });
    assert.match(pkg.error, /is outside the folders/);
  });

  test("refuses to write outside them", async () => {
    const outputPaths = [
      path.join(outside, "draft.json"),
      path.join(allowed, "link-out", "draft.json"),
      path.join(allowed, "..", "outside", "draft.json")
    ];
    const results = await Promise.all(
      outputPaths.map((outputPath) =>
        restricted("infer_schema_from_dataset", { dataset_csv: "a\n1\n", output_path: outputPath })
      )
    );
    results.forEach((result, i) => {
      assert.match(result.error, /is outside the folders this server may use/, outputPaths[i]);
    });
    assert.equal(await exists(path.join(outside, "draft.json")), false);

    const missing = await restricted("infer_schema_from_dataset", {
      dataset_csv: "a\n1\n",
      output_path: path.join(allowed, "nope", "draft.json")
    });
    assert.match(missing.error, /folder .* does not exist/);
  });

  test("inline data still works, and without the setting nothing is restricted", async () => {
    const inline = await restricted("validate_dataset", {
      package_json: await readFile(fixture("trial_package.json"), "utf8"),
      dataset_csv: "bird_id\nAB123\n"
    });
    assert.equal(inline.passed, true);

    const report = await unrestricted("validate_dataset", {
      package_path: fixture("trial_package.json"),
      dataset_path: path.join(outside, "secret.csv")
    });
    assert.equal(report.rows_checked, 4);
  });
});

describe("dataset size limits", () => {
  test("refuses datasets with too many columns or rows", async () => {
    const wide = Array.from({ length: 2001 }, (_, i) => `c${i}`).join(",");
    const tooWide = await unrestricted("infer_schema_from_dataset", { dataset_csv: `${wide}\n` });
    assert.match(tooWide.error, /has 0 rows and 2,001 columns; the limits are 500,000 rows and 2,000 columns/);

    const tallPath = path.join(tmp, "tall.csv");
    await writeFile(tallPath, `a\n${"1\n".repeat(500001)}`);
    const tooTall = await unrestricted("infer_schema_from_dataset", { dataset_path: tallPath });
    assert.match(tooTall.error, /has 500,001 rows and 1 columns/);
    assert.match(tooTall.error, /Split the file, or use a sample/);
  });
});

describe("validation time limit", () => {
  test("stops a format rule that takes too long and keeps the server responsive", async () => {
    const slow = await connect({ validationTimeoutMs: 500 });
    const pkg = JSON.parse(await readFile(fixture("trial_package.json"), "utf8"));
    pkg.oca_bundle.bundle.overlays.format.attribute_formats.bird_id = "^(a+)+$";

    const started = Date.now();
    const result = await slow("validate_dataset", {
      package_json: JSON.stringify(pkg),
      dataset_csv: `bird_id\n${"a".repeat(40)}!\n`
    });
    assert.match(result.error, /Validation took longer than 0\.5 seconds and was stopped/);
    assert.match(result.error, /OCA_VALIDATION_TIMEOUT_MS/);
    assert.ok(Date.now() - started < 5000);

    const units = await slow("search_ucum_units", { query: "kg" });
    assert.equal(units.results[0].code, "kg");
  });
});
