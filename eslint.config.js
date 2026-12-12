import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";
import prettier from "eslint-plugin-prettier";
import prettierConfig from "eslint-config-prettier";

/**
 * Relay and bundling invariants the compiler cannot see. Every entry here
 * corresponds to a bug that shipped green, so these apply everywhere —
 * application code AND tests.
 */
// body pads itself by the safe-area insets (src/index.css), so a shell sized
// to the whole viewport overflows by the system bars. On the Android app with
// WebView >= 140 that pushed the tab bar under the navigation bar. h-app is
// the viewport minus that padding.
// Navigating the page to an untrusted URL runs any scheme it carries, the
// same hole as window.open (see the no-restricted-properties block below).
// Reads of location stay allowed; only writes and assign/replace are caught.
const navigationSyntaxRules = [
  {
    // globalThis.window.open — no-restricted-properties sees only `window.open`.
    selector:
      "MemberExpression[property.name='open'][object.property.name='window']",
    message:
      "Use openHttpUrl() from @/lib/safe-url (or openExternal) — window.open runs any URL scheme.",
  },
  {
    selector:
      "CallExpression[callee.property.name=/^(assign|replace)$/][callee.object.name='location']",
    message:
      "location.assign/replace runs any URL scheme — check it with safeHttpUrl() or use the router.",
  },
  {
    selector:
      "CallExpression[callee.property.name=/^(assign|replace)$/][callee.object.property.name='location']",
    message:
      "location.assign/replace runs any URL scheme — check it with safeHttpUrl() or use the router.",
  },
  {
    selector:
      "AssignmentExpression > MemberExpression.left[property.name=/^(location|href)$/]",
    message:
      "Assigning a location runs any URL scheme — check it with safeHttpUrl() or use the router.",
  },
  {
    selector: "AssignmentExpression > Identifier.left[name='location']",
    message:
      "Assigning a location runs any URL scheme — check it with safeHttpUrl() or use the router.",
  },
  {
    // React refuses only `javascript:` in href; data:, vbscript:, file: and
    // blob: reach the DOM. A bare variable in an <a href> is how event data
    // got there, so it must be a call — safeHref(), or a builder with a fixed
    // scheme — a literal, or a template. Cheap, not complete: it cannot see
    // through a call or a spread, which is why builders validate their output.
    // `?.`, `??`, `||`, a ternary, `as` and `!` are the same bare value.
    selector:
      "JSXOpeningElement[name.name='a'] > JSXAttribute[name.name='href'] > JSXExpressionContainer > :matches(Identifier, MemberExpression, ChainExpression, LogicalExpression, ConditionalExpression, TSAsExpression, TSNonNullExpression)",
    message:
      "Pass an <a href> through safeHref() from @/lib/safe-url — React blocks only javascript:, not data:/vbscript:.",
  },
];

const viewportHeightSyntaxRules = [
  {
    selector: "Literal[value=/(^|\\s)h-(dvh|screen)(\\s|$)/]",
    message:
      "h-dvh/h-screen overflow by the body's safe-area padding and hide the tab bar on edge-to-edge Android. Use h-app (src/index.css).",
  },
];

const relaySyntaxRules = [
  {
    selector:
      'CallExpression[callee.object.name="pool"][callee.property.name=/^(subscription|request)$/][arguments.length<3]',
    message:
      "pool.subscription()/pool.request() need an options argument: pass { eventStore } so events reach the shared store (applesauce defaults to a throwaway one). For an EOSE signal use streamWithEose(), and for one-shot fetches requestEvents()/requestEvent(), from @/lib/relay-subscription.",
  },
  {
    // applesauce turns `true` into repeat({ delay: () => of(null) }) — a
    // synchronous loop, measured at >20k REQ frames/sec against a relay
    // that CLOSEs after EOSE.
    selector: 'Property[key.name="resubscribe"][value.value=true]',
    message:
      "resubscribe: true has no backoff and floods relays that close after EOSE. Pass a delay instead, e.g. { delay: 5000 }.",
  },
  {
    // Vite cannot statically analyse these: it warns, never emits the
    // chunk, and the import fails in production while working in dev.
    selector: "ImportExpression > TemplateLiteral[expressions.length>0]",
    message:
      "Vite cannot analyse a template-literal dynamic import, so the chunk is never bundled and it fails in production. Use the library's own lazy registry or import.meta.glob.",
  },
  {
    // A Concord plane REQ is authored by DERIVED stream keys, never the
    // user, so applesauce's auth handling is actively wrong for it: with
    // waitForAuth on it either deadlocks or resubscribes at round-trip
    // speed (~17k REQ/s, measured), and requestEvents() swallows the
    // auth-required CLOSED into an empty array, so the sweep cannot tell
    // a gated plane from an absent one. Both failures are silent.
    selector:
      'Property[key.name="waitForAuth"][value.value=true], Property[key.name="waitForAuth"][value.type="Identifier"]',
    message:
      "Concord plane reads must keep waitForAuth: false — applesauce re-authenticates as the USER, which never satisfies a stream-authored filter. Go through planeRequest() in @/lib/concord/plane-request.",
  },
  {
    // Kehto's prelude injector finds its insertion point by string-matching
    // a policy meta. A decoy meta hidden in an attribute on <html> survives
    // our DOM pass (attribute serialization does not escape `<`), so
    // anything that runs after us matches the decoy, splices into the
    // attribute value, and the real policy ends up in <body> where it does
    // nothing. Shipped exactly that way once.
    // Narrow to injector wrappers: reading the result, e.g. in a test, is
    // fine — only *writing more document around it* is the hazard.
    selector:
      'CallExpression[callee.name=/^inject/] > CallExpression[callee.name="injectCspMeta"]',
    message:
      "injectCspMeta must be the outermost injection: anything applied after it can displace the policy out of <head>, and the document then ships with no CSP.",
  },
];

/**
 * Blocked-relay enforcement, kept out of test files.
 *
 * A test constructs a plain `RelayPool` and reaches single relays by name on
 * purpose — it is testing the transport, not the user's block list, and making
 * tests depend on global blocked state would make them order-dependent.
 */
const blockedRelaySyntaxRules = [
  {
    // Every multi-relay op in applesauce funnels through group(), so
    // BlockingRelayPool.group() is the ONE place the NIP-51 kind-10006
    // blocked list is enforced. `pool.relay(url)` goes straight past it
    // and also REGISTERS the relay, which drags liveness and the auth
    // manager along. The guarded callers each carry an eslint-disable
    // naming their reason.
    selector: 'CallExpression[callee.property.name="relay"]',
    message:
      "Direct pool.relay() bypasses BlockingRelayPool.group(), the single chokepoint enforcing the kind-10006 blocked relay list. Use pool.req/subscription/request/publish, or check isRelayBlocked() from @/services/blocked-relays first and add an eslint-disable saying so.",
  },
  {
    // A plain RelayPool honours no block list. There are five pools in
    // this tree and every one of them must be a BlockingRelayPool.
    selector: 'NewExpression[callee.name="RelayPool"]',
    message:
      "Use createResumablePool() from @/services/resumable-pool: a plain RelayPool ignores the kind-10006 blocked relay list, so anything reading through it can reach relays the user blocked.",
  },
  {
    // A bare BlockingRelayPool honours the block list but not sleep: its
    // sockets sit half-open after the laptop wakes (#28). Four of the five
    // pools shipped that way while only the singleton had relay-resume.
    // ResumableRelayPool subclasses it, so the one `super()` call is exempt.
    selector: 'NewExpression[callee.name="BlockingRelayPool"]',
    message:
      "Use createResumablePool() from @/services/resumable-pool: a bare BlockingRelayPool has no resume-after-sleep, so its sockets stay half-open after the machine wakes.",
  },
];

/**
 * An `import()` written inline, inside a function, hides a module load
 * behind whatever that function is for. In a test it put the whole kinds
 * registry inside one case's 5s budget and timed out on a cold run; in
 * application code it is a code split nobody decided on. The decided forms
 * are allowed: the body of `lazy(() => import(...))`, a `vi.mock` or
 * `vi.hoisted` factory (which must import dynamically, being hoisted), a
 * loader thunk whose whole body is the import (`() => import("x")`, which
 * is how a lazy registry such as shiki's grammars is written), and the top
 * level of a test file after its mocks. A deliberate code split anywhere
 * else carries an eslint-disable naming its reason, the same way the
 * guarded `pool.relay()` callers do.
 */
const noInlineDynamicImport = {
  meta: {
    type: "problem",
    docs: { description: "disallow import() outside the sanctioned forms" },
    messages: {
      inline:
        "Inline import(): use a static import, a loader thunk `() => import(...)`, or `lazy(() => import(...))` for a component. A deliberate code split needs an eslint-disable-next-line naming what it keeps out of the entry bundle, or the cycle it breaks.",
    },
    schema: [],
  },
  create(context) {
    const isTest = /\.test\.[jt]sx?$/.test(context.filename);
    const calleeName = (call) => {
      const c = call.callee;
      if (c.type === "Identifier") return c.name;
      if (c.type === "MemberExpression" && c.property.type === "Identifier") {
        const obj = c.object.type === "Identifier" ? c.object.name : "";
        return `${obj}.${c.property.name}`;
      }
      return "";
    };
    const isFunction = (n) =>
      n.type === "ArrowFunctionExpression" ||
      n.type === "FunctionExpression" ||
      n.type === "FunctionDeclaration";
    return {
      ImportExpression(node) {
        // A thunk: the import is the arrow's whole body, or the only
        // statement of the function is `return import(...)`.
        const p = node.parent;
        if (p?.type === "ArrowFunctionExpression" && p.body === node) return;
        if (
          p?.type === "ReturnStatement" &&
          p.parent?.type === "BlockStatement" &&
          p.parent.body.length === 1 &&
          isFunction(p.parent.parent)
        ) {
          return;
        }
        let parent = node.parent;
        let insideFunction = false;
        while (parent) {
          if (isFunction(parent)) {
            const call = parent.parent;
            if (
              call?.type === "CallExpression" &&
              call.arguments[0] === parent
            ) {
              const name = calleeName(call);
              if (name === "lazy" || name === "React.lazy") return;
            }
            insideFunction = true;
          }
          if (parent.type === "CallExpression") {
            const name = calleeName(parent);
            if (/^vi\.(mock|doMock|hoisted)$/.test(name)) return;
          }
          parent = parent.parent;
        }
        if (isTest && !insideFunction) return;
        context.report({ node, messageId: "inline" });
      },
    };
  },
};

// The whole containment argument for a pre-1.0 dependency is that a
// breaking change lands in one file. It leaked to five before this rule
// existed. Type-only imports are exempt — they are erased at build and a
// breaking type change fails tsc loudly.
const kehtoSeam = {
  group: ["@kehto/*", "@napplet/*"],
  importNames: undefined,
  allowTypeImports: true,
  message:
    "Import Kehto only through src/services/kehto.ts, the single seam. Add what you need to its re-exports.",
};

// Orrery (src/orrery/) is an experiment with its own design system and its
// own entry (orrery.html). The boundary runs both ways so that it can be
// lifted out, or deleted, without touching Grimoire: Astryx and StyleX are
// its dependencies alone, and nothing of Grimoire's may come to rely on it.
// Orrery itself may import Grimoire's core; an override below lifts these
// for src/orrery/. No type-import exemption: a type import is still a
// dependency on the package being installed.
const orreryBoundary = [
  {
    group: ["@astryxdesign/*", "@stylexjs/*"],
    message:
      "Astryx and StyleX belong to Orrery: import them only inside src/orrery/. Grimoire's own UI is shadcn/Radix.",
  },
  {
    group: ["@/orrery", "@/orrery/**", "**/orrery/**"],
    message:
      "Nothing outside src/orrery/ may import from it: Orrery is an experiment that has to stay removable.",
  },
];

const restrictedImports = [kehtoSeam, ...orreryBoundary];

export default tseslint.config(
  // .agents holds vendored agent skills (installed via `npx skills add`);
  // .claude holds agent config and git worktrees. Neither is our source.
  // android/ is the Capacitor project: Java, Gradle and, after a sync, a
  // copy of dist/ plus Capacitor's generated bridge — none of it source here.
  { ignores: ["dist", "node_modules", ".claude", ".agents", "android"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2023,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
      prettier: prettier,
      grimoire: {
        rules: { "no-inline-dynamic-import": noInlineDynamicImport },
      },
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "grimoire/no-inline-dynamic-import": "error",
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
      "prettier/prettier": "error",

      // Invariants the compiler cannot see, each one from a bug that shipped.
      // See relaySyntaxRules and blockedRelaySyntaxRules above.
      "no-restricted-syntax": ["error", ...relaySyntaxRules],

      // Two boundaries, both defined above: the Kehto seam, and Orrery's.
      "no-restricted-imports": ["error", { patterns: restrictedImports }],

      // --- Rules newly promoted to error by eslint 10 / react-hooks 7 ---
      // They flagged ~140 sites in pre-existing code and were pinned to "warn"
      // while each backlog was cleared (#278). All clear now, so each is
      // "error": a new violation fails the lint gate rather than joining a
      // backlog nobody counts. Listed explicitly, not inherited from
      // `recommended`, so a plugin upgrade cannot silently demote one.
      //
      // eslint 10 moved these into js.configs.recommended:
      "preserve-caught-error": "error", // rethrow without `{ cause }`
      "no-useless-assignment": "error",
      // react-hooks 7 ships the React Compiler rule set in `recommended`:
      "react-hooks/error-boundaries": "error",
      "react-hooks/set-state-in-effect": "error",
      "react-hooks/set-state-in-render": "error",
      "react-hooks/refs": "error",
      "react-hooks/static-components": "error",
      "react-hooks/use-memo": "error",
      "react-hooks/purity": "error",
      "react-hooks/immutability": "error",
    },
  },
  {
    // The seam itself, and the tests that pin our constants to Kehto's:
    // exempt from the Kehto rule, still outside Orrery.
    files: ["src/services/kehto.ts", "**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: orreryBoundary }],
    },
  },
  {
    // Inside Orrery the boundary is home ground; the Kehto seam still holds.
    files: ["src/orrery/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [kehtoSeam] }],
    },
  },
  {
    files: ["src/orrery/**/*.test.{ts,tsx}"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    // Application code only — see blockedRelaySyntaxRules above.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}", "src/test/**"],
    // Both arrays, not just the blocked-relay ones: a later flat-config
    // object REPLACES a rule's entire options array, so listing only the new
    // entries here silently disabled all five relaySyntaxRules in every
    // application file — and a disabled rule reports zero errors.
    rules: {
      "no-restricted-syntax": [
        "error",
        ...relaySyntaxRules,
        ...blockedRelaySyntaxRules,
        ...viewportHeightSyntaxRules,
        ...navigationSyntaxRules,
      ],
    },
  },
  {
    // URLs from events, relays, profiles and napplets reach window.open, and
    // React guards only `href`: a non-http(s) scheme opened there runs in
    // grimoire's origin. Go through openHttpUrl (src/lib/safe-url.ts) or
    // openExternal; a constant or locally built URL carries a disable that
    // says so.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}", "src/test/**"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "window",
          property: "open",
          message:
            "Use openHttpUrl() from @/lib/safe-url (or openExternal) — window.open runs any URL scheme.",
        },
        {
          object: "globalThis",
          property: "open",
          message:
            "Use openHttpUrl() from @/lib/safe-url (or openExternal) — window.open runs any URL scheme.",
        },
        {
          object: "self",
          property: "open",
          message:
            "Use openHttpUrl() from @/lib/safe-url (or openExternal) — window.open runs any URL scheme.",
        },
      ],
      "no-restricted-globals": [
        "error",
        {
          name: "open",
          message:
            "Use openHttpUrl() from @/lib/safe-url (or openExternal) — window.open runs any URL scheme.",
        },
      ],
    },
  },
  prettierConfig,
);
