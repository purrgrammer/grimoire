// @vitest-environment happy-dom
/**
 * "merged in <icon> <repo>" rendered the icon on one line and the name on the
 * next: the PR card passed `line-clamp-1`, which tailwind-merge resolved
 * against `flex` and turned the link into a vertical `-webkit-box`. Icon and
 * name are one unit — one wrapper, never wrapping, the name ellipsized.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

vi.mock("@/hooks/useNostrEvent", () => ({ useNostrEvent: () => undefined }));
vi.mock("@/core/state", () => ({ useAddWindow: () => () => {} }));

import { RepositoryLink } from "./RepositoryLink";

const address = `30617:${"ab".repeat(32)}:armada`;

afterEach(cleanup);

describe("RepositoryLink", () => {
  for (const inline of [false, true]) {
    it(`keeps icon and name in one non-wrapping unit (inline=${inline})`, () => {
      const { container } = render(
        <RepositoryLink repoAddress={address} inline={inline} />,
      );
      const root = container.firstElementChild as HTMLElement;
      const classes = root.className.split(" ");
      expect(classes).toContain(inline ? "inline-flex" : "flex");
      expect(classes).toContain("whitespace-nowrap");
      expect(classes).not.toContain("line-clamp-1");

      const [icon, name] = Array.from(root.children);
      expect(icon.tagName.toLowerCase()).toBe("svg");
      expect(name.textContent).toBe("armada");
      expect(name.className.split(" ")).toContain("truncate");
    });
  }
});
