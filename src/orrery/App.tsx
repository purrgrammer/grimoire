import { Theme } from "@astryxdesign/core/theme";
import { Specimen } from "./specimen/Specimen";
import { theme } from "./theme/theme";
import { PRODUCT_NAME } from "./name";

/**
 * `/orrery/specimen` is the only page so far. Any other path under
 * `/orrery/` points at it instead of pretending to be an app.
 */
export function App({ pathname }: { pathname: string }) {
  if (/^\/orrery\/specimen\/?$/.test(pathname)) return <Specimen />;
  return (
    <Theme theme={theme} mode="dark">
      <div className="tal-root">
        <main className="tal-stub">
          <h1>{PRODUCT_NAME}</h1>
          <p>
            There's no app here yet. The design system is at{" "}
            <a href="/orrery/specimen">/orrery/specimen</a>.
          </p>
        </main>
      </div>
    </Theme>
  );
}
