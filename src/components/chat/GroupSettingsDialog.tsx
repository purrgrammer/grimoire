import { useState } from "react";
import { Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { GroupMetadataEdit } from "@/lib/nip29/moderation";

interface GroupSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: Required<GroupMetadataEdit>;
  /** Resolves true when the relay accepted the edit, which closes the dialog. */
  onSave: (edit: GroupMetadataEdit) => Promise<boolean>;
}

/**
 * Edit a NIP-29 group's name, description and picture (`kind:9002`).
 *
 * Only the fields that changed are sent as edits; the adapter carries every
 * other field of the group's metadata over untouched.
 */
export function GroupSettingsDialog({
  open,
  onOpenChange,
  initial,
  onSave,
}: GroupSettingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {/* Mounted per opening, so the form always starts from the group's
            current values rather than from the last thing typed. */}
        {open && (
          <GroupSettingsForm
            initial={initial}
            onSave={onSave}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function GroupSettingsForm({
  initial,
  onSave,
  onClose,
}: {
  initial: Required<GroupMetadataEdit>;
  onSave: (edit: GroupMetadataEdit) => Promise<boolean>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [about, setAbout] = useState(initial.about);
  const [picture, setPicture] = useState(initial.picture);
  const [saving, setSaving] = useState(false);

  const edit: GroupMetadataEdit = {
    ...(name.trim() !== initial.name ? { name } : {}),
    ...(about.trim() !== initial.about ? { about } : {}),
    ...(picture.trim() !== initial.picture ? { picture } : {}),
  };
  const dirty = Object.keys(edit).length > 0;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!dirty || saving) return;
    setSaving(true);
    const saved = await onSave(edit);
    setSaving(false);
    if (saved) onClose();
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <DialogHeader>
        <DialogTitle>Edit group</DialogTitle>
        <DialogDescription>
          The relay applies the change if your role allows it.
        </DialogDescription>
      </DialogHeader>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Name
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="text-foreground"
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        About
        <Textarea
          value={about}
          onChange={(e) => setAbout(e.target.value)}
          rows={3}
          className="text-foreground"
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Picture URL
        <Input
          value={picture}
          onChange={(e) => setPicture(e.target.value)}
          inputMode="url"
          className="text-foreground"
        />
      </label>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!dirty || saving}>
          {saving && <Loader2 className="size-4 animate-spin" />}
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
