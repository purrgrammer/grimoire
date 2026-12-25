import type { NostrEvent } from "@/types/nostr";
import { BaseEventContainer, ClickableEventTitle } from "./BaseEventRenderer";
import { UserName } from "../UserName";
import { PaymentTargetSymbol } from "../PaymentTarget";
import {
  getScrupleTipConfig,
  keyFingerprint,
  type ValidScrupleTipConfig,
} from "@/lib/scruple-tip-config";
import { DetailRow, GatewayUrl, InertText } from "./scruple-ui";

/**
 * Kind 10022: Scruple Tip Configuration (draft NIP, nostr-protocol/nips#2579).
 *
 * The feed row and the compact row say only that the account accepts Scruple
 * tips, on how many federations, and a short fingerprint of the active key.
 * Full keys, federations, gateways and relays live in the detail view. Every
 * string from the event is inert text; a gateway is a link only once
 * `safeHttpUrl` cleans it to http(s). Relays are text, never dialled. Nothing
 * checks the key or contacts a federation.
 */

const AS_PUBLISHED =
  "This is what the account published. Grimoire does not check the key or the federations, does not contact them, and cannot send tips.";
const ACTIVE_KEY_NOTE =
  "A dedicated post-quantum SQIsign key. Tips are locked to it. It is not the Nostr key.";
const PREV_KEY_NOTE = "Retired. Kept so old tips still validate.";
const NO_RELAYS =
  "none listed: tip senders fall back to the owner's NIP-65 read relays";
const EXTRA_ACTIVE_KEYS = "More than one active key listed; showing the first.";

function federations(n: number): string {
  return `${n} ${n === 1 ? "federation" : "federations"}`;
}

function Fingerprint({ pubkey }: { pubkey: string }) {
  return (
    <span
      className="shrink-0 font-mono text-xs text-muted-foreground"
      title="Active SQIsign key (not the Nostr key)"
    >
      key {keyFingerprint(pubkey)}
    </span>
  );
}

function InvalidConfig({ reason }: { reason: string }) {
  return (
    <div className="truncate text-xs text-muted-foreground" title={reason}>
      Invalid Scruple tip config: {reason}
    </div>
  );
}

function ConfigSummary({ config }: { config: ValidScrupleTipConfig }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <PaymentTargetSymbol type="scruple" className="size-5 text-lg text-zap" />
      <span className="text-sm font-medium">Accepts Scruple tips</span>
      <span className="text-sm text-muted-foreground">
        on {federations(config.mints.length)}
      </span>
      <Fingerprint pubkey={config.pubkey} />
    </div>
  );
}

/** Feed row: symbol, "Accepts Scruple tips", federation count, fingerprint. */
export function ScrupleTipConfigRenderer({ event }: { event: NostrEvent }) {
  const config = getScrupleTipConfig(event);
  return (
    <BaseEventContainer event={event}>
      {config.status === "invalid" ? (
        <InvalidConfig reason={config.reason} />
      ) : (
        <ConfigSummary config={config} />
      )}
    </BaseEventContainer>
  );
}

/** One line: [symbol] Scruple tips · N federations · key abcd1234…. */
export function ScrupleTipConfigCompactPreview({
  event,
}: {
  event: NostrEvent;
}) {
  const config = getScrupleTipConfig(event);
  if (config.status === "invalid") {
    return (
      <span
        className="block truncate text-xs text-muted-foreground"
        title={config.reason}
      >
        Invalid Scruple tip config: {config.reason}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 text-sm truncate">
      <PaymentTargetSymbol type="scruple" className="text-sm text-zap" />
      <span className="shrink-0 whitespace-nowrap">Scruple tips</span>
      {/* One muted tail, so a narrow row ends in an ellipsis, not mid-word. */}
      <span
        className="min-w-0 truncate whitespace-nowrap text-muted-foreground"
        title="Active SQIsign key (not the Nostr key)"
      >
        · {federations(config.mints.length)} ·{" "}
        <span className="font-mono text-xs">
          key {keyFingerprint(config.pubkey)}
        </span>
      </span>
    </span>
  );
}

function FullKey({ value }: { value: string }) {
  return <InertText value={value} mono />;
}

export function ScrupleTipConfigDetailRenderer({
  event,
}: {
  event: NostrEvent;
}) {
  const config = getScrupleTipConfig(event);

  const title = (
    <ClickableEventTitle event={event} className="text-lg font-semibold">
      Scruple Tip Configuration
    </ClickableEventTitle>
  );

  if (config.status === "invalid") {
    return (
      <div className="flex flex-col gap-3 p-4">
        {title}
        <InvalidConfig reason={config.reason} />
      </div>
    );
  }

  const prevCount = config.prevKeys.length;

  return (
    <div className="flex flex-col gap-4 p-4">
      {title}

      <ConfigSummary config={config} />

      <div className="flex flex-col gap-3 border-t border-border pt-3">
        <span className="text-sm font-semibold">Details</span>

        <DetailRow label="Owner">
          <UserName pubkey={event.pubkey} />
        </DetailRow>

        <DetailRow label="Active key">
          <FullKey value={config.pubkey} />
          <span className="text-xs text-muted-foreground">
            {ACTIVE_KEY_NOTE}
          </span>
          {config.extraActiveKeys && (
            <span className="text-xs text-muted-foreground">
              {EXTRA_ACTIVE_KEYS}
            </span>
          )}
        </DetailRow>

        <DetailRow label={`Previous keys (${prevCount})`}>
          {prevCount === 0 ? (
            <span className="text-sm text-muted-foreground">none</span>
          ) : (
            <>
              <ul className="flex flex-col gap-1">
                {config.prevKeys.map((key) => (
                  <li key={key}>
                    <FullKey value={key} />
                  </li>
                ))}
              </ul>
              <span className="text-xs text-muted-foreground">
                {PREV_KEY_NOTE}
              </span>
            </>
          )}
        </DetailRow>

        <DetailRow label={`Federations (${config.mints.length})`}>
          <ul className="flex flex-col gap-2">
            {config.mints.map((mint) => (
              <li key={mint.fedId} className="flex flex-col gap-0.5">
                <InertText value={mint.fedId} mono />
                {mint.gatewayUrl ? (
                  <GatewayUrl value={mint.gatewayUrl} />
                ) : (
                  <span className="text-xs text-muted-foreground">
                    no gateway listed
                  </span>
                )}
              </li>
            ))}
          </ul>
        </DetailRow>

        <DetailRow label="Tip relays">
          {config.relays.length === 0 ? (
            <span className="text-sm text-muted-foreground">{NO_RELAYS}</span>
          ) : (
            <ul className="flex flex-col gap-1">
              {config.relays.map((relay) => (
                <li key={relay}>
                  <InertText value={relay} mono />
                </li>
              ))}
            </ul>
          )}
        </DetailRow>

        <span className="text-xs text-muted-foreground">{AS_PUBLISHED}</span>
      </div>
    </div>
  );
}
