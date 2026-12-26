import { execFileSync } from "node:child_process";
import { defineConfig, loadEnv } from "vite";
import solid from "vite-plugin-solid";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // A build is named by its commit and dated by the commit time, so rebuilding the
  // same commit yields the same version.json and deploys don't re-upload it.
  let build: string;
  let builtAt: string;
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    build = git("rev-parse", "--short", "HEAD");
    builtAt = new Date(git("log", "-1", "--format=%cI", "HEAD")).toISOString();
  } catch {
    build = String(Date.now());
    builtAt = new Date().toISOString();
  }
  return {
    define: {
      __SEMA_BUILD__: JSON.stringify(build),
      __SEMA_BUILT_AT__: JSON.stringify(builtAt),
    },
    plugins: [
      solid(),
      {
        name: "sema-version",
        apply: "build",
        generateBundle() {
          this.emitFile({
            type: "asset",
            fileName: "version.json",
            source: JSON.stringify({ build, builtAt }),
          });
        },
      },
      {
        name: "reader-media-fixtures",
        apply: "serve",
        configureServer(server) {
          server.middlewares.use((request, _response, next) => {
            if (request.url?.startsWith("/media/e2e/")) {
              request.url = request.url.slice("/media".length);
            }
            next();
          });
        },
      },
    ],
    server: {
      proxy: { "/api": env.SEMA_API_ORIGIN || "http://localhost:8787" },
      // An e2e run serves the code it started with, so an edit made during
      // the run can't hot-reload into a test that is measuring the page.
      // It also keeps the browser from caching: Chromium holds a 2 MB shared
      // memory buffer for each response it reloads through its HTTP cache until
      // a garbage collection, about 210 MB for each repeat load of the header
      // fixture's modules, and Playwright puts that memory in /tmp. Full local
      // suites filled /tmp, and requests failed with
      // net::ERR_INSUFFICIENT_RESOURCES (#168). Pages under page.route were
      // spared, as routing turns the cache off.
      ...(env.SEMA_E2E_SERVER
        ? {
            hmr: false,
            watch: null,
            headers: { "Cache-Control": "no-store" },
          }
        : {}),
    },
    build: { target: "es2022" },
    test: { environment: "node" },
  };
});
