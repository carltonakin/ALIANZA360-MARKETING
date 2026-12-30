// SmarterASP expects a JavaScript entry file at the deployment root.
// Environment variables supplied by IIS take precedence over a local .env.
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { startProduction } from "./scripts/start-production.mjs";

try {
  loadEnvFile(fileURLToPath(new URL("./.env", import.meta.url)));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

startProduction();
