// Checks the package as customers get it: packs it like `npm publish`, installs the tarball in
// an empty project, audits what that installs, and drives the installed command over stdio.
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const EXPECTED_FILES = ["LICENSE", "README.md", "dist/index.js", "package.json"];

const npm = (args, cwd) =>
  execFileSync("npm", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const smokeTest = `
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: path.resolve("node_modules/.bin/oca-composer-mcp"),
  stderr: "pipe"
});
const client = new Client({ name: "package-check", version: "0.0.0" });
await client.connect(transport);
try {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 8, "expected 8 tools");
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, undefined, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const units = await call("search_ucum_units", { query: "kg" });
  assert.equal(units.results[0].code, "kg");
  const draft = await call("infer_schema_from_dataset", { dataset_csv: "id,count\\nA,1\\nB,2\\n" });
  assert.deepEqual(draft.check.errors, []);
  const spec = await call("validate_schema_spec", { spec: draft.draft_spec });
  assert.equal(spec.valid, true);
  const report = await call("validate_dataset", {
    package_path: path.resolve("trial_package.json"),
    dataset_csv: "bird_id,live_weight\\nAB123,150\\nnope,3999.5\\n"
  });
  assert.equal(report.error_count, 1, "validation runs in a worker loaded from the installed file");
  console.log("Installed server answered: " + tools.length + " tools");
} finally {
  await client.close();
}
`;

const tmp = await mkdtemp(path.join(tmpdir(), "oca-mcp-package-"));
try {
  const [{ filename, files }] = JSON.parse(
    npm(["pack", "--json", "--pack-destination", tmp], packageDir)
  );
  const packed = files.map((file) => file.path).sort();
  if (JSON.stringify(packed) !== JSON.stringify(EXPECTED_FILES)) {
    throw new Error(
      `The package contains ${packed.join(", ")}; expected ${EXPECTED_FILES.join(", ")}.`
    );
  }
  console.log(`Packed ${filename}: ${packed.join(", ")}`);

  const consumer = path.join(tmp, "consumer");
  await mkdir(consumer);
  await writeFile(
    path.join(consumer, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" })
  );
  npm(["install", "--no-fund", "--no-audit", path.join(tmp, filename)], consumer);
  console.log(`Installed in an empty project (${(await readdir(path.join(consumer, "node_modules"))).length} packages)`);

  try {
    npm(["audit", "--omit=dev", "--audit-level=high"], consumer);
    console.log("Audit: no high or critical vulnerabilities");
  } catch (err) {
    process.stdout.write(err.stdout ?? "");
    throw new Error("The installed package has high or critical vulnerabilities.");
  }

  await writeFile(path.join(consumer, "smoke.mjs"), smokeTest);
  await copyFile(
    path.join(packageDir, "test/fixtures/trial_package.json"),
    path.join(consumer, "trial_package.json")
  );
  execFileSync(process.execPath, ["smoke.mjs"], { cwd: consumer, stdio: "inherit" });
} finally {
  await rm(tmp, { recursive: true, force: true });
}
