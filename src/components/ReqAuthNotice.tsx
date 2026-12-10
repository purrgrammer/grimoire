import { RelayNoticeDisclosure } from "./RelayNoticeDisclosure";
import { RelayAuthList } from "./chat/RelayLoadNotice";

/**
 * What matters comes first, so it survives truncation in a narrow pane.
 *
 * Relays that answered this REQ with `auth-required`, as one collapsed line.
 * The REQ is still open on them: authenticating (inside the disclosure)
 * replays it.
 *
 * Collapsed, the line still has to say the one thing that matters: when
 * every relay refused and nothing came back, that is "authentication
 * required", not an empty result.
 */
export function ReqAuthNotice({
  relays,
  allRefused,
  empty,
}: {
  relays: string[];
  allRefused: boolean;
  empty: boolean;
}) {
  const plural = relays.length !== 1;
  const needAuth = `${relays.length} relay${plural ? "s" : ""} need${plural ? "" : "s"} auth`;
  const summary =
    empty && allRefused
      ? "No events: authentication required"
      : empty
        ? `${needAuth} · no events from the others`
        : `${needAuth} · results may be incomplete`;
  return (
    <RelayNoticeDisclosure summary={summary}>
      <RelayAuthList relays={relays} />
    </RelayNoticeDisclosure>
  );
}
