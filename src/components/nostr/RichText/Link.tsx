import { useState } from "react";
import { MediaDialog } from "../MediaDialog";
import { MediaEmbed } from "../MediaEmbed";
import { PlainLink } from "../LinkPreview";
import { CompactMediaRenderer } from "../CompactMediaRenderer";
import { useDecryptedMedia } from "@/hooks/useDecryptedMedia";
import { useMediaType } from "@/hooks/useMediaType";
import { useRichTextOptions, useRichTextEvent } from "../RichText";
import { mediaTypeOf } from "@/lib/imeta";
import { findMediaHint } from "@/lib/media-type";
import { useSettings } from "@/hooks/useSettings";

function MediaPlaceholder({ type }: { type: "image" | "video" | "audio" }) {
  return <span className="text-muted-foreground">[{type}]</span>;
}

interface LinkNodeProps {
  node: {
    href: string;
  };
}

export function Link({ node }: LinkNodeProps) {
  const options = useRichTextOptions();
  const event = useRichTextEvent();
  const { settings } = useSettings();
  const [dialogOpen, setDialogOpen] = useState(false);
  const { href } = node;

  // Check global loadMedia setting
  const loadMedia = settings?.appearance?.loadMedia ?? true;

  // Check if media should be shown
  const shouldShowMedia = options.showMedia;

  // What the event says about this URL: its imeta, or a kind 1063's own tags.
  const imeta = findMediaHint(event, href);
  /**
   * An encrypted attachment's URL serves CIPHERTEXT, so the decryption has to
   * happen HERE — where the imeta and the href meet — rather than inside one
   * renderer. Doing it in `CompactMediaRenderer` alone missed every reader with
   * media loading ON, which renders `MediaEmbed` directly and never passes
   * through it.
   *
   * For an unencrypted link this is `href` unchanged, so every branch below can
   * use it unconditionally.
   */
  const media = useDecryptedMedia(href, imeta);

  /**
   * What this is, from the imeta when it says, from the URL's extension
   * otherwise — and when neither says, from the server, asked with a `HEAD`.
   *
   * `isImageURL` and friends read the extension, and a content-addressed URL
   * has none — `https://blossom.example/<sha256>` is every encrypted
   * attachment, since the ciphertext's hash is its address, and most plain
   * Blossom uploads besides. Those all rendered as plain links: decrypted
   * correctly, verified correctly, and then shown as a line of blue text.
   *
   * The probe only runs where the media would load anyway: a body with media
   * off, or a reader who turned media loading off, gets no request made on
   * their behalf and sees the link it always saw.
   */
  const { type } = useMediaType(href, mediaTypeOf(imeta), {
    probe: shouldShowMedia && loadMedia,
  });

  const handleAudioClick = () => {
    setDialogOpen(true);
  };

  // An attachment that would not decrypt, or whose plaintext did not match the
  // hash it was published with, must NOT fall back to the ciphertext URL —
  // rendering whatever the host served is what the hash exists to prevent.
  if (media.failed) {
    return (
      <span className="my-1 block text-xs text-muted-foreground">
        This attachment could not be decrypted, or did not match the hash it was
        published with.
      </span>
    );
  }
  const src = media.url;

  // Render appropriate link type
  if (type === "image") {
    if (shouldShowMedia && options.showImages) {
      if (!src) return <MediaPlaceholder type="image" />;
      if (!loadMedia) {
        return (
          <CompactMediaRenderer
            url={href}
            src={src}
            type="image"
            imeta={imeta}
          />
        );
      }
      return (
        <MediaEmbed
          url={src}
          author={event?.pubkey}
          type="image"
          preset="inline"
          enableZoom
          className="my-2 inline-block"
        />
      );
    }
    return <MediaPlaceholder type="image" />;
  }

  if (type === "video") {
    if (shouldShowMedia && options.showVideos) {
      if (!src) return <MediaPlaceholder type="video" />;
      if (!loadMedia) {
        return (
          <CompactMediaRenderer
            url={href}
            src={src}
            type="video"
            imeta={imeta}
          />
        );
      }
      return (
        <MediaEmbed
          url={src}
          author={event?.pubkey}
          type="video"
          preset="inline"
          className="my-2 inline-block"
        />
      );
    }
    return <MediaPlaceholder type="video" />;
  }

  if (type === "audio") {
    if (shouldShowMedia && options.showAudio) {
      if (!src) return <MediaPlaceholder type="audio" />;
      if (!loadMedia) {
        return (
          <CompactMediaRenderer
            url={href}
            src={src}
            type="audio"
            imeta={imeta}
          />
        );
      }
      return (
        <>
          <MediaEmbed
            url={src}
            author={event?.pubkey}
            type="audio"
            onAudioClick={handleAudioClick}
            className="my-2 inline-block"
          />
          <MediaDialog
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            urls={[src]}
            types={{ [src]: "audio" }}
            initialIndex={0}
          />
        </>
      );
    }
    return <MediaPlaceholder type="audio" />;
  }

  // Plain link for non-media URLs — and for one whose type is still being asked
  return <PlainLink url={href} />;
}
