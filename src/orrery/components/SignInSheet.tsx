import { useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Sheet } from "./Sheet";
import { looksLikeIdentity } from "../identity";

export type SignInStatus = "idle" | "checking" | "not-found";

export interface SignInFormProps {
  /** For the specimen: start in a given state with a given value. */
  initialValue?: string;
  status?: SignInStatus;
  onSubmit?: (identity: string) => void;
}

/**
 * Read-only sign-in: who you are, and nothing that can act as you. It takes
 * an npub or a Nostr address, and says plainly that nothing will be posted.
 * The content of SignInSheet; the specimen also shows it at rest.
 */
export function SignInForm({
  initialValue = "",
  status = "idle",
  onSubmit,
}: SignInFormProps) {
  const [value, setValue] = useState(initialValue);
  const [tried, setTried] = useState(false);
  const invalid = tried && !looksLikeIdentity(value);

  const submit = () => {
    setTried(true);
    if (looksLikeIdentity(value)) onSubmit?.(value.trim());
  };

  return (
    <form
      className="tal-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <h3 className="tal-form__title">Sign in to read</h3>
      <p className="tal-form__lede">
        Tell us who you are and Home fills with what you follow. Nothing will be
        posted: there's no key here to post with.
      </p>
      <TextInput
        label="Your npub or Nostr address"
        placeholder="npub1… or you@example.com"
        value={value}
        onChange={(next) => setValue(next)}
        size="lg"
        width="100%"
        autoComplete="username"
        autoCapitalize="none"
        hasAutoCorrect={false}
        hasSpellCheck={false}
        enterKeyHint="go"
        isLoading={status === "checking"}
        status={
          invalid
            ? {
                type: "error",
                message:
                  "That doesn't look like an npub or an address. An npub starts with npub1.",
              }
            : status === "not-found"
              ? {
                  type: "error",
                  message:
                    "Couldn't find that address. Check the spelling, or use your npub.",
                }
              : undefined
        }
      />
      <Button
        label={status === "checking" ? "Looking you up" : "Sign in to read"}
        type="submit"
        variant="primary"
        size="lg"
        width="100%"
        isLoading={status === "checking"}
      />
    </form>
  );
}

export interface SignInSheetProps extends SignInFormProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}

export function SignInSheet({
  isOpen,
  onOpenChange,
  ...form
}: SignInSheetProps) {
  return (
    <Sheet
      label="Sign in to read"
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      purpose="form"
    >
      <SignInForm {...form} />
    </Sheet>
  );
}
