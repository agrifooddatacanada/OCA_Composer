import { build } from "esbuild";
import { bundleOcaCore } from "./scripts/bundleOcaCore.mjs";

// Every npm package stays external and is resolved from node_modules at runtime.
// lib modules are built as entry points too so tests can import them from dist.
await build({
  entryPoints: ["src/index.js", "src/server.js", "src/lib/*.js"],
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external",
  plugins: [bundleOcaCore],
  sourcemap: true,
  logLevel: "warning"
});
