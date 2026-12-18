import { fileURLToPath } from "node:url";

// oca-core is plain ESM source with extensionless relative imports (written for webpack and
// Jest), which Node cannot load directly, so it is always bundled into the server.
const ocaCoreEntry = fileURLToPath(new URL("../../oca-core/src/index.js", import.meta.url));

export const bundleOcaCore = {
  name: "bundle-oca-core",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^@oca-composer\/oca-core$/ }, () => ({
      path: ocaCoreEntry
    }));
  }
};
