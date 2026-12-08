import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const srcDir = path.join(rootDir, "src");
const outDir = path.join(rootDir, "artifacts");

function collectSolFiles(dir, base = "") {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = {};
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      Object.assign(files, collectSolFiles(fullPath, relPath));
    } else if (entry.name.endsWith(".sol")) {
      files[`src/${relPath}`] = { content: fs.readFileSync(fullPath, "utf8") };
    }
  }
  return files;
}

const sources = collectSolFiles(srcDir);

const input = {
  language: "Solidity",
  sources,
  settings: {
    optimizer: { enabled: true, runs: 200 },
    viaIR: true,
    evmVersion: "cancun",
    outputSelection: {
      "*": {
        "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"]
      }
    }
  }
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));

let hasErrors = false;
if (output.errors) {
  for (const err of output.errors) {
    const prefix = err.severity === "error" ? "ERROR" : "WARN";
    console.error(`[${prefix}] ${err.formattedMessage}`);
    if (err.severity === "error") hasErrors = true;
  }
}

if (hasErrors) {
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });

let count = 0;
for (const [fileName, contracts] of Object.entries(output.contracts)) {
  for (const [contractName, artifact] of Object.entries(contracts)) {
    const bytecode = artifact.evm?.bytecode?.object ?? "";
    if (!bytecode) continue;
    fs.writeFileSync(
      path.join(outDir, `${contractName}.json`),
      JSON.stringify(
        {
          contractName,
          sourceName: fileName,
          abi: artifact.abi,
          bytecode: `0x${bytecode}`
        },
        null,
        2
      )
    );
    count++;
    console.log(`Compiled ${contractName} (${Math.round(bytecode.length / 2)} bytes)`);
  }
}

console.log(`Successfully compiled ${count} contracts to ${outDir}`);
