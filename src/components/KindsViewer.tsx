import { useState, useRef, useEffect } from "react";
import { Search, X, Sparkles } from "lucide-react";
import { EVENT_KINDS, getKindInfo } from "@/constants/kinds";
import { kindRenderers } from "./nostr/kinds";
import { NIPBadge } from "./NIPBadge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { CenteredContent } from "./ui/CenteredContent";
import { useAddWindow } from "@/core/state";
import { useCopy } from "@/hooks/useCopy";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";
import {
  selectedItemProps,
  useKeyboardSelection,
} from "@/hooks/useKeyboardSelection";
import { KeyboardSelectionStatus } from "./KeyboardSelectionStatus";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

// All known event kinds from the registry
const ALL_KINDS = Object.keys(EVENT_KINDS).map(Number);

// Kinds with rich rendering support
const RICH_KINDS = new Set(Object.keys(kindRenderers).map(Number));

/**
 * KindsViewer - System introspection command
 * Shows all event kinds with rich rendering support
 */
export default function KindsViewer() {
  const [search, setSearch] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const addWindow = useAddWindow();

  // Autofocus on mount
  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  // Sort kinds in ascending order
  const sortedKinds = [...ALL_KINDS].sort((a, b) => a - b);

  // Filter kinds by search term (matches kind number or name)
  const filteredKinds = search
    ? sortedKinds.filter((kind) => {
        const kindInfo = getKindInfo(kind);
        const name = kindInfo?.name || "";
        const description = kindInfo?.description || "";
        const searchLower = search.toLowerCase();
        return (
          kind.toString().includes(search) ||
          name.toLowerCase().includes(searchLower) ||
          description.toLowerCase().includes(searchLower)
        );
      })
    : sortedKinds;

  // Per-window keys (issue #21): ↑/↓ walk the filtered list, Enter opens the
  // selected kind as clicking its name does, c copies its number.
  const { copy } = useCopy();
  // Selected as strings: kind 0 is a kind, and a falsy item reads as "none".
  const selection = useKeyboardSelection({
    items: filteredKinds.map(String),
    getId: (kind) => kind,
    onOpen: (kind) => addWindow("kind", { number: kind }),
    label: "Kind",
  });
  useWindowKeyActions({
    ...selection.actions,
    copy: () => {
      if (selection.selectedItem === null) return false;
      copy(selection.selectedItem);
      toast.success(`Kind ${selection.selectedItem} copied`);
    },
  });

  // Clear search
  const handleClear = () => {
    setSearch("");
    searchInputRef.current?.focus();
  };

  // Handle keyboard shortcuts
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      handleClear();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      // The list can be walked without leaving the search field.
      e.preventDefault();
      if (e.key === "ArrowDown") selection.actions.nextItem?.();
      else selection.actions.previousItem?.();
    } else if (e.key === "Enter" && selection.selectedItem !== null) {
      selection.actions.openItem?.();
    }
  };

  return (
    <CenteredContent>
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold mb-2">
          {search
            ? `Showing ${filteredKinds.length} of ${sortedKinds.length} Kinds`
            : `Known Event Kinds (${sortedKinds.length})`}
        </h1>
        <p className="text-sm text-muted-foreground mb-4">
          All known Nostr event kinds. Kinds marked with{" "}
          <Sparkles className="inline h-3.5 w-3.5 text-accent" /> have rich
          rendering support in Grimoire.
        </p>

        {/* Search Input */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            ref={searchInputRef}
            type="text"
            placeholder="Search kinds by number or name..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={handleKeyDown}
            className="pl-9 pr-9"
          />
          {search && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleClear}
              className="absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7 p-0 hover:bg-muted"
              aria-label="Clear search"
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {/* Kind List */}
      {filteredKinds.length > 0 ? (
        <div
          className="border border-border divide-y divide-border"
          {...selection.listProps}
        >
          {filteredKinds.map((kind) => {
            const kindInfo = getKindInfo(kind);
            const Icon = kindInfo?.icon;

            const hasRichRenderer = RICH_KINDS.has(kind);
            const selected = selectedItemProps(
              selection.isSelected(String(kind)),
            );

            return (
              <div
                key={kind}
                {...selected}
                className={cn(
                  "p-4 hover:bg-muted/30 transition-colors",
                  selected.className,
                )}
              >
                <div className="flex items-start gap-4">
                  {/* Icon */}
                  <div className="w-10 h-10 bg-accent/20 rounded flex items-center justify-center flex-shrink-0">
                    {Icon ? (
                      <Icon className="w-5 h-5 text-accent" />
                    ) : (
                      <span className="text-xs font-mono text-muted-foreground">
                        {kind}
                      </span>
                    )}
                  </div>

                  {/* Content */}
                  <div className="flex-1 min-w-0">
                    <button
                      className="flex items-center gap-2 mb-1 hover:underline cursor-crosshair"
                      onClick={() =>
                        addWindow("kind", { number: String(kind) })
                      }
                    >
                      <code className="text-sm font-mono font-semibold">
                        {kind}
                      </code>
                      <span className="text-sm font-semibold">
                        {kindInfo?.name || `Kind ${kind}`}
                      </span>
                      {hasRichRenderer && (
                        <Sparkles className="h-3.5 w-3.5 text-accent flex-shrink-0" />
                      )}
                    </button>
                    <p className="text-sm text-muted-foreground mb-2">
                      {kindInfo?.description || "No description available"}
                    </p>
                    {kindInfo?.nip && <NIPBadge nipNumber={kindInfo.nip} />}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-center py-12 text-muted-foreground">
          <p className="text-lg mb-2">No kinds match "{search}"</p>
          <p className="text-sm">Try searching for a different term</p>
        </div>
      )}
      <KeyboardSelectionStatus status={selection.status} />
    </CenteredContent>
  );
}
