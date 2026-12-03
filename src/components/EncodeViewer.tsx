import { useState, useMemo } from "react";
import { Copy, Check, Plus, X } from "lucide-react";
import {
  parseEncodeCommand,
  encodeToNostr,
  type ParsedEncodeCommand,
} from "@/lib/encode-parser";
import { useCopy } from "../hooks/useCopy";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { parseRelayInput } from "@/lib/relay-input";
import { useKeyedState } from "@/hooks/useKeyedState";

interface EncodeViewerProps {
  args: string[];
}

export default function EncodeViewer({ args }: EncodeViewerProps) {
  const { copy, copied } = useCopy();
  const [newRelay, setNewRelay] = useState("");

  // Parse command. Pure: a parse error is derived, not stored.
  const { parsed, parseError } = useMemo<{
    parsed: ParsedEncodeCommand | null;
    parseError: string | null;
  }>(() => {
    try {
      return { parsed: parseEncodeCommand(args), parseError: null };
    } catch (err) {
      return {
        parsed: null,
        parseError: err instanceof Error ? err.message : "Parse error",
      };
    }
  }, [args]);

  // Relays start from the parsed command and reset when it changes.
  const sourceKey = parsed ? JSON.stringify(parsed) : "";
  const initialRelays = useMemo(() => parsed?.relays || [], [parsed]);
  const [relays, setRelays] = useKeyedState(sourceKey, initialRelays);
  const [relayError, setRelayError] = useKeyedState<string | null>(
    sourceKey,
    null,
  );

  // Generate bech32 with current relays
  const encoded = useMemo(() => {
    if (!parsed) return null;
    try {
      return encodeToNostr({
        ...parsed,
        relays: relays.length > 0 ? relays : undefined,
      });
    } catch {
      return null;
    }
  }, [parsed, relays]);

  const copyToClipboard = () => {
    if (encoded) {
      copy(encoded);
    }
  };

  // Per-window key (issue #21): c copies the result, like the button.
  useWindowKeyActions({
    copy: () => {
      if (!encoded) return false;
      copyToClipboard();
      toast.success("Encoded identifier copied");
    },
  });

  const addRelay = () => {
    const result = parseRelayInput(newRelay);
    if (!result) return;
    if (!result.ok) {
      setRelayError(result.error);
      return;
    }
    setRelays([...relays, result.url]);
    setNewRelay("");
    setRelayError(null);
  };

  const removeRelay = (index: number) => {
    setRelays(relays.filter((_, i) => i !== index));
  };

  if (parseError) {
    return (
      <div className="h-full w-full flex flex-col bg-background text-foreground p-4">
        <div className="text-destructive text-sm font-mono">{parseError}</div>
      </div>
    );
  }

  if (!parsed) {
    return (
      <div className="h-full w-full flex flex-col bg-background text-foreground p-4">
        <div className="text-muted-foreground text-sm">Loading...</div>
      </div>
    );
  }

  const supportsRelays = ["nprofile", "nevent", "naddr"].includes(parsed.type);

  return (
    <div className="h-full w-full flex flex-col bg-background text-foreground">
      {/* Header */}
      <div className="border-b border-border px-4 py-3">
        <h2 className="text-sm font-semibold">
          ENCODE {parsed.type.toUpperCase()}
        </h2>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Input Information */}
        <div className="space-y-2">
          <div className="text-xs text-muted-foreground font-semibold">
            Input
          </div>
          <div className="bg-muted p-3 rounded font-mono text-xs break-all">
            {parsed.value}
          </div>
          {parsed.author && (
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">Author</div>
              <div className="bg-muted p-2 rounded font-mono text-xs break-all">
                {parsed.author}
              </div>
            </div>
          )}
        </div>

        {/* Relay Editor */}
        {supportsRelays && (
          <div className="space-y-2">
            <div className="text-xs text-muted-foreground font-semibold">
              Relays ({relays.length})
            </div>
            <div className="space-y-2">
              {relays.map((relay, index) => (
                <div key={index} className="flex items-center gap-2">
                  <div className="flex-1 bg-muted p-2 rounded font-mono text-xs truncate">
                    {relay}
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => removeRelay(index)}
                  >
                    <X className="size-3" />
                  </Button>
                </div>
              ))}
              <div className="flex items-center gap-2">
                <Input
                  placeholder="wss://relay.example.com"
                  value={newRelay}
                  onChange={(e) => setNewRelay(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && addRelay()}
                  className="font-mono text-xs"
                />
                <Button size="sm" onClick={addRelay}>
                  <Plus className="size-3" />
                </Button>
              </div>
              {relayError && (
                <div className="text-destructive text-xs font-mono">
                  {relayError}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Encoded Result */}
        <div className="space-y-2">
          <div className="text-xs text-muted-foreground font-semibold">
            Result
          </div>
          <div className="bg-muted p-3 rounded font-mono text-xs break-all border border-accent">
            {encoded}
          </div>
          <Button
            size="sm"
            onClick={copyToClipboard}
            className="w-full"
            variant={copied ? "default" : "outline"}
          >
            {copied ? (
              <>
                <Check className="size-3 mr-2" />
                Copied!
              </>
            ) : (
              <>
                <Copy className="size-3 mr-2" />
                Copy to Clipboard
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
