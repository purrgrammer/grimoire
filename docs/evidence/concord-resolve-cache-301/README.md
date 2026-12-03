# Visual evidence: Concord resolve cache (refs #301)

## Source of these captures

- **Builds.** Local production builds served with `vite preview`. The PR build is **`507e172`**, the only functional commit on this branch. The baseline is `origin/main` at **`5f01d72`**. The Vercel preview was not used.
- **Browser.** Headless Google Chrome with a fresh temporary profile for every capture. Each profile was deleted afterwards.
- **Account.** A **read-only** account for a random 32-byte pubkey that was never derived from a secret key. It has no signer.
- **Fixture.** The profile's IndexedDB was seeded before load with a Concord community of the size the issue measured. It holds 191 control rows (1 channel and 190 roles) and 250 kind-9 chat rows in `#general`. Rumor ids come from `buildRumor`. The owner key was generated in memory and discarded.
- **Relays.** The community relay is a **local mock** on `ws://localhost:50501` that answers each REQ with EOSE. It counted 28 REQ, **0 AUTH and 0 EVENT**. The app's default indexer and fallback sockets also opened, and the app sent them only `REQ` and `CLOSE` (see `framesSentByType` in `scenarios.json`).

## What it shows

The change is a performance fix, so nothing should look different. The Concord timeline is reached through bare `chat`. It paints the same newest 200 rows on both builds, at both viewports, in about the same time (6.8–7.9 s, mostly app boot):

| State | PR `507e172` | main `5f01d72` |
| --- | --- | --- |
| Concord channel with messages, desktop 1440×900 | `pr-concord-channel-desktop.png` | `main-concord-channel-desktop.png` |
| Concord channel with messages, mobile 390×844 @2x | `pr-concord-channel-mobile.png` | `main-concord-channel-mobile.png` |

Not captured: loading, empty and error states. The PR does not change how they render. The cache does change when an error clears: a refusal is never cached, which `concord-channel-resolve.test.ts` covers.
