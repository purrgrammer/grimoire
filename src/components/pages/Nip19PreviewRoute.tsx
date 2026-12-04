import { Suspense, lazy } from "react";
import { Loader2 } from "lucide-react";

/*
 * The NIP-19 preview pages render ProfileViewer and EventDetailViewer
 * directly — windows that WindowRenderer otherwise loads lazily — and through
 * them RichText, the whole kind-renderer registry and the emoji picker.
 * Imported statically from the router they were all in the eager graph,
 * preloaded for every visitor to `/`, who never sees them. One lazy boundary
 * here keeps that graph on `/npub1…`, `/note1…`, `/nevent1…` and `/naddr1…`.
 */
const Nip19PreviewRouter = lazy(() => import("./Nip19PreviewRouter"));

function PageLoading() {
  return (
    <div className="h-full w-full flex items-center justify-center text-muted-foreground">
      <Loader2 className="h-8 w-8 animate-spin" />
    </div>
  );
}

export default function Nip19PreviewRoute() {
  return (
    <Suspense fallback={<PageLoading />}>
      <Nip19PreviewRouter />
    </Suspense>
  );
}
