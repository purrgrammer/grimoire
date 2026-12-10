import { useMemo, useCallback } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkNostrMentions } from "applesauce-content/markdown";
import { UserName } from "./UserName";
import { EmbeddedEvent } from "./EmbeddedEvent";
import { MediaEmbed } from "./MediaEmbed";
import { SyntaxHighlight } from "@/components/SyntaxHighlight";
import { CodeCopyButton } from "@/components/CodeCopyButton";
import { useCopy } from "@/hooks/useCopy";
import { useAddWindow } from "@/core/state";
import { parseNostrMentionHref } from "@/lib/nostr-mention-href";
import { resolveHttpUrl, safeHref } from "@/lib/safe-url";
import type { NostrEvent } from "@/types/nostr";

/**
 * Component to render nostr: mentions inline
 */
function NostrMention({
  href,
  sourceEvent,
}: {
  href: string;
  sourceEvent?: NostrEvent;
}) {
  const addWindow = useAddWindow();
  const mention = parseNostrMentionHref(href);

  switch (mention.type) {
    case "profile":
      return (
        <span className="inline-flex items-center">
          <UserName
            pubkey={mention.pubkey}
            className="text-accent font-semibold"
          />
        </span>
      );
    case "event":
      return (
        <EmbeddedEvent
          eventPointer={mention.pointer}
          context={sourceEvent}
          onOpen={(id) => {
            addWindow(
              "open",
              { id: id as string },
              `Event ${(id as string).slice(0, 8)}...`,
            );
          }}
        />
      );
    case "address": {
      const { pointer } = mention;
      return (
        <EmbeddedEvent
          addressPointer={pointer}
          context={sourceEvent}
          onOpen={(opened) => {
            addWindow(
              "open",
              opened,
              `${pointer.kind}:${pointer.identifier.slice(0, 8)}...`,
            );
          }}
        />
      );
    }
    case "unknown":
      return (
        <span className="text-muted-foreground">{mention.identifier}</span>
      );
    case "invalid":
      // If parsing fails, just render as a regular link
      console.error("Failed to parse nostr link:", href, mention.error);
      return <NostrHrefLink href={href} />;
    case "link":
      // Not a nostr identifier: return the href as-is
      return <NostrHrefLink href={href} />;
  }
}

function NostrHrefLink({ href }: { href: string }) {
  return (
    <a
      href={safeHref(href, NOSTR_SCHEME)}
      className="text-accent underline decoration-dotted break-all"
      target="_blank"
      rel="noopener noreferrer"
    >
      {href}
    </a>
  );
}

/**
 * Code block wrapper with copy button
 * Renders syntax-highlighted code or plain code with a copy button
 */
export function CodeBlock({
  code,
  language,
}: {
  code: string;
  language: string | null;
}) {
  const { copy, copied } = useCopy();

  // Check if code is a single line (hide copy button for one-liners)
  const isSingleLine = !code.includes("\n");

  return (
    <div className="relative my-4">
      {language ? (
        <SyntaxHighlight code={code} language={language} />
      ) : (
        <pre
          className={`bg-muted p-4 border border-border rounded overflow-x-auto max-w-full ${isSingleLine ? "" : "pr-12"}`}
        >
          <code className="text-xs font-mono">{code}</code>
        </pre>
      )}
      {!isSingleLine && (
        <CodeCopyButton onCopy={() => copy(code)} copied={copied} />
      )}
    </div>
  );
}

export interface MarkdownContentProps {
  content: string;
  canonicalUrl?: string | null;
  /**
   * The event this markdown came from, for relay selection on `nostr:`
   * mentions. A mention in a long-form body usually carries no inline relay
   * hint, while the event itself lists where to look in its "q"/"r"/"e"/"a"
   * tags — see `eventLoader`. Pass the event whose content is being rendered,
   * and only a store-stable object: it reaches the loader effect's deps.
   */
  sourceEvent?: NostrEvent;
}

// Stable module-level constants — never recreated between renders
const NOSTR_SCHEME = ["nostr:"];
// mailto: is the one non-web scheme react-markdown passes that a reader
// clicks on purpose; irc/xmpp links render as text.
const LINK_SCHEMES = ["https:", "http:", "mailto:"];
const REMARK_PLUGINS = [remarkGfm, remarkNostrMentions];

/** A link's href: http(s)/mailto as written, or resolved against the base. */
function linkHref(href: string, base: string | null): string | undefined {
  return safeHref(href, LINK_SCHEMES) ?? resolveHttpUrl(href, base);
}

function urlTransform(url: string) {
  if (url.startsWith("nostr:")) return url;
  return defaultUrlTransform(url);
}

/**
 * Shared markdown renderer for Nostr content (articles, NIPs, etc.)
 * Handles nostr: mentions, syntax highlighting, media embeds, and relative URLs
 */
export function MarkdownContent({
  content,
  canonicalUrl = null,
  sourceEvent,
}: MarkdownContentProps) {
  const addWindow = useAddWindow();

  // Resolve relative URLs against the canonical URL; http(s) results only
  const resolveUrl = useCallback(
    (url: string): string | null => resolveHttpUrl(url, canonicalUrl) ?? null,
    [canonicalUrl],
  );

  // Memoize the processed content string
  const processedContent = useMemo(
    () => content.replace(/\\n/g, "\n"),
    [content],
  );

  // Memoize components object to prevent ReactMarkdown from remounting children
  const components = useMemo(
    () => ({
      // Enable images with zoom
      img: ({ src, alt }: { src?: string; alt?: string }) => {
        if (!src) return null;

        const resolvedUrl = resolveUrl(src);
        if (!resolvedUrl) {
          // Can't resolve URL - show fallback
          return (
            <div className="my-4 p-4 border border-border rounded-lg bg-muted/10 text-sm text-muted-foreground">
              <p>Media unavailable (relative URL without base)</p>
              <p className="text-xs mt-1 break-all">{src}</p>
            </div>
          );
        }

        return (
          <MediaEmbed
            url={resolvedUrl}
            alt={alt}
            preset="preview"
            enableZoom
            className="my-4"
          />
        );
      },
      // Handle links: nostr mentions, NIP links, and regular URLs
      a: ({
        href,
        children,
        ...props
      }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => {
        if (!href) return null;

        // Render nostr: mentions inline
        if (href.startsWith("nostr:")) {
          return <NostrMention href={href} sourceEvent={sourceEvent} />;
        }

        // Check if it's a relative NIP link (e.g., "./01.md" or "01.md")
        const isRelativeLink =
          !href.startsWith("http://") && !href.startsWith("https://");
        if (isRelativeLink && (href.endsWith(".md") || href.includes(".md#"))) {
          // Extract NIP number from various formats (numeric 1-3 digits or hex A0-FF)
          const nipMatch = href.match(/([0-9A-F]{1,3})\.md/i);
          if (nipMatch) {
            const nipNumber = nipMatch[1].toUpperCase();
            return (
              <a
                href={`#nip-${nipNumber}`}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  addWindow("nip", { number: nipNumber }, `NIP ${nipNumber}`);
                }}
                className="text-accent underline decoration-dotted cursor-crosshair hover:text-accent/80"
              >
                {children}
              </a>
            );
          }
        }

        // Regular links with break-all for long URLs. react-markdown's own
        // transform already drops script schemes; this also refuses data:,
        // and resolves a relative link against the article's site, not ours.
        return (
          <a
            href={linkHref(href, canonicalUrl)}
            className="text-accent underline decoration-dotted break-all"
            target="_blank"
            rel="noopener noreferrer"
            {...props}
          >
            {children}
          </a>
        );
      },
      // Don't render pre wrapper when we have a CodeBlock (it has its own container)
      pre: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
      // Style adjustments for dark theme
      h1: (props: React.HTMLAttributes<HTMLHeadingElement>) => (
        <h1 className="text-2xl font-bold mt-8 mb-4" {...props} />
      ),
      h2: (props: React.HTMLAttributes<HTMLHeadingElement>) => (
        <h2 className="text-xl font-bold mt-6 mb-3" {...props} />
      ),
      h3: (props: React.HTMLAttributes<HTMLHeadingElement>) => (
        <h3 className="text-lg font-bold mt-4 mb-2" {...props} />
      ),
      p: (props: React.HTMLAttributes<HTMLParagraphElement>) => (
        <p className="text-sm leading-relaxed mb-4" {...props} />
      ),
      code: ({ className, children, ...props }: any) => {
        const match = /language-(\w+)/.exec(className || "");
        const language = match ? match[1] : null;
        const code = String(children).replace(/\n$/, "");

        // Inline code (no language)
        if (!language) {
          // em-relative so the chip tracks the surrounding prose; `clone` keeps
          // the padding and rounding on both halves of a wrapped chip.
          return (
            <code
              className="bg-muted px-[0.3em] py-[0.1em] rounded text-[0.9em] font-mono box-decoration-clone"
              {...props}
            >
              {children}
            </code>
          );
        }

        // Block code with syntax highlighting and copy button
        return <CodeBlock code={code} language={language} />;
      },
      blockquote: (props: React.HTMLAttributes<HTMLQuoteElement>) => (
        <blockquote
          className="border-l-4 border-muted pl-4 italic text-muted-foreground my-4"
          {...props}
        />
      ),
      ul: (props: React.HTMLAttributes<HTMLUListElement>) => (
        <ul
          className="text-sm leading-relaxed list-disc list-inside my-4 space-y-2"
          {...props}
        />
      ),
      ol: (props: React.HTMLAttributes<HTMLOListElement>) => (
        <ol
          className="text-sm leading-relaxed list-decimal list-inside my-4 space-y-2"
          {...props}
        />
      ),
      hr: () => <hr className="my-4" />,
    }),
    [resolveUrl, canonicalUrl, addWindow, sourceEvent],
  );

  return (
    <article className="prose prose-invert prose-sm max-w-none">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        skipHtml
        urlTransform={urlTransform}
        components={components}
      >
        {processedContent}
      </ReactMarkdown>
    </article>
  );
}
