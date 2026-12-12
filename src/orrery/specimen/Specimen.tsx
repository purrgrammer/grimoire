import { useState, type ReactNode } from "react";
import { Theme } from "@astryxdesign/core/theme";
import { Button } from "@astryxdesign/core/Button";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { useToast } from "@astryxdesign/core/Toast";
import { AppFrame } from "../components/AppFrame";
import { AppIcon } from "../components/AppIcon";
import { AppListing } from "../components/AppListing";
import { AppSwitcher } from "../components/AppSwitcher";
import { CustomizeForm, CustomizeSheet } from "../components/CustomizeSheet";
import { Dock } from "../components/Dock";
import { HomePage } from "../components/HomePage";
import { Lip } from "../components/Lip";
import { PageStrokes } from "../components/PageStrokes";
import { SetupPreview } from "../components/SetupPreview";
import { Sheet, SheetAtRest } from "../components/Sheet";
import { Shelf } from "../components/Shelf";
import { SignInForm, SignInSheet } from "../components/SignInSheet";
import { SiteBar } from "../components/SiteBar";
import { Widget } from "../components/Widget";
import {
  dockApps,
  feed,
  followedShelf,
  homePages,
  latestWidget,
  liveWidget,
  mentionsWidget,
  mirasBlog,
  openApps,
  quill,
  readingSetup,
  tideline,
} from "../fixtures";
import { PRODUCT_NAME } from "../name";
import { MODES, theme, type Mode } from "../theme/theme";
import { tokens } from "../theme/tokens";
import type {
  HomePageModel,
  OrreryApp,
  WidgetModel,
  WidgetSize,
} from "../types";
import { PhoneFrame } from "./PhoneFrame";

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

const NEXT_SIZE: Record<WidgetSize, WidgetSize> = {
  small: "medium",
  medium: "large",
  large: "small",
};

function Section({
  title,
  lede,
  children,
}: {
  title: string;
  lede?: string;
  children: ReactNode;
}) {
  const id = slug(title);
  return (
    <section className="spec-section" id={id} aria-labelledby={`${id}-title`}>
      <header className="spec-section__head">
        <h2 id={`${id}-title`} className="spec-section__title">
          {title}
        </h2>
        {lede ? <p className="spec-section__lede">{lede}</p> : null}
      </header>
      {children}
    </section>
  );
}

/** One state of a component, with its name under it. */
function State({
  label,
  wide = false,
  children,
}: {
  label: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <figure className="spec-state" data-wide={wide || undefined}>
      <div className="spec-state__stage">{children}</div>
      <figcaption className="tal-caption">{label}</figcaption>
    </figure>
  );
}

/** One rule of the grammar: the shape, then what it promises. */
function Rule({
  shape,
  rule,
  children,
}: {
  shape: string;
  rule: string;
  children: ReactNode;
}) {
  return (
    <li className="spec-rule">
      <div className="spec-rule__stage">{children}</div>
      <h3 className="spec-rule__shape">{shape}</h3>
      <p className="spec-rule__text">{rule}</p>
    </li>
  );
}

function Swatches() {
  const colors = Object.entries(tokens.color) as [
    string,
    readonly [string, string],
  ][];
  return (
    <div className="spec-tokens">
      <ul className="spec-swatches" aria-label="Color tokens">
        {colors.map(([name, [light, dark]]) => (
          <li key={name} className="spec-swatch">
            <span className="spec-swatch__chips" aria-hidden="true">
              <span style={{ background: light }} />
              <span style={{ background: dark }} />
            </span>
            <span className="tal-caption">{name}</span>
          </li>
        ))}
      </ul>
      <dl className="spec-facts">
        <div>
          <dt>Type</dt>
          <dd>
            {tokens.type.body.family.replace(" Variable", "")}, one family.
            Reading {tokens.type.reading.size} at weight{" "}
            {tokens.type.reading.weight}.
          </dd>
        </div>
        <div>
          <dt>Radius</dt>
          <dd>
            {tokens.radius.inner}, {tokens.radius.element},{" "}
            {tokens.radius.container}, panel {tokens.radius.panel}. A seal is{" "}
            {tokens.seal.radius}.
          </dd>
        </div>
        <div>
          <dt>Elevation</dt>
          <dd>Flat. Only a held thing and a sheet cast a shadow.</dd>
        </div>
        <div>
          <dt>Motion</dt>
          <dd>
            {tokens.motion.fast} ms press, {tokens.motion.medium} ms settle.
            Hold {tokens.motion.holdMs} ms to lift. Let go past{" "}
            {tokens.motion.dismissDistance * 100}% or{" "}
            {tokens.motion.dismissVelocity} px/ms to dismiss.
          </dd>
        </div>
      </dl>
    </div>
  );
}

function SpecimenBody({
  mode,
  onModeChange,
}: {
  mode: Mode;
  onModeChange: (mode: Mode) => void;
}) {
  const showToast = useToast();
  const [pages, setPages] = useState<HomePageModel[]>(homePages);
  const [dock, setDock] = useState<(OrreryApp | null)[]>(dockApps);
  const [showNames, setShowNames] = useState(true);
  const [isEditing, setIsEditing] = useState(false);
  const [listed, setListed] = useState<OrreryApp>(mirasBlog);
  const [onHome, setOnHome] = useState<Set<string>>(new Set());
  const [setupAdded, setSetupAdded] = useState(false);
  const [open, setOpen] = useState<OrreryApp[]>(openApps);
  const [sheet, setSheet] = useState<
    "sign-in" | "customize" | "listing" | null
  >(null);
  const [galleryLifted, setGalleryLifted] = useState(false);
  const [strokes, setStrokes] = useState(1);

  const badges = { mentions: 4, tideline: 2 };

  const removeApp = (app: OrreryApp) => {
    setPages((all) =>
      all.map((page) => ({
        ...page,
        apps: page.apps.filter((other) => other.id !== app.id),
      })),
    );
    setDock((slots) =>
      slots.map((slot) => (slot?.id === app.id ? null : slot)),
    );
  };
  const removeWidget = (widget: WidgetModel) =>
    setPages((all) =>
      all.map((page) => ({
        ...page,
        widgets: page.widgets.filter((other) => other.id !== widget.id),
      })),
    );
  const resizeWidget = (widget: WidgetModel) =>
    setPages((all) =>
      all.map((page) => ({
        ...page,
        widgets: page.widgets.map((other) =>
          other.id === widget.id
            ? { ...other, size: NEXT_SIZE[other.size] }
            : other,
        ),
      })),
    );
  const resetHome = () => {
    setPages(homePages);
    setDock(dockApps);
    setIsEditing(false);
  };
  const addToHome = (app: OrreryApp) => {
    setOnHome((ids) => new Set(ids).add(app.id));
    showToast({ body: `${app.name} is on Home` });
  };

  const customize = {
    mode,
    onModeChange,
    dock,
    onDockChange: setDock,
    showNames,
    onShowNamesChange: setShowNames,
  };

  return (
    <div className="spec">
      <header className="spec-top">
        <div className="spec-top__name">
          <h1 className="spec-top__title">{PRODUCT_NAME}</h1>
          <p className="spec-top__idea">
            A home for Nostr apps. Every app is a seal: one disc, pressed with
            its mark, because what matters about an app is who made it.
          </p>
        </div>
        <SegmentedControl
          label="Theme"
          value={mode}
          onChange={(value) => onModeChange(value as Mode)}
        >
          {MODES.map((option) => (
            <SegmentedControlItem
              key={option.id}
              value={option.id}
              label={option.label}
            />
          ))}
        </SegmentedControl>
      </header>

      <div className="spec-scenes">
        <Section
          title="Morning"
          lede="Home, with what's new at the top and what you reach for at the bottom. Swipe for the next page. Hold a seal until it lifts to edit."
        >
          <PhoneFrame label="Home">
            <HomePage
              pages={pages}
              isEditing={isEditing}
              onEditingChange={setIsEditing}
              badges={badges}
              showNames={showNames}
              onRemoveApp={removeApp}
              onRemoveWidget={removeWidget}
              onResizeWidget={resizeWidget}
              onOpen={(app) => {
                setListed(app);
                setSheet("listing");
              }}
            />
            <Dock
              slots={dock}
              isEditing={isEditing}
              badges={badges}
              onRemove={removeApp}
              onHold={() => setIsEditing(true)}
              onOpen={(app) => {
                setListed(app);
                setSheet("listing");
              }}
            />
          </PhoneFrame>
          <div className="spec-actions">
            <Button label="Put Home back" size="sm" onClick={resetHome} />
          </div>
        </Section>

        <Section
          title="Find an app"
          lede="A shelf is what a spell found. Tap a seal to see who published it and what it can do."
        >
          <PhoneFrame label="The store">
            <div className="spec-store">
              <Shelf shelf={followedShelf} onOpen={(app) => setListed(app)} />
            </div>
            <SheetAtRest label={`About ${listed.name}`}>
              <AppListing
                app={listed}
                isOnHome={onHome.has(listed.id)}
                onAdd={addToHome}
              />
            </SheetAtRest>
          </PhoneFrame>
          <div className="spec-actions">
            <Button
              label="Open it as a sheet"
              size="sm"
              onClick={() => setSheet("listing")}
            />
          </div>
        </Section>

        <Section
          title="Make it yours"
          lede="The stone and the dock are yours to change. It stays on this device."
        >
          <PhoneFrame label="Customize">
            <div className="spec-behind" aria-hidden="true" inert>
              <HomePage pages={pages} badges={badges} showNames={showNames} />
              <Dock slots={dock} badges={badges} />
            </div>
            <SheetAtRest label="Make it yours">
              <CustomizeForm {...customize} />
            </SheetAtRest>
          </PhoneFrame>
          <div className="spec-actions">
            <Button
              label="Open it as a sheet"
              size="sm"
              onClick={() => setSheet("customize")}
            />
          </div>
        </Section>

        <Section
          title="Get a setup"
          lede="A setup is someone's pages, shared. Adding one never changes yours."
        >
          <PhoneFrame label="A setup">
            <div className="spec-pad">
              <SetupPreview
                setup={readingSetup}
                state={setupAdded ? "added" : "ready"}
                onAdd={() => setSetupAdded(true)}
              />
            </div>
          </PhoneFrame>
        </Section>
      </div>

      <Section
        title="The grammar"
        lede="What a shape promises, the same everywhere. Try each one."
      >
        <ul className="spec-rules">
          <Rule shape="A whole disc" rule="An app, sealed by its publisher.">
            <AppIcon app={tideline} />
          </Rule>
          <Rule
            shape="A disc in its own ring"
            rule="A site. It runs on its own address, apart from everything else."
          >
            <AppIcon app={mirasBlog} />
          </Rule>
          <Rule
            shape="An open, dashed disc"
            rule="It couldn't be verified, so it won't open."
          >
            <AppIcon app={quill} state="broken" />
          </Rule>
          <Rule
            shape="A cinnabar dot"
            rule="Something is fresh. It's the only bright color, and it means nothing else."
          >
            <AppIcon app={feed} badge={4} />
          </Rule>
          <Rule
            shape="A shadow"
            rule="Only a held thing casts one. Hold this seal: it lifts, and a lifted thing can be moved or removed."
          >
            <AppIcon
              app={tideline}
              isEditing={galleryLifted}
              onHold={() => setGalleryLifted(true)}
              onRemove={() => setGalleryLifted(false)}
            />
          </Rule>
          <Rule
            shape="A lip"
            rule="An edge you can grab. It follows your finger and lets go on distance or speed."
          >
            <button
              type="button"
              className="spec-edge"
              onClick={() => setSheet("listing")}
            >
              <Lip />
              <span>Pull up a sheet</span>
            </button>
          </Rule>
          <Rule
            shape="Running off the edge"
            rule="There is more that way. No arrows."
          >
            <div className="spec-bleed" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
            </div>
          </Rule>
          <Rule
            shape="Strokes"
            rule="They count pages. The long one is where you are."
          >
            <PageStrokes
              names={["Home", "Reading", "Making", "Places"]}
              current={strokes}
              onSelect={setStrokes}
            />
          </Rule>
        </ul>
      </Section>

      <div className="spec-index">
        <Section
          title="AppIcon"
          lede="Three kinds, six states. The name it's read out with is under each."
        >
          <div className="spec-states">
            <State label="Feed, built in">
              <AppIcon app={feed} />
            </State>
            <State label="Tideline, app">
              <AppIcon app={tideline} />
            </State>
            <State label="Mira's blog, site">
              <AppIcon app={mirasBlog} />
            </State>
            <State label="Pressed">
              <AppIcon app={tideline} state="pressed" />
            </State>
            <State label="Fresh: 3 new">
              <AppIcon app={tideline} badge={3} />
            </State>
            <State label="Editing: lifted, with remove">
              <AppIcon app={tideline} isEditing />
            </State>
            <State label="Opening">
              <AppIcon app={tideline} state="loading" />
            </State>
            <State label="Couldn't be verified">
              <AppIcon app={tideline} state="broken" />
            </State>
            <State label="Site, fresh">
              <AppIcon app={mirasBlog} badge={12} />
            </State>
            <State label="Site, editing">
              <AppIcon app={mirasBlog} isEditing />
            </State>
            <State label="Site, couldn't be verified">
              <AppIcon app={mirasBlog} state="broken" />
            </State>
          </div>
        </Section>

        <Section title="Dock" lede="Four slots unless you say otherwise.">
          <div className="spec-states">
            <State label="Four slots" wide>
              <Dock slots={dockApps} badges={badges} />
            </State>
            <State label="Editing" wide>
              <Dock slots={dockApps} isEditing />
            </State>
            <State label="An empty slot" wide>
              <Dock slots={[dockApps[0], dockApps[1], null, dockApps[3]]} />
            </State>
            <State label="Three slots" wide>
              <Dock slots={dockApps.slice(0, 3)} />
            </State>
            <State label="Five slots" wide>
              <Dock slots={[...dockApps, tideline]} />
            </State>
          </div>
        </Section>

        <Section title="HomePage" lede="At rest, and in edit mode. Both swipe.">
          <div className="spec-states">
            <State label="At rest" wide>
              <div className="spec-screen">
                <HomePage pages={homePages} badges={badges} />
              </div>
            </State>
            <State label="Editing" wide>
              <div className="spec-screen">
                <HomePage pages={homePages} isEditing />
              </div>
            </State>
          </div>
        </Section>

        <Section
          title="Widget"
          lede="Three sizes, and the three things that can go wrong with each."
        >
          <div className="spec-states">
            <State label="Small" wide>
              <Widget widget={mentionsWidget} />
            </State>
            <State label="Medium" wide>
              <Widget widget={latestWidget} />
            </State>
            <State label="Large, live" wide>
              <Widget widget={liveWidget} />
            </State>
            <State label="Small, loading" wide>
              <Widget widget={mentionsWidget} state="loading" />
            </State>
            <State label="Medium, loading" wide>
              <Widget widget={latestWidget} state="loading" />
            </State>
            <State label="Medium, empty" wide>
              <Widget widget={latestWidget} state="empty" />
            </State>
            <State label="Medium, error" wide>
              <Widget widget={latestWidget} state="error" />
            </State>
            <State label="Small, editing" wide>
              <Widget widget={mentionsWidget} isEditing />
            </State>
          </div>
        </Section>

        <Section
          title="AppSwitcher"
          lede="Flick a card up to close it, or use its close button."
        >
          <div className="spec-states">
            <State label="Open apps" wide>
              <div className="spec-screen spec-screen--short">
                <AppSwitcher
                  apps={open}
                  onClose={(app) =>
                    setOpen((all) => all.filter((other) => other.id !== app.id))
                  }
                />
              </div>
            </State>
            <State label="Nothing open" wide>
              <div className="spec-screen spec-screen--short">
                <AppSwitcher apps={[]} />
              </div>
            </State>
          </div>
          <div className="spec-actions">
            <Button
              label="Open them again"
              size="sm"
              onClick={() => setOpen(openApps)}
            />
          </div>
        </Section>

        <Section
          title="AppFrame and SiteBar"
          lede="The chrome around an open app. A site also shows its address and who published it."
        >
          <div className="spec-states">
            <State label="An app" wide>
              <div className="spec-screen spec-screen--short">
                <AppFrame app={tideline}>
                  <p className="spec-filler">The app draws here.</p>
                </AppFrame>
              </div>
            </State>
            <State label="A site" wide>
              <div className="spec-screen spec-screen--short">
                <AppFrame app={mirasBlog}>
                  <p className="spec-filler">The site draws here.</p>
                </AppFrame>
              </div>
            </State>
            <State label="SiteBar, checking" wide>
              <SiteBar
                address="blog.mira.example"
                publisher="Mira"
                verification="checking"
              />
            </State>
            <State label="SiteBar, couldn't check" wide>
              <SiteBar
                address="blog.mira.example"
                publisher="Mira"
                verification="failed"
              />
            </State>
          </div>
        </Section>

        <Section
          title="AppListing"
          lede="What it is, who published it, and what it can do."
        >
          <div className="spec-states">
            <State label="Not on Home yet" wide>
              <AppListing app={quill} />
            </State>
            <State label="On Home" wide>
              <AppListing app={tideline} isOnHome />
            </State>
            <State label="A site" wide>
              <AppListing app={mirasBlog} />
            </State>
            <State label="Still checking" wide>
              <AppListing app={tideline} verification="checking" />
            </State>
            <State label="Couldn't be verified" wide>
              <AppListing app={tideline} verification="failed" />
            </State>
          </div>
        </Section>

        <Section title="Shelf" lede="A row of the store, built from a spell.">
          <div className="spec-states">
            <State label="Ready" wide>
              <Shelf shelf={followedShelf} />
            </State>
            <State label="Loading" wide>
              <Shelf shelf={followedShelf} state="loading" />
            </State>
            <State label="Empty" wide>
              <Shelf shelf={followedShelf} state="empty" />
            </State>
          </div>
        </Section>

        <Section title="SetupPreview" lede="A spellbook, as pages you can add.">
          <div className="spec-states">
            <State label="Ready" wide>
              <SetupPreview setup={readingSetup} />
            </State>
            <State label="Added" wide>
              <SetupPreview setup={readingSetup} state="added" />
            </State>
          </div>
        </Section>

        <Section
          title="SignInSheet"
          lede="Read-only: an npub or a Nostr address, and nothing that can post."
        >
          <div className="spec-states">
            <State label="At rest" wide>
              <SheetAtRest label="Sign in to read">
                <SignInForm />
              </SheetAtRest>
            </State>
            <State label="Looking you up" wide>
              <SheetAtRest label="Sign in to read, looking you up">
                <SignInForm initialValue="mira@example.com" status="checking" />
              </SheetAtRest>
            </State>
            <State label="Address not found" wide>
              <SheetAtRest label="Sign in to read, address not found">
                <SignInForm
                  initialValue="mira@example.con"
                  status="not-found"
                />
              </SheetAtRest>
            </State>
          </div>
          <div className="spec-actions">
            <Button
              label="Open it as a sheet"
              size="sm"
              onClick={() => setSheet("sign-in")}
            />
          </div>
        </Section>

        <Section
          title="CustomizeSheet"
          lede="The same controls as the scene above, wired to this page."
        >
          <div className="spec-states">
            <State label="At rest" wide>
              <SheetAtRest label="Make it yours, at rest">
                <CustomizeForm {...customize} />
              </SheetAtRest>
            </State>
          </div>
          <div className="spec-actions">
            <Button
              label="Open it as a sheet"
              size="sm"
              onClick={() => setSheet("customize")}
            />
          </div>
        </Section>

        <Section
          title="Tokens"
          lede="Every value on this page comes from one file. Each color is shown as Soapstone, then Jade."
        >
          <Swatches />
        </Section>
      </div>

      <SignInSheet
        isOpen={sheet === "sign-in"}
        onOpenChange={(isOpen) => setSheet(isOpen ? "sign-in" : null)}
        onSubmit={() => setSheet(null)}
      />
      <CustomizeSheet
        isOpen={sheet === "customize"}
        onOpenChange={(isOpen) => setSheet(isOpen ? "customize" : null)}
        {...customize}
      />
      <Sheet
        label={`About ${listed.name}`}
        isOpen={sheet === "listing"}
        onOpenChange={(isOpen) => setSheet(isOpen ? "listing" : null)}
      >
        <AppListing
          app={listed}
          isOnHome={onHome.has(listed.id)}
          onAdd={addToHome}
          onOpen={() => setSheet(null)}
        />
      </Sheet>
    </div>
  );
}

/**
 * The specimen: the design system shown working. Scenes first, the grammar
 * second, then every component in every state. Fixture data only.
 */
export function Specimen() {
  const [mode, setMode] = useState<Mode>("dark");
  return (
    <Theme theme={theme} mode={mode}>
      <div className="tal-root">
        <SpecimenBody mode={mode} onModeChange={setMode} />
      </div>
    </Theme>
  );
}
