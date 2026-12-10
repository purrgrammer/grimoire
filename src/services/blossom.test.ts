/**
 * The Blossom service against a local BUD-01/02/04 server.
 *
 * Every endpoint on the mock demands authorization, so each call has to go
 * through the challenge → sign → retry path that blossom-client-sdk 5 drives
 * with per-call `onAuth` handlers (#275). The mock checks the kind-24242 event
 * the way a real server would: signature, `t` verb, `x` hash, expiration.
 * Keys are generated in memory; nothing leaves localhost.
 */

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { finalizeEvent, verifyEvent, type NostrEvent } from "nostr-tools/pure";

const SK = vi.hoisted(() => crypto.getRandomValues(new Uint8Array(32)));
const signed = vi.hoisted(() => ({ count: 0 }));

vi.mock("./accounts", () => ({
  default: {
    get active() {
      return {
        pubkey: "unused",
        signer: {
          signEvent: async (t: Parameters<typeof finalizeEvent>[0]) => {
            signed.count++;
            return finalizeEvent(t, SK);
          },
        },
      };
    },
  },
}));
vi.mock("./event-store", () => ({ default: {} }));
vi.mock("./loaders", () => ({ addressLoader: () => ({}) }));

const {
  uploadBlob,
  uploadBlobToServers,
  listBlobs,
  deleteBlob,
  mirrorBlob,
  getServersFromEvent,
} = await import("./blossom");

interface Stored {
  sha256: string;
  size: number;
  type: string;
  uploaded: number;
  body: Buffer;
}

/** What the mock saw, per request, for the assertions. */
interface Seen {
  method: string;
  path: string;
  auth?: NostrEvent;
  /** The raw `Authorization` header, when one was sent. */
  header?: string;
}

const blobs = new Map<string, Stored>();
const seen: Seen[] = [];
let server: Server;
let base: string;

const sha = (b: Buffer | Uint8Array) =>
  createHash("sha256").update(b).digest("hex");

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** Decode and check a BUD-01 auth header; returns why it fails, if it does. */
function checkAuth(
  header: string | undefined,
  verb: string,
  hash?: string,
): { event?: NostrEvent; error?: string } {
  if (!header?.startsWith("Nostr ")) return { error: "missing" };
  const event = JSON.parse(
    Buffer.from(header.slice(6), "base64").toString("utf8"),
  ) as NostrEvent;
  if (!verifyEvent(event)) return { error: "bad signature" };
  if (event.kind !== 24242) return { error: "wrong kind" };
  const tag = (n: string) =>
    event.tags.filter((t) => t[0] === n).map((t) => t[1]);
  if (!tag("t").includes(verb)) return { error: `wrong verb ${tag("t")}` };
  if (hash && !tag("x").includes(hash)) return { error: "wrong x" };
  const exp = Number(tag("expiration")[0]);
  if (!(exp > Date.now() / 1000)) return { error: "expired" };
  return { event };
}

function descriptor(b: Stored) {
  return {
    url: `${base}/${b.sha256}`,
    sha256: b.sha256,
    size: b.size,
    type: b.type,
    uploaded: b.uploaded,
  };
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const path = url.pathname;
    const deny = (error: string) => {
      res.writeHead(401, { "X-Reason": error }).end();
    };
    const json = (body: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const record = (auth?: NostrEvent) =>
      seen.push({
        method: req.method ?? "",
        path,
        auth,
        header: req.headers.authorization,
      });

    if (req.method === "HEAD" && path === "/upload") {
      // BUD-06 preflight not supported: the client then PUTs directly.
      record();
      return res.writeHead(404).end();
    }
    if (req.method === "PUT" && path === "/upload") {
      const body = await readBody(req);
      const { event, error } = checkAuth(
        req.headers.authorization,
        "upload",
        sha(body),
      );
      record(event);
      if (error) return deny(error);
      const b: Stored = {
        sha256: sha(body),
        size: body.length,
        type: req.headers["content-type"] ?? "application/octet-stream",
        uploaded: Math.floor(Date.now() / 1000),
        body,
      };
      blobs.set(b.sha256, b);
      return json(descriptor(b));
    }
    if (req.method === "PUT" && path === "/mirror") {
      const { url: source } = JSON.parse(
        (await readBody(req)).toString("utf8"),
      ) as { url: string };
      const fetched = Buffer.from(await (await fetch(source)).arrayBuffer());
      const { event, error } = checkAuth(
        req.headers.authorization,
        "upload",
        sha(fetched),
      );
      record(event);
      if (error) return deny(error);
      const b: Stored = {
        sha256: sha(fetched),
        size: fetched.length,
        type: "application/octet-stream",
        uploaded: Math.floor(Date.now() / 1000),
        body: fetched,
      };
      blobs.set(b.sha256, b);
      return json(descriptor(b));
    }
    if (req.method === "GET" && path.startsWith("/list/")) {
      const { event, error } = checkAuth(req.headers.authorization, "list");
      record(event);
      if (error) return deny(error);
      return json([...blobs.values()].map(descriptor));
    }
    const hash = path.slice(1).split(".")[0];
    if (req.method === "DELETE") {
      const { event, error } = checkAuth(
        req.headers.authorization,
        "delete",
        hash,
      );
      record(event);
      if (error) return deny(error);
      if (!blobs.delete(hash)) return res.writeHead(404).end();
      return res.writeHead(200).end();
    }
    if (req.method === "GET" || req.method === "HEAD") {
      record();
      const b = blobs.get(hash);
      if (!b) return res.writeHead(404).end();
      res.writeHead(200, { "Content-Length": b.size });
      return res.end(req.method === "GET" ? b.body : undefined);
    }
    res.writeHead(405).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  blobs.clear();
  seen.length = 0;
  signed.count = 0;
});

const file = (text: string) =>
  new File([text], "a.txt", { type: "text/plain" });
const hashOf = (text: string) => sha(Buffer.from(text));

describe("blossom service on blossom-client-sdk 5", () => {
  it("uploads, answering the server's auth challenge", async () => {
    const { blob, server: used } = await uploadBlob(file("hello"), base);
    expect(used).toBe(base);
    expect(blob.sha256).toBe(hashOf("hello"));
    expect(blob.size).toBe(5);
    // Unauthenticated PUT first, then one signed retry.
    const puts = seen.filter((s) => s.method === "PUT");
    expect(puts).toHaveLength(2);
    expect(puts[1].auth?.tags).toContainEqual(["x", hashOf("hello")]);
    expect(signed.count).toBe(1);
  });

  it("uploads to several servers and reports each", async () => {
    const { results, errors } = await uploadBlobToServers(file("multi"), [
      base,
      "http://127.0.0.1:1", // refused connection
    ]);
    expect(results.map((r) => r.server)).toEqual([base]);
    expect(errors.map((e) => e.server)).toEqual(["http://127.0.0.1:1"]);
  });

  it("lists with a list-auth", async () => {
    await uploadBlob(file("one"), base);
    await uploadBlob(file("two"), base);
    const list = await listBlobs(base, "ab".repeat(32));
    expect(list.map((b) => b.sha256).sort()).toEqual(
      [hashOf("one"), hashOf("two")].sort(),
    );
    const listed = seen.find((s) => s.path.startsWith("/list/") && s.auth);
    expect(listed?.auth?.tags).toContainEqual(["t", "list"]);
  });

  it("deletes with a delete-auth naming the hash", async () => {
    await uploadBlob(file("gone"), base);
    await deleteBlob(base, hashOf("gone"));
    expect(blobs.has(hashOf("gone"))).toBe(false);
    const del = seen.find((s) => s.method === "DELETE" && s.auth);
    expect(del?.auth?.tags).toContainEqual(["t", "delete"]);
    expect(del?.auth?.tags).toContainEqual(["x", hashOf("gone")]);
  });

  it("encodes the auth header as unpadded base64url (BUD-11)", async () => {
    // BUD-11: "the authorization token MUST be encoded as Base64 URL-safe
    // without padding (Base64url, as used by JWTs)". The SDK's 4.x line sent
    // standard base64 with `=` padding; the mock above decodes both, so this
    // pins the shape real servers are told to expect.
    await uploadBlob(new File(["base64url"], "b.txt"), base);
    await deleteBlob(base, sha(Buffer.from("base64url")));
    const headers = seen.flatMap((s) => (s.header ? [s.header] : []));
    expect(headers.length).toBeGreaterThanOrEqual(2);
    for (const header of headers) {
      expect(header).toMatch(/^Nostr [A-Za-z0-9_-]+$/);
    }
  });

  it("mirrors a blob URL to a server", async () => {
    await uploadBlob(file("copy"), base);
    const result = await mirrorBlob(`${base}/${hashOf("copy")}.txt`, base);
    expect(result.sha256).toBe(hashOf("copy"));
    const mirror = seen.find((s) => s.path === "/mirror" && s.auth);
    expect(mirror?.auth?.tags).toContainEqual(["t", "upload"]);
    expect(mirror?.auth?.tags).toContainEqual(["x", hashOf("copy")]);
  });

  it("surfaces a refusal rather than retrying forever", async () => {
    await expect(deleteBlob(base, "00".repeat(32))).rejects.toThrow();
  });
});

describe("getServersFromEvent", () => {
  // A kind 10063 list is written by whoever signed it, and its entries reach
  // window.open, uploads and fetches. Blossom servers are http(s) only.
  it("keeps http(s) servers and drops every other scheme", () => {
    const servers = getServersFromEvent({
      tags: [
        ["server", "javascript:void(0)"],
        ["server", "JaVaScRiPt:void(0)"],
        ["server", "java\tscript:void(0)"],
        ["server", "data:text/html,x"],
        ["server", "vbscript:x"],
        ["server", "file:///etc/passwd"],
        ["server", "ftp://files.example"],
        ["server", "https://cdn.example"],
        ["server", "http://localhost:3000"],
      ],
    });
    expect(servers).toEqual(["https://cdn.example/", "http://localhost:3000/"]);
  });
});
