import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";
import { configDefaults } from "vitest/config";
import { visualizer } from "rollup-plugin-visualizer";

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    tsconfigPaths(),
    // Only runs for `vite build` (never `vite dev`/vitest), and only emits
    // when ANALYZE=1 is set — this must never add overhead to the actual
    // deploy build. Writes to .bundle-stats/ at the repo root (gitignored),
    // deliberately NOT inside dist/ — that directory is uploaded to
    // production as-is by scripts/deploy.sh, and a bundle breakdown is not
    // something to publish on the live site.
    mode === "production" &&
      process.env.ANALYZE === "1" &&
      visualizer({
        filename: ".bundle-stats/stats.html",
        gzipSize: true,
        brotliSize: true,
        template: "treemap",
      }),
  ].filter(Boolean),
  server: {
    watch: {
      // The dev server watches the whole repo by default, which includes
      // the Java backend's build output. Maven rewrites target/ during
      // every compile, and chokidar's watcher died with EBUSY on a
      // migration file mid-write — taking the frontend down every time
      // `mvnw test` ran. Nothing under billing-backend is a frontend
      // source. The backup dumps at the repo root are large and inert.
      ignored: [
        "**/billing-backend/**",
        "**/firestore-backup-*/**",
        "**/full-wipe-backup-*/**",
        "**/*.sql",
      ],
    },
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks: {
          // Keep React in main vendor chunk
          vendor: ["react", "react-dom"],
          "vendor-router": ["react-router-dom"],
          "vendor-heroui": [
            "@heroui/react",
            "@heroui/system",
            "@heroui/theme",
            "@heroui/modal",
            "@heroui/select",
          ],
          "vendor-firebase": [
            "firebase/app",
            "firebase/auth",
            "firebase/firestore",
          ],
          "vendor-charts": ["chart.js", "react-chartjs-2"],
          "vendor-utils": ["date-fns", "crypto-js", "clsx", "uuid"],
          // react-icons/io5 bundles every icon in the set as one file (not
          // split per-export), and 137 files across the app import from it.
          // Left unlisted, Rollup's automatic chunking hoists that whole
          // ~828KB module into the main entry chunk (the one every page
          // load must fetch before the app shell renders), since nearly
          // every lazy route needs some icon from it. Isolating it here
          // makes it its own chunk instead: same total bytes over a full
          // session, but it loads in parallel with (not blocking) the
          // entry chunk, and its content hash stays stable across most
          // deploys so returning users re-fetch it far less often.
          "vendor-icons": ["react-icons/io5"],
        },
      },
    },
    // Ensure proper minification
    minify: "esbuild",
    // Prevent over-aggressive optimization that might break event handling
    target: "es2020",
  },
  // Critical: Ensure React is properly resolved
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  // Make sure React is available globally in production. Scoped to actual
  // production builds (mode defaults to "production" for `vite build` and
  // "development"/"test" for `vite dev`/`vitest` respectively, so this was
  // already a no-op for the build output) — previously hardcoded
  // unconditionally, which forced React's production bundle even under
  // vitest and broke React Testing Library outright ("act(...) is not
  // supported in production builds of React").
  define: {
    "process.env.NODE_ENV": JSON.stringify(
      mode === "production" ? "production" : "development",
    ),
  },
  // Ensure proper event handling in production
  esbuild: {
    keepNames: true,
    legalComments: "none",
    // Remove console logs in production builds
    drop: mode === "production" ? ["console", "debugger"] : [],
  },
  test: {
    // .claude/worktrees/** holds scratch git worktrees created by background
    // agent tooling (each a full checkout, so it duplicates every test file
    // in the repo) — without this, a leftover worktree gets picked up by
    // vitest's default glob and its tests run (and can fail) alongside the
    // real suite, which has nothing to do with any actual code change.
    // tests/** holds the Firestore security-rules suite, which needs the
    // Firestore emulator and is run by `npm run test:rules`, not vitest.
    exclude: [...configDefaults.exclude, ".claude/**", "tests/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      // Reported for every service file (visibility into the 56/69 gap a
      // 2026-10-18 audit found — this had to be counted by hand before,
      // with no tool configured at all), but the threshold below is
      // enforced only on core/: pure calculation, no Firestore calls, and
      // already fully covered. Widening the threshold to the wider
      // service layer is tracked separately (tier 3) — enforcing it now
      // would fail CI on the pre-existing gap immediately rather than on
      // a regression.
      include: ["src/services/**/*.ts"],
      exclude: [
        "src/services/**/__tests__/**",
        "src/services/**/*.test.ts",
        "src/services/**/*.test.tsx",
      ],
      thresholds: {
        "src/services/core/**/*.ts": {
          statements: 90,
          branches: 85,
          functions: 90,
          lines: 90,
        },
      },
    },
  },
}));
