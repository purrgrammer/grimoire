import { Copy, CopyCheck } from "lucide-react";
import { useRelayInfo } from "../hooks/useRelayInfo";
import { useCopy } from "../hooks/useCopy";
import { Button } from "./ui/button";
import { UserName } from "./nostr/UserName";
import { RelaySupportedNips } from "./nostr/RelaySupportedNips";
import { relaySupportsSubgroups } from "@/lib/nip29/tree";
import { RelayListsMenu } from "./nostr/RelayListsMenu";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";
import { fetchRelayInfo } from "@/lib/nip11";
import { normalizeRelayURL } from "@/lib/relay-url";
import db from "@/services/db";
import { toast } from "sonner";

export interface RelayViewerProps {
  url: string;
}

export function RelayViewer({ url }: RelayViewerProps) {
  const info = useRelayInfo(url);
  const { copy, copied } = useCopy();

  // Per-window keys (issue #21): c copies the relay's URL, r fetches its
  // NIP-11 document again — the cached copy is otherwise kept for good.
  useWindowKeyActions({
    copy: () => {
      void copy(url);
      toast.success("Relay URL copied");
    },
    refresh: () => {
      let normalized: string;
      try {
        normalized = normalizeRelayURL(url);
      } catch {
        return false;
      }
      void fetchRelayInfo(normalized).then(async (fresh) => {
        if (!fresh) {
          toast.error("The relay sent no information document");
          return;
        }
        await db.relayInfo.put({
          url: normalized,
          info: fresh,
          fetchedAt: Date.now(),
        });
        toast.success("Relay information refreshed");
      });
    },
  });

  return (
    <div className="flex flex-col gap-6 p-4">
      {/* Header */}
      <div className="flex items-center gap-4">
        <div className="flex-1">
          <h2 className="text-2xl font-bold">
            {info?.name || "Unknown Relay"}
          </h2>
          <div className="flex items-center gap-2 text-xs font-mono text-muted-foreground">
            {url}
            <Button
              variant="link"
              size="icon"
              className="size-4 text-muted-foreground"
              onClick={() => copy(url)}
            >
              {copied ? (
                <CopyCheck className="size-3" />
              ) : (
                <Copy className="size-3" />
              )}
            </Button>
          </div>
          {info?.description && (
            <p className="text-sm mt-2">{info.description}</p>
          )}
        </div>
        <RelayListsMenu url={url} />
      </div>

      {/* Operator */}
      {(info?.contact || info?.pubkey) && (
        <div>
          <h3 className="mb-2 font-semibold text-sm">Operator</h3>
          <div className="space-y-2 text-sm text-accent">
            {info.contact && info.contact.length == 64 && (
              <UserName pubkey={info.contact} />
            )}
            {info.pubkey && info.pubkey.length === 64 && (
              <UserName pubkey={info.pubkey} />
            )}
          </div>
        </div>
      )}

      {/* Software */}
      {(info?.software || info?.version) && (
        <div>
          <h3 className="mb-2 font-semibold text-sm">Software</h3>
          <span className="text-sm text-muted-foreground">
            {info.software || info.version}
          </span>
        </div>
      )}

      {/* NIP-29 capabilities the relay advertises beyond the NIP number */}
      {relaySupportsSubgroups(info) && (
        <div>
          <h3 className="mb-2 font-semibold text-sm">Relay groups</h3>
          <span className="text-sm text-muted-foreground">
            Supports subgroups (NIP-29 parent/child groups)
          </span>
        </div>
      )}

      {/* Supported NIPs */}
      {info?.supported_nips && (
        <RelaySupportedNips nips={info.supported_nips} />
      )}
    </div>
  );
}
