// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Specimen } from "./Specimen";
import { SECTIONS } from "./sections";
import { PRODUCT_NAME } from "../name";

// jsdom has no layout, so it has no scrolling either. Paging calls it.
beforeAll(() => {
  Element.prototype.scrollTo = () => {};
});

afterEach(cleanup);

const section = (title: string) => screen.getByRole("region", { name: title });

describe("the specimen", () => {
  it("is titled with the product's name", () => {
    render(<Specimen />);
    expect(
      screen.getByRole("heading", { level: 1, name: PRODUCT_NAME }),
    ).toBeTruthy();
  });

  it("renders every scene, the grammar and every component section", () => {
    render(<Specimen />);
    const titles = [
      ...SECTIONS.scenes,
      ...SECTIONS.grammar,
      ...SECTIONS.components,
    ];
    expect(titles).toHaveLength(17);
    for (const title of titles) {
      expect(
        screen.getByRole("heading", { level: 2, name: title }),
        title,
      ).toBeTruthy();
      expect(section(title), title).toBeTruthy();
    }
  });

  it("shows no stock theme: the switcher offers this system's two stones", () => {
    render(<Specimen />);
    const switcher = screen.getAllByRole("radiogroup", { name: "Theme" })[0];
    expect(
      within(switcher)
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label") ?? radio.textContent),
    ).toEqual(["Jade", "Soapstone"]);
  });
});

describe("AppIcon", () => {
  it("names each kind in words, so the shape is never the only cue", () => {
    render(<Specimen />);
    const icons = within(section("AppIcon"));
    expect(icons.getByRole("button", { name: "Feed, built in" })).toBeTruthy();
    expect(icons.getAllByRole("button", { name: "Tideline, app" })).not.toEqual(
      [],
    );
    expect(
      icons.getAllByRole("button", { name: "Mira's blog, site" }),
    ).not.toEqual([]);
  });

  it("says each state in its name", () => {
    render(<Specimen />);
    const icons = within(section("AppIcon"));
    expect(
      icons.getByRole("button", { name: "Tideline, app, 3 new" }),
    ).toBeTruthy();
    expect(
      icons.getByRole("button", { name: "Tideline, app, opening" }),
    ).toBeTruthy();
    expect(
      icons.getByRole("button", {
        name: "Tideline, app, couldn't be verified",
      }),
    ).toBeTruthy();
    expect(
      icons.getByRole("button", { name: "Mira's blog, site, 12 new" }),
    ).toBeTruthy();
    expect(
      icons.getByRole("button", {
        name: "Mira's blog, site, couldn't be verified",
      }),
    ).toBeTruthy();
  });

  it("offers a labelled remove control while editing, and only then", () => {
    render(<Specimen />);
    const icons = within(section("AppIcon"));
    expect(icons.getByRole("button", { name: "Remove Tideline" })).toBeTruthy();
    expect(
      icons.getByRole("button", { name: "Remove Mira's blog" }),
    ).toBeTruthy();
    expect(icons.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
  });
});

describe("Home", () => {
  it("has no remove controls at rest", () => {
    render(<Specimen />);
    const morning = within(section("Morning"));
    expect(morning.queryAllByRole("button", { name: /^Remove / })).toEqual([]);
  });

  it("exposes a labelled remove button for every seal and widget in edit mode", () => {
    render(<Specimen />);
    const morning = within(section("Morning"));
    fireEvent.click(morning.getByRole("button", { name: "Edit Home" }));

    for (const name of [
      "Remove Tideline",
      "Remove Mira's blog",
      "Remove Feed",
      "Remove Mentions widget",
      "Remove Latest widget",
    ]) {
      expect(morning.getByRole("button", { name }), name).toBeTruthy();
    }
  });

  it("removes a seal from Home when its remove button is pressed", () => {
    render(<Specimen />);
    const morning = within(section("Morning"));
    fireEvent.click(morning.getByRole("button", { name: "Edit Home" }));
    fireEvent.click(morning.getByRole("button", { name: "Remove Tideline" }));

    expect(
      morning.queryByRole("button", { name: /^Tideline, app/ }),
    ).toBeNull();
    fireEvent.click(morning.getByRole("button", { name: "Done" }));
    expect(morning.queryAllByRole("button", { name: /^Remove / })).toEqual([]);
  });

  it("leaves an empty, labelled slot when a seal is taken out of the dock", () => {
    render(<Specimen />);
    const morning = within(section("Morning"));
    fireEvent.click(morning.getByRole("button", { name: "Edit Home" }));
    fireEvent.click(morning.getByRole("button", { name: "Remove Chat" }));

    expect(
      morning.getByRole("button", { name: "Empty dock slot 3. Add an app" }),
    ).toBeTruthy();
  });

  it("lets every page be reached without swiping", () => {
    render(<Specimen />);
    const morning = within(section("Morning"));
    const first = morning.getByRole("button", { name: "Home, page 1 of 2" });
    const second = morning.getByRole("button", {
      name: "Reading, page 2 of 2",
    });
    expect(first.getAttribute("aria-current")).toBe("page");

    fireEvent.click(second);
    expect(second.getAttribute("aria-current")).toBe("page");
    expect(first.getAttribute("aria-current")).toBeNull();
  });
});

describe("the theme switcher", () => {
  const activeMode = () =>
    document.querySelector("[data-astryx-theme]")?.getAttribute("data-theme");

  it("starts on Jade and changes the active theme to Soapstone and back", () => {
    render(<Specimen />);
    expect(
      document
        .querySelector("[data-astryx-theme]")
        ?.getAttribute("data-astryx-theme"),
    ).toBe("talisman");
    expect(activeMode()).toBe("dark");

    const switcher = screen.getAllByRole("radiogroup", { name: "Theme" })[0];
    fireEvent.click(within(switcher).getByRole("radio", { name: "Soapstone" }));
    expect(activeMode()).toBe("light");

    fireEvent.click(within(switcher).getByRole("radio", { name: "Jade" }));
    expect(activeMode()).toBe("dark");
  });
});

describe("the words", () => {
  it("say what read-only means, and what adding a setup leaves alone", () => {
    render(<Specimen />);
    expect(
      within(section("AppListing")).getAllByText(
        "You're signed in to read. This app can read, and it can't post.",
      ),
    ).not.toEqual([]);
    expect(
      within(section("AppListing")).getAllByText(
        "Checked: matches what Wren published",
      ),
    ).not.toEqual([]);
    const setup = within(section("Get a setup"));
    expect(setup.getByRole("button", { name: "Add 2 pages" })).toBeTruthy();
    expect(setup.getByText("Your pages stay as they are.")).toBeTruthy();
    expect(
      within(section("SignInSheet")).getAllByText(/Nothing will be posted/),
    ).not.toEqual([]);
    expect(
      screen.getAllByRole("heading", {
        name: "Apps and sites by people you follow",
      }),
    ).not.toEqual([]);
  });

  it("never shouts or sells", () => {
    const { container } = render(<Specimen />);
    const text = container.textContent ?? "";
    expect(text).not.toContain("!");
    expect(text).not.toMatch(
      /\b(just|simple|simply|easy|easily|quick|quickly)\b/i,
    );
  });
});
