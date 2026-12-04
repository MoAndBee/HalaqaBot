/**
 * Builds and uploads the bot's Worker Preview for a branch. Workers Builds runs
 * this as the bot Worker's preview command (see "Previews" in the README):
 *
 *   bun packages/bot/scripts/build-preview.ts
 *
 * 1. Pushes the branch's Convex functions to its own Convex preview deployment
 *    with a preview deploy key. Shared dev backends are rejected. The web app
 *    is built against that deployment.
 * 2. Uploads the Preview with `wrangler preview`: the bot in preview mode (it
 *    handles updates without a queue and talks to the simulator's Preview of
 *    the same branch; see src/preview.ts), serving the web app too.
 *
 * Build variables: CONVEX_DEPLOY_KEY. Secrets on the bot's Preview base config:
 * BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET (the simulator's SIM_BOT_TOKEN and
 * SIM_WEBHOOK_SECRET) and CONVEX_AUTH_PRIVATE_KEY.
 */
import path from "node:path";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const ROOT = path.resolve(import.meta.dir, "../../..");
const BOT_DIR = path.join(ROOT, "packages/bot");
const DB_DIR = path.join(ROOT, "packages/db");
const WEB_DIR = path.join(ROOT, "packages/web");
const OUT_DIR = path.join(BOT_DIR, ".preview");

/** The simulated world's channel and scratch group (packages/testing/src/world.ts). */
export const SIMULATED_CHANNEL_ID = -1001000000001;
export const SIMULATED_SCRATCH_CHAT_ID = -1001000000003;

/** Stable branch identity, including branches that normalize to the same text. */
export function convexPreviewName(branch: string): string {
  const prefix = branch.replace(/[^a-zA-Z0-9-]/g, "-").toLowerCase()
    .slice(0, 40).replace(/^-+|-+$/g, "") || "branch";
  return `${prefix}-${createHash("sha256").update(branch).digest("hex").slice(0, 12)}`;
}

/** Only an explicitly local preview may use the developer's own dev key. */
export function previewDeploymentForKey(deployKey: string, allowLocalDev = false):
  { kind: "preview" } | { kind: "dev"; name: string } {
  if (deployKey.startsWith("preview:")) return { kind: "preview" };
  const deployment = deployKey.match(/^dev:([a-z0-9-]+)\|/)?.[1];
  if (deployment && allowLocalDev) return { kind: "dev", name: deployment };
  throw new Error(
    "Cloud previews require an isolated Convex preview deployment and a preview deploy key. " +
    "Shared dev and production keys are not supported. For personal testing, use the local preview command with your own dev key.",
  );
}

async function run(cmd: string[], cwd: string, env: Record<string, string | undefined> = {}): Promise<string> {
  const proc = Bun.spawn(cmd, { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  process.stderr.write(err);
  if (code !== 0) throw new Error(`${cmd.slice(0, 3).join(" ")} failed (${code}):\n${out}`);
  return out;
}

/**
 * Pushes the Convex functions for `previewName` and builds the web app against
 * that deployment, same-origin with the bot. Returns the deployment's URL.
 */
export async function deployConvexAndBuildWebApp(
  previewName: string,
  deployKey: string,
  options: { local?: boolean } = {},
): Promise<string> {
  // Validate before creating files or running Convex: a rejected key must not
  // publish a branch's code over another preview or developer's backend.
  const deployment = previewDeploymentForKey(deployKey, options.local);
  mkdirSync(OUT_DIR, { recursive: true });
  const urlFile = path.join(OUT_DIR, "convex-url");
  const webBuild = `cd ${WEB_DIR} && bunx vite build && printenv VITE_CONVEX_URL > ${urlFile}`;
  const env = { CONVEX_DEPLOY_KEY: deployKey, VITE_BOT_API_URL: "" };

  if (deployment.kind === "preview") {
    // `convex deploy --cmd` runs before Convex generates convex/_generated
    // (not in git) and pushes, so the web app can't be built there: --cmd
    // only records the preview deployment's URL, and the web app is built
    // once the deploy is done. It gets a script path, not a command: on
    // Workers Builds the CLI's arguments were split again at spaces, so a
    // command with spaces failed with "too many arguments for 'deploy'".
    const recordUrl = path.join(OUT_DIR, "record-convex-url.sh");
    writeFileSync(recordUrl, `#!/bin/sh\nset -e\nprintenv VITE_CONVEX_URL > "${urlFile}"\n`, { mode: 0o755 });
    // Its own deployment, created on first push. CONVEX_AUTH_JWKS comes from
    // the Convex project's default environment variables for previews.
    await run(
      ["bunx", "convex", "deploy", "--preview-create", previewName, "--typecheck", "disable",
        "--cmd-url-env-var-name", "VITE_CONVEX_URL", "--cmd", recordUrl],
      DB_DIR,
      env,
    );
    const convexUrl = readFileSync(urlFile, "utf8").trim();
    await run(["bunx", "vite", "build"], WEB_DIR, { VITE_CONVEX_URL: convexUrl, VITE_BOT_API_URL: "" });
    return convexUrl;
  }
  // Only the explicit local command opts into a personal dev deployment.
  const convexUrl = `https://${deployment.name}.convex.cloud`;
  await run(["bunx", "convex", "dev", "--once", "--typecheck", "disable"], DB_DIR, env);
  await run(["sh", "-c", webBuild], ROOT, { VITE_CONVEX_URL: convexUrl, VITE_BOT_API_URL: "" });
  return convexUrl;
}

/** The bot in preview mode, serving the web app; settings beyond the Worker's own. */
export function previewConfig(vars: Record<string, string> = {}) {
  return {
    name: "halaqabot",
    main: path.join(BOT_DIR, "src/worker.ts"),
    compatibility_date: "2026-09-01",
    compatibility_flags: ["nodejs_compat", "global_fetch_strictly_public"],
    workers_dev: true,
    rules: [{ type: "Data", globs: ["**/*.jpeg"], fallthrough: true }],
    assets: {
      directory: path.join(WEB_DIR, "dist"),
      not_found_handling: "single-page-application",
      run_worker_first: ["/api/*", "/telegram", "/preview/*"],
    },
    observability: { enabled: true },
    previews: {
      vars: {
        PREVIEW_WORKER_NAME: "halaqabot",
        PREVIEW_SIMULATOR_NAME: "halaqabot-sim",
        // The fake Groq ignores it.
        GROQ_API_KEY: "simulated",
        CHANNEL_ID: String(SIMULATED_CHANNEL_ID),
        FORWARD_CHAT_ID: String(SIMULATED_SCRATCH_CHAT_ID),
        ...vars,
      },
    },
  };
}

if (import.meta.main) {
  const branch = process.env.WORKERS_CI_BRANCH;
  const deployKey = process.env.CONVEX_DEPLOY_KEY;
  if (!branch || !deployKey) throw new Error("Needs WORKERS_CI_BRANCH (set by Workers Builds) and CONVEX_DEPLOY_KEY");

  console.log(`Convex and the web app for ${branch}…`);
  const convexUrl = await deployConvexAndBuildWebApp(convexPreviewName(branch), deployKey);
  console.log(`Convex: ${convexUrl}`);

  const configFile = path.join(OUT_DIR, "wrangler.json");
  writeFileSync(configFile, JSON.stringify(previewConfig(), null, 2));
  console.log(`Uploading the Preview…`);
  const out = await run(
    ["bunx", "wrangler", "preview", "--config", configFile, "--var", `CONVEX_URL:${convexUrl}`],
    BOT_DIR,
  );
  console.log(out);
}
