import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const ROOT_ENV_PATH = path.join(REPO_ROOT, ".env");
export const WEB_ENV_LOCAL_PATH = path.join(REPO_ROOT, "apps", "web", ".env.local");

export function loadEnvFile(envPath = ROOT_ENV_PATH) {
  const result = {};
  if (!fs.existsSync(envPath)) return result;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    result[key] = val;
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
  return result;
}

export function upsertEnvVars(envPath, updates) {
  let content = "";
  if (fs.existsSync(envPath)) {
    content = fs.readFileSync(envPath, "utf8");
  } else if (envPath === ROOT_ENV_PATH && fs.existsSync(path.join(REPO_ROOT, ".env.example"))) {
    content = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
  }

  const lines = content ? content.split(/\r?\n/) : [];
  const seen = new Set();

  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return line;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) return line;
    const key = trimmed.slice(0, eqIdx).trim();
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      seen.add(key);
      return `${key}=${updates[key]}`;
    }
    return line;
  });

  for (const [key, val] of Object.entries(updates)) {
    if (!seen.has(key)) {
      nextLines.push(`${key}=${val}`);
    }
  }

  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  fs.writeFileSync(envPath, nextLines.join("\n").replace(/\n*$/, "\n"), "utf8");
}
