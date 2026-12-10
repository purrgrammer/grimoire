// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import type { NostrEvent } from "@/types/nostr";
import { ExternalLink } from "../ExternalLink";
import { PlainLink } from "./LinkPreview/PlainLink";
import { UrlItem } from "./lists/UrlList";
import { AsciiDocContent } from "./AsciiDocContent";
import { MarkdownContent } from "./MarkdownContent";
import { Kind0Renderer } from "./kinds/ProfileRenderer";

/**
 * React refuses a `javascript:` href and nothing else: `data:`, `vbscript:`,
 * `file:` and `blob:` from a profile, a tag or an article body reach the DOM
 * as written. Every link these components build from event data must come
 * out http(s) or not be a link at all.
 */

const profile = vi.hoisted(() => ({ current: {} as Record<string, string> }));

vi.mock("@/core/state", () => ({ useAddWindow: () => vi.fn() }));
vi.mock("@/hooks/useProfile", () => ({ useProfile: () => profile.current }));
vi.mock("./UserName", () => ({ UserName: () => <span>name</span> }));
vi.mock("./nip05", () => ({ default: () => <span>nip05</span> }));
vi.mock("./RichText", () => ({ RichText: () => <span>about</span> }));
vi.mock("./RichText/Mention", () => ({ Mention: () => <span>mention</span> }));
vi.mock("./kinds/BaseEventRenderer", () => ({
  BaseEventContainer: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
// What the image resolver hands on is the thing under test.
vi.mock("./MediaEmbed", () => ({
  MediaEmbed: ({ url }: { url: string }) => <img data-media={url} alt="" />,
}));

afterEach(() => {
  cleanup();
  profile.current = {};
});

const UNSAFE = [
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  "file:///etc/passwd",
  "blob:https://evil.example/0000",
  "java\tscript:alert(1)",
  "%6Aavascript:alert(1)",
];

function hrefs(container: HTMLElement): string[] {
  return [...container.querySelectorAll("a")]
    .map((a) => a.getAttribute("href"))
    .filter((h): h is string => h !== null);
}

function expectNoUnsafeHref(container: HTMLElement) {
  for (const href of hrefs(container)) {
    expect(new URL(href, "https://grimoire.test/").protocol).toMatch(
      /^https?:$/,
    );
  }
}

describe.each(UNSAFE)("unsafe URL %s", (url) => {
  it("ExternalLink renders no href", () => {
    const { container } = render(<ExternalLink href={url}>x</ExternalLink>);
    expect(hrefs(container)).toEqual([]);
  });

  it("PlainLink renders no href", () => {
    const { container } = render(<PlainLink url={url} />);
    expect(hrefs(container)).toEqual([]);
  });

  it("UrlItem renders no href", () => {
    const { container } = render(<UrlItem url={url} />);
    expect(hrefs(container)).toEqual([]);
  });

  it("a kind 0 website renders no href", () => {
    profile.current = { website: url };
    const event = {
      id: "ab".repeat(32),
      pubkey: "cd".repeat(32),
      created_at: 1,
      kind: 0,
      tags: [],
      content: "",
      sig: "ef".repeat(64),
    } as NostrEvent;
    const { container } = render(<Kind0Renderer event={event} />);
    expect(hrefs(container)).toEqual([]);
  });

  it("an AsciiDoc link: macro renders no href", () => {
    const { container } = render(
      <AsciiDocContent content={`See link:${url.replace(/\s/g, "")}[here].`} />,
    );
    expectNoUnsafeHref(container);
  });

  it("a markdown canonical base cannot make a relative URL unsafe", () => {
    const { container } = render(
      <MarkdownContent
        content={"![img](#x)\n\n[link](?q)"}
        canonicalUrl={url}
      />,
    );
    expectNoUnsafeHref(container);
    for (const img of container.querySelectorAll("[data-media]")) {
      expect(img.getAttribute("data-media")).toMatch(/^https?:/);
    }
  });
});

describe("safe URLs still link", () => {
  it("keeps http(s) links", () => {
    const { container } = render(
      <>
        <ExternalLink href="https://a.example/x">a</ExternalLink>
        <PlainLink url="https://b.example/" />
        <UrlItem url="http://c.example/" />
      </>,
    );
    expect(hrefs(container)).toEqual([
      "https://a.example/x",
      "https://b.example/",
      "http://c.example/",
    ]);
  });

  it("resolves a markdown relative URL against an http(s) canonical", () => {
    const { container } = render(
      <MarkdownContent
        content={
          "![img](pic.png)\n\n[next](part-2)\n\n[mail](mailto:a@b.example)"
        }
        canonicalUrl="https://blog.example/posts/one"
      />,
    );
    expect(
      container.querySelector("[data-media]")?.getAttribute("data-media"),
    ).toBe("https://blog.example/posts/pic.png");
    expect(hrefs(container)).toEqual([
      "https://blog.example/posts/part-2",
      "mailto:a@b.example",
    ]);
  });

  it("keeps an AsciiDoc https or mailto link", () => {
    const { container } = render(
      <AsciiDocContent content="See link:https://a.example/doc[here] or link:mailto:a@b.example[mail]." />,
    );
    expect(hrefs(container)).toEqual([
      "https://a.example/doc",
      "mailto:a@b.example",
    ]);
  });

  it("keeps a markdown link to a nostr: URI that is not an identifier", () => {
    const { container } = render(
      <MarkdownContent content="[x](nostr:not-an-identifier)" />,
    );
    expect(hrefs(container)).toEqual(["nostr:not-an-identifier"]);
  });
});
