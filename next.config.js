// Global response defaults. SECURITY.md describes their scope and exceptions.
// Middleware builds CSP per request through lib/csp.ts so its nonce can also
// reach the document bootstrap; do not add a static CSP copy here.

const SECURITY_HEADERS = [
  // HSTS: 180 days, includeSubDomains but NOT preload — a self-hoster may run
  // plain-HTTP internal subdomains, and `preload` (with the public preload list)
  // would be an irreversible commitment we can't make on their behalf.
  {
    key: "Strict-Transport-Security",
    value: "max-age=15552000; includeSubDomains",
  },
  // DENY everywhere except the one route the app frames itself: middleware.ts
  // downgrades this to SAMEORIGIN on /medical/file/* and pairs it with
  // frame-ancestors 'self' there (#3975). Its set() overrides this default.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
  // NOTE: Content-Security-Policy is intentionally NOT here — it is emitted
  // per-request by middleware.ts (nonce'd script-src). See the comment block above.
];

// Next applies its own document-cache header after middleware in development (and may
// do so in future production render paths), so /share hardening also lives at the final
// route-header boundary. Keep this in lockstep with middleware.withShareHeaders: these
// unauthenticated PHI-bearing responses must never be retained after revocation.
const SHARE_HEADERS = [
  { key: "Cache-Control", value: "no-store, must-revalidate" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  { key: "Referrer-Policy", value: "no-referrer" },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  // User data lives on the runtime mount, never in the image. Node loads the
  // separate .js + .wasm pair, never the embedded browser bundle.
  outputFileTracingExcludes: {
    "/*": ["./data/**/*", "./node_modules/tesseract.js-core/*.wasm.js"],
  },
  // Tesseract starts a worker by filename; tracing does not follow its imports.
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/tesseract.js/src/**/*",
      "./node_modules/tesseract.js-core/**/*",
      "./node_modules/wasm-feature-detect/**/*",
      "./node_modules/bmp-js/**/*",
      "./node_modules/is-url/**/*",
      "./node_modules/regenerator-runtime/**/*",
      "./node_modules/zlibjs/**/*",
      "./node_modules/node-fetch/**/*",
      "./node_modules/whatwg-url/**/*",
      "./node_modules/tr46/**/*",
      "./node_modules/webidl-conversions/**/*",
    ],
  },
  // Next 16's dev server takes a per-project single-instance lock (.next/dev/lock),
  // so the e2e demo instance (#181) can no longer `next dev` from the same dir as
  // the main instance. An env-driven distDir gives the demo dev server its own
  // build dir (playwright.config.ts sets NEXT_DIST_DIR=.next-demo, dev only —
  // CI's two `next start` instances share the one .next build and take no lock).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // When `next dev` detects an AI coding agent, Next appends a managed
  // "This is NOT the Next.js you know" block to AGENTS.md pointing at
  // node_modules/next/dist/docs/. Default is on; this repo turns it OFF.
  //
  // AGENTS.md is a deliberate one-pager (#2775) with a hard 80-line budget
  // enforced by lib/__tests__/runbook-brevity-scan.test.ts, and the block is
  // ~8 lines nobody chose. Worse, it is re-added on every dev-server start
  // whose tree lacks it, so leaving it out is not a one-time edit: every agent
  // that runs `npm run dev` gets an uncommitted change it did not make, and
  // the block's own text tells them to commit it. That is a dirty tree by
  // construction on a repo where a clean one is how the check-in script
  // distinguishes unrescued work from finished work.
  //
  // The docs it points at are real and worth reading — they just do not belong
  // in the file we cap at 80 lines and re-read constantly.
  agentRules: false,
  // The workstation's nginx virtual hosts proxy the development server on port
  // 3000. Allow those origins so Next's HMR WebSocket works through the proxy;
  // ordinary page requests already carry the same preserved Host header.
  allowedDevOrigins: (process.env.ALLOWED_DEV_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      { source: "/share/:path*", headers: SHARE_HEADERS },
    ];
  },
  // NO `redirects()` table by design (#1635). The #1042/#1079 route merges used to
  // ship a permanent redirect per removed URL so old Telegram messages, bookmarks,
  // and precached service-worker entries kept resolving. That compatibility table was
  // removed by owner decision on 2026-07-29: a route that no longer exists now 404s,
  // and a future route merge does NOT get a redirect by default — shipping one is a
  // per-case decision, not a convention to restore by pattern-matching old commits.
  // (See AGENTS.md, "Routes and APIs".)
  // Native / heavy server-only packages kept OUT of the server bundle. better-sqlite3
  // is a native module; @napi-rs/canvas is a native rasterizer and tesseract.js loads
  // WASM + worker assets — all used only in the OCR reconciliation fallback
  // (lib/pdf-ocr), reached via dynamic import so they never touch a normal request.
  // exceljs: its unzipper lazily requires the optional @aws-sdk/client-s3, which the
  // bundler cannot resolve. Graduated out of `experimental` in Next 15 (was
  // experimental.serverComponentsExternalPackages).
  serverExternalPackages: [
    "better-sqlite3",
    "@napi-rs/canvas",
    "tesseract.js",
    "unpdf",
    "exceljs",
  ],
  // Statically typed links (issue #285): Next generates a `Route` type from the
  // real `app/` tree, so an invalid pathname in any `<Link href>` — or in any
  // href-carrying field typed `AppRoute` (see lib/hrefs.ts) — fails `tsc`. The
  // generated types have to EXIST for that: `/.next/` is gitignored, so
  // `npm run typecheck` runs `next typegen` first (#2293) and the fast CI gate
  // enforces the union, not just `npm run build`. Stable top-level config in Next
  // 16 (was `experimental.typedRoutes`). This is what makes a dead route (a href
  // to a page.tsx that was removed in a consolidation) impossible by construction.
  typedRoutes: true,
  // `next build` runs its own full `tsc` pass. That pass is REDUNDANT with the
  // `check` job, which already runs `npm run typecheck` (`next typegen && tsc
  // --noEmit`) over the same tsconfig — and over MORE files, since it also covers
  // `e2e/` and the test tiers that never enter a build. Same config, same
  // diagnostics, and `check` runs on every pull request, docs-only ones included.
  //
  // Redundant is cheap once and expensive eight times. The e2e matrix builds the
  // app on EVERY shard (each shard is a fresh runner), so the same type check ran
  // nine times per push — eight of them on the critical path, inside the ~179 s
  // per-shard floor that the shard-count comment in ci.yml calls out as the thing
  // to lower next. Measured locally at 12.9 s of a 31.6 s warm build.
  //
  // So the type GATE stays exactly where it is and the build stops re-running it,
  // opt-in per environment: `.github/actions/e2e-setup` and the e2e suite's own
  // build (`ensureBuild`, e2e/global-setup.ts) set this, so a local
  // `npm run build` and the deploy image build both still type-check as before. A
  // build that skips the check never becomes the only thing standing between a
  // type error and main — `check` fails the PR either way.
  //
  // This does NOT affect `typedRoutes` above: route types are GENERATED, not
  // checked, so they are still emitted here and `npm run typecheck` still runs
  // `next typegen` for itself (#2293).
  typescript: {
    ignoreBuildErrors: process.env.NEXT_SKIP_TYPECHECK === "1",
  },
  experimental: {
    // Page-data and static-generation workers each load the server bundle, and
    // the default is one per core: 15 on a 16-core host peaked the build at
    // 5.7 GB against 4.2 GB at 1, at the same speed (8 static pages).
    cpus: 1,
    // Tree-shake barrel imports: only the icon/chart pieces actually used are
    // pulled into each route's bundle (Next rewrites `import { X } from "pkg"`
    // to deep per-module imports), shrinking the client JS on analytics routes.
    optimizePackageImports: ["recharts", "@tabler/icons-react"],
    // Server Actions are stable (enabled by default) in Next 15, but the config
    // sub-object that tunes them still lives under `experimental`.
    serverActions: {
      // Server Action body cap. Next defaults this to 1MB, which would silently
      // reject the large uploads `uploadMedicalDocument` / the video-capture actions
      // explicitly permit before the action runs. Set to 101MB (100MB + 1MB): the
      // largest permitted upload is now a 100MB video clip (`MAX_VIDEO_BYTES`,
      // lib/video/policy.ts — the product-documented 60s/100MB cap, #1224), which sits
      // ABOVE the 64MB deterministic health record (`MAX_HEALTH_BYTES`,
      // lib/upload-gate.ts). This figure is a FLOOR derived from the largest permitted
      // upload, not a fixed ceiling — it tracks whichever app cap is biggest, plus the
      // multipart boundary/field overhead. The 1MB of headroom keeps the app's own
      // per-path gates (32MB AI / 64MB health / 100MB video) authoritative, so an
      // over-size file hits its friendly in-app reject path instead of an opaque
      // framework rejection. This lockstep is guarded by
      // lib/__tests__/upload-size-lockstep.test.ts (issues #696/#1364) — bump this,
      // proxyClientMaxBodySize, and the governing app cap together.
      bodySizeLimit: "101mb",
    },
    // SECOND, EARLIER body cap that `bodySizeLimit` above does NOT cover. Next 16
    // clones the request body for middleware (this app has a middleware.ts whose
    // matcher covers the upload route), and that clone is capped by
    // `proxyClientMaxBodySize` — default 10MB. Over the cap, Next does NOT reject:
    // it `console.warn`s and TRUNCATES the body to the first 10MB, then hands the
    // truncated stream to the Server Action. An over-10MB health-record upload
    // (e.g. a multi-document MyChart XDM) then arrives as a broken multipart whose
    // file field is cut off, so `uploadMedicalDocument` (or a video action) sees an
    // empty File and silently returns — an upload that "fails" with no error row and
    // only a buried framework warning. Keep it in lockstep with `bodySizeLimit` above
    // (101MB) so the app's own per-path gates (32MB AI / 64MB health / 100MB video,
    // lib/upload-gate.ts + lib/video/policy.ts) stay the single authoritative limit.
    // Guarded by lib/__tests__/upload-size-lockstep.test.ts (issues #696/#1364).
    proxyClientMaxBodySize: "101mb",
  },
};

module.exports = nextConfig;
