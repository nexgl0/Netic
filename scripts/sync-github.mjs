import { execSync } from "node:child_process";

const args = process.argv.slice(2);
const skipTests = args.includes("--no-test");
const msgArg = args.find((a) => !a.startsWith("--"));
const commitMsg = msgArg || `chore: sync Netic updates (${new Date().toISOString().slice(0, 16).replace("T", " ")}Z)`;
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

function run(cmd, opts = {}) {
  return execSync(cmd, { stdio: "inherit", ...opts });
}

function capture(cmd) {
  return execSync(cmd, { encoding: "utf8" }).trim();
}

const status = capture("git status --porcelain");
if (!status) {
  console.log("[Netic Sync] Working tree is clean — nothing to commit or push.");
  process.exit(0);
}

// 1. Stage all non-ignored files
run("git add -A");

// 2. Hard secret-leak check before committing
const stagedFiles = capture("git diff --cached --name-only").split(/\r?\n/).filter(Boolean);
const forbidden = stagedFiles.filter((f) => /(^|\/)\.env($|\.(?!example$))/i.test(f));
if (forbidden.length > 0) {
  console.error(`[Netic Sync] BLOCKED: Refusing to commit secret env files: ${forbidden.join(", ")}`);
  run("git reset");
  process.exit(1);
}

const stagedDiff = capture("git diff --cached");
if (/(PRIVATE_KEY\s*=\s*0x[0-9a-fA-F]{64}|gho_[A-Za-z0-9]{20,})/.test(stagedDiff)) {
  console.error("[Netic Sync] BLOCKED: Potential private key or GitHub token detected in staged diff.");
  run("git reset");
  process.exit(1);
}

// 3. Verify build & tests unless --no-test
if (!skipTests) {
  console.log("[Netic Sync] Running build & test verification...");
  run(`${npmCmd} run test -w @epb/sdk`);
  run(`${npmCmd} run test -w @epb/contracts`);
  run(`${npmCmd} run test -w @epb/solver`);
  run(`${npmCmd} run build -w @epb/web`);
}

// 4. Commit and push to origin/main
console.log(`[Netic Sync] Committing: ${commitMsg}`);
run(`git commit -m ${JSON.stringify(commitMsg)}`);
console.log("[Netic Sync] Pushing to origin/main...");
run("git push origin main");
console.log("[Netic Sync] Synced cleanly to https://github.com/nexgl0/Netic");
