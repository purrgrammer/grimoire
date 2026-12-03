import { useState, useRef, useEffect } from "react";
import { Search, X } from "lucide-react";
import { VALID_NIPS, NIP_TITLES } from "@/constants/nips";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { NIPBadge } from "./NIPBadge";
import { useAddWindow } from "@/core/state";
import { CenteredContent } from "./ui/CenteredContent";
import { useCopy } from "@/hooks/useCopy";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";
import {
  selectedItemProps,
  useKeyboardSelection,
} from "@/hooks/useKeyboardSelection";
import { KeyboardSelectionStatus } from "./KeyboardSelectionStatus";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

/**
 * NipsViewer - Documentation introspection command
 * Shows all Nostr Implementation Possibilities (NIPs)
 */
export default function NipsViewer() {
  const [search, setSearch] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const addWindow = useAddWindow();

  // Autofocus on mount
  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  // Sort NIPs: numeric first (01-99), then hex (7D, A0, etc.)
  const sortedNips = [...VALID_NIPS].sort((a, b) => {
    const aIsHex = /^[A-F]/.test(a);
    const bIsHex = /^[A-F]/.test(b);

    // If both are hex or both are numeric, sort alphabetically
    if (aIsHex === bIsHex) {
      return a.localeCompare(b);
    }

    // Numeric before hex
    return aIsHex ? 1 : -1;
  });

  // Filter NIPs by search term (matches NIP number or title)
  const filteredNips = search
    ? sortedNips.filter((nipId) => {
        const title = NIP_TITLES[nipId] || "";
        const searchLower = search.toLowerCase();
        return (
          nipId.toLowerCase().includes(searchLower) ||
          title.toLowerCase().includes(searchLower)
        );
      })
    : sortedNips;

  // Per-window keys (issue #21): ↑/↓ walk the filtered list, Enter opens the
  // selected NIP, c copies its name. Enter presses the row's own badge, so it
  // opens exactly what a click opens (a community NIP opens its event).
  const { copy } = useCopy();
  const selection = useKeyboardSelection({
    items: filteredNips,
    getId: (nipId) => nipId,
    onOpen: () =>
      selection.getSelectedElement()?.querySelector("button")?.click(),
    label: "NIP",
  });
  useWindowKeyActions({
    ...selection.actions,
    copy: () => {
      if (!selection.selectedItem) return false;
      copy(`NIP-${selection.selectedItem}`);
      toast.success(`NIP-${selection.selectedItem} copied`);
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
    } else if (e.key === "Enter" && selection.selectedItem) {
      selection.actions.openItem?.();
    } else if (e.key === "Enter" && filteredNips.length === 1) {
      // Open the single result when Enter is pressed
      const nipId = filteredNips[0];
      addWindow("nip", { number: nipId });
    }
  };

  return (
    <CenteredContent>
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold mb-2">
          {search
            ? `Showing ${filteredNips.length} of ${sortedNips.length} NIPs`
            : `Nostr Implementation Possibilities (${sortedNips.length})`}
        </h1>
        <p className="text-sm text-muted-foreground mb-4">
          Protocol specifications and extensions for the Nostr network. Click
          any NIP to view its full specification document.
        </p>

        {/* Search Input */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            ref={searchInputRef}
            type="text"
            placeholder="Search NIPs by number or title..."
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

      {/* NIP List */}
      {filteredNips.length > 0 ? (
        <div className="flex flex-col gap-0" {...selection.listProps}>
          {filteredNips.map((nipId) => {
            const selected = selectedItemProps(selection.isSelected(nipId));
            return (
              <div
                key={nipId}
                {...selected}
                className={cn("flex flex-col", selected.className)}
              >
                <NIPBadge
                  // The badge's own card background would cover the tint.
                  className={cn(
                    "border-none",
                    selected.className && "bg-transparent!",
                  )}
                  showName
                  nipNumber={nipId}
                />
              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-center py-12 text-muted-foreground">
          <p className="text-lg mb-2">No NIPs match "{search}"</p>
          <p className="text-sm">Try searching for a different term</p>
        </div>
      )}
      <KeyboardSelectionStatus status={selection.status} />
    </CenteredContent>
  );
}
