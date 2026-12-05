import { createRoot } from "react-dom/client";
import { EventStoreProvider } from "applesauce-react/providers";
import Root from "./root";
import { router } from "./router";
import eventStore from "./services/event-store";
import "./index.css";
import "react-mosaic-component/react-mosaic-component.css";
import { Toaster } from "sonner";
import { TooltipProvider } from "./components/ui/tooltip";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { initializeErrorHandling } from "./lib/error-handler";
import { ThemeProvider } from "./lib/themes";
import { initSupporters } from "./services/supporters";
import { Analytics } from "@vercel/analytics/react";
// Side-effect import: the module initializes the log on load. It has to run at
// startup, not when the log window first opens, or everything before that point
// goes unrecorded. The log is a fixed-size ring buffer, so this costs no memory
// growth.
import "./services/event-log";
import { isNativeApp } from "./lib/native/platform";
import { installNativeShell } from "./lib/native/shell";

// Initialize global error handling
initializeErrorHandling();

// Initialize supporter tracking
initSupporters();

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary level="app">
    <ThemeProvider defaultTheme="dark">
      <EventStoreProvider eventStore={eventStore}>
        <TooltipProvider>
          <Toaster
            position="top-center"
            toastOptions={{
              style: {
                background: "hsl(var(--background))",
                color: "hsl(var(--foreground))",
                border: "1px solid hsl(var(--border))",
                borderRadius: "var(--radius)",
                // sonner ships its own system-ui stack; keep toasts on the app font.
                fontFamily: "var(--font-mono)",
              },
              // Secondary text follows the app theme (see index.css).
              classNames: { description: "grimoire-toast-description" },
            }}
          />
          <Root />
          {/* Only a Vercel deployment serves the beacon; elsewhere its path is
              the SPA fallback, and HTML loaded as a script throws. */}
          {__VERCEL_BUILD__ && !isNativeApp() && <Analytics />}
        </TooltipProvider>
      </EventStoreProvider>
    </ThemeProvider>
  </ErrorBoundary>,
);

// Register the service worker — production web only. In dev it would cache
// Vite's hashed module URLs, which go dead whenever dependencies change and
// break dynamic imports. In the Android app the build is already on the
// device: a worker would only pin an old shell across an APK update.
if (isNativeApp()) {
  void installNativeShell({
    navigate: (to, opts) =>
      typeof to === "number" ? router.navigate(to) : router.navigate(to, opts),
    pathname: () => router.state.location.pathname,
  });
} else if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((error) => {
      console.error("SW registration failed:", error);
    });
  });
} else if (import.meta.env.DEV && "serviceWorker" in navigator) {
  // Tear down any SW left over from an older build. An already-controlling
  // worker keeps serving this client until unload, so reload once after
  // unregistering — otherwise the first dev session still gets stale modules.
  void (async () => {
    const registrations = await navigator.serviceWorker.getRegistrations();
    if (registrations.length === 0) return;

    const wasControlled = Boolean(navigator.serviceWorker.controller);
    await Promise.all(registrations.map((r) => r.unregister()));

    if ("caches" in window) {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith("grimoire-"))
          .map((name) => caches.delete(name)),
      );
    }

    if (wasControlled) location.reload();
  })();
}
