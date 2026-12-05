import { defineConfig, devices } from "@playwright/test";

// Each run starts its own Vite on its own port, so a run never tests another
// worktree's server. Give parallel runs distinct SEMA_E2E_PORTs.
const portOverride = process.env.SEMA_E2E_PORT;
const port = Number(portOverride ?? 4173);
const origin = `http://127.0.0.1:${port}`;

// SEMA_E2E_SHARD=<current>/<total> runs one contiguous share of the tests.
// CI splits every e2e leg in three (.github/workflows/ci.yml): unsplit, the
// suite's growth took the animation leg past 30 minutes (#167).
const shardOverride = process.env.SEMA_E2E_SHARD;
const shardMatch = shardOverride?.match(/^(\d+)\/(\d+)$/);
if (shardOverride && !shardMatch)
  throw new Error(
    `SEMA_E2E_SHARD "${shardOverride}" is not <current>/<total>, such as 1/3.`,
  );
const shard = shardMatch
  ? { current: Number(shardMatch[1]), total: Number(shardMatch[2]) }
  : null;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.e2e.ts",
  outputDir: `/tmp/sema-playwright-results${portOverride ? `-${port}` : ""}`,
  fullyParallel: true,
  // Concurrent full suites each defaulting to half the cores overload the
  // machine, and every report fills with slow-guard failures (#100's build).
  workers: process.env.SEMA_E2E_WORKERS
    ? Number(process.env.SEMA_E2E_WORKERS)
    : undefined,
  shard,
  // CI uploads the JSON report from every e2e job, and
  // scripts/ci-e2e-report.sh reads a run's failures and slowest tests from it.
  reporter: [
    ["line"],
    [
      "json",
      {
        outputFile: `/tmp/sema-playwright-report${portOverride ? `-${port}` : ""}.json`,
      },
    ],
  ],
  use: {
    baseURL: origin,
    ...devices["Desktop Chrome"],
    // A failed test keeps its trace in outputDir, which CI uploads, so a
    // CI-only failure shows where each action landed. #70's one failure left
    // only error-context.md, and nothing local reproduced it.
    trace: "retain-on-failure",
    // Tests stub every outside request; an unstubbed one fails here rather
    // than depending on what the real site serves CI runners.
    launchOptions: {
      args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    },
  },
  webServer: {
    command: `bun run dev --host 127.0.0.1 --port ${port} --strictPort`,
    // A placeholder client ID, so sign-in gets past "not configured" and
    // loads Google's script, which web/e2e/google-stub.ts stands in for.
    env: {
      SEMA_E2E_SERVER: "1",
      VITE_GOOGLE_CLIENT_ID: "e2e.apps.googleusercontent.com",
    },
    url: `${origin}/e2e/header-fixture.html`,
    reuseExistingServer: false,
  },
});
