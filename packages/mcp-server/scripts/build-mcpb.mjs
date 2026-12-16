// Builds the Claude Desktop extension, dist/oca-composer-<version>.mcpb. The server is bundled
// with all its dependencies into one file (an extension can't install packages), the manifest's
// version and tools are filled in from package.json and the bundled server, and mcpb validates
// and packs it. The packed file is then unpacked outside the repository and started the way
// Claude Desktop starts it, from the manifest's mcp_config.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { build } from "esbuild";
import { bundleOcaCore } from "./bundleOcaCore.mjs";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const stageDir = path.join(packageDir, "dist/mcpb");
const { version } = JSON.parse(await readFile(path.join(packageDir, "package.json"), "utf8"));
const outFile = path.join(packageDir, `dist/oca-composer-${version}.mcpb`);
const trialPackage = path.join(packageDir, "test/fixtures/trial_package.json");

const firstSentence = (text) => text.split(/(?<=\.)\s|\n/)[0];
const mcpb = (args) => execFileSync("npx", ["--no", "mcpb", ...args], { stdio: "inherit" });

async function withClient(command, args, use) {
  const client = new Client({ name: "mcpb-check", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command, args, env: {}, stderr: "inherit" }));
  try {
    return await use(client);
  } finally {
    await client.close();
  }
}

/** Starts an installed extension as Claude Desktop does, limited to one folder, and checks it. */
async function checkInstalled(installDir) {
  const { server } = JSON.parse(await readFile(path.join(installDir, "manifest.json"), "utf8"));
  const allowed = await realpath(await mkdtemp(path.join(tmpdir(), "oca-mcpb-allowed-")));
  await copyFile(trialPackage, path.join(allowed, "trial_package.json"));
  /* eslint-disable no-template-curly-in-string -- mcp_config placeholders Claude Desktop fills in */
  const args = server.mcp_config.args.map((arg) =>
    arg === "${user_config.allowed_directories}" ? allowed : arg.replace("${__dirname}", installDir)
  );
  /* eslint-enable no-template-curly-in-string */
  try {
    await withClient(process.execPath, args, async (client) => {
      assert.equal((await client.listTools()).tools.length, 8, "expected 8 tools");
      assert.equal((await client.listPrompts()).prompts.length, 2, "expected 2 prompts");

      const report = await client.callTool({
        name: "validate_dataset",
        arguments: {
          package_path: path.join(allowed, "trial_package.json"),
          dataset_csv: "bird_id,live_weight\nAB123,150\nnope,3999.5\n"
        }
      });
      assert.equal(report.isError, undefined, report.content[0].text);
      assert.equal(
        JSON.parse(report.content[0].text).error_count,
        1,
        "validation runs in a worker loaded from the bundled file"
      );

      const outside = await client.callTool({
        name: "inspect_oca_package",
        arguments: { package_path: trialPackage }
      });
      assert.equal(outside.isError, true, "files outside the allowed folder are refused");
      assert.match(outside.content[0].text, /outside the folders this server may use/);
    });
  } finally {
    await rm(allowed, { recursive: true, force: true });
  }
}

await rm(stageDir, { recursive: true, force: true });
await mkdir(path.join(stageDir, "server"), { recursive: true });

// .mjs because the extension has no package.json saying "type": "module".
const serverFile = path.join(stageDir, "server/index.mjs");
await build({
  entryPoints: [path.join(packageDir, "src/index.js")],
  outfile: serverFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  plugins: [bundleOcaCore],
  // Some bundled CommonJS dependencies call require() for Node built-ins.
  banner: {
    js: "import { createRequire as __createRequire } from \"node:module\"; const require = __createRequire(import.meta.url);"
  },
  logLevel: "warning"
});

const tools = await withClient(process.execPath, [serverFile], async (client) =>
  (await client.listTools()).tools.map(({ name, description }) => ({
    name,
    description: firstSentence(description)
  }))
);

const manifest = JSON.parse(await readFile(path.join(packageDir, "mcpb/manifest.json"), "utf8"));
await writeFile(
  path.join(stageDir, "manifest.json"),
  `${JSON.stringify({ ...manifest, version, tools }, null, 2)}\n`
);
await copyFile(path.join(packageDir, "LICENSE"), path.join(stageDir, "LICENSE"));

mcpb(["validate", path.join(stageDir, "manifest.json")]);
await rm(outFile, { force: true });
mcpb(["pack", stageDir, outFile]);

const installDir = await mkdtemp(path.join(tmpdir(), "oca-mcpb-install-"));
try {
  mcpb(["unpack", outFile, installDir]);
  await checkInstalled(await realpath(installDir));
} finally {
  await rm(installDir, { recursive: true, force: true });
}
console.log(`Built ${path.relative(packageDir, outFile)}: installed copy answered with ${tools.length} tools, limited to the allowed folder`);
