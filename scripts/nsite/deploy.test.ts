import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * `scripts/nsite/deploy.sh` wraps `nsyte deploy` so that nsyte's "nothing to
 * upload" refusal is a green deploy while every other failure still fails.
 *
 * The fixture is the deploy step's output from nsite run 47292669708 (commit
 * c201440, a lockfile-only change), the run that failed for exactly this.
 */

const script = join(__dirname, "deploy.sh");
const noopOutput = readFileSync(
  join(__dirname, "fixtures/noop-output.txt"),
  "utf8",
);

/** A stand-in nsyte that prints `output` and exits with `code`. */
function fakeNsyte(output: string, code: number): string {
  const dir = mkdtempSync(join(tmpdir(), "fake-nsyte-"));
  const bin = join(dir, "nsyte");
  writeFileSync(join(dir, "output.txt"), output);
  writeFileSync(
    bin,
    `#!/usr/bin/env bash\ncat "${join(dir, "output.txt")}"\nexit ${code}\n`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

function run(bin: string, env: Record<string, string> = {}) {
  const result = spawnSync(
    "bash",
    [script, bin, "deploy", "dist", "--non-interactive"],
    { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env } },
  );
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

describe("scripts/nsite/deploy.sh", () => {
  it("succeeds, and says so, when nsyte refuses because nothing changed", () => {
    const { status, stdout } = run(fakeNsyte(noopOutput, 1));
    expect(status).toBe(0);
    // nsyte's own output still reaches the job log …
    expect(stdout).toContain("Comparison result: 0 to upload, 272 unchanged");
    // … and the step is annotated as a no-op rather than silently green.
    expect(stdout).toContain("::notice title=nsite up to date::");
    expect(stdout).toContain("0 to upload, 272 unchanged, 1 to delete");
  });

  it("writes the no-op to the step summary when GitHub provides one", () => {
    const summary = join(mkdtempSync(join(tmpdir(), "summary-")), "summary.md");
    writeFileSync(summary, "");
    const { status } = run(fakeNsyte(noopOutput, 1), {
      GITHUB_STEP_SUMMARY: summary,
    });
    expect(status).toBe(0);
    expect(readFileSync(summary, "utf8")).toContain("nothing to upload");
  });

  it("passes a real deploy through", () => {
    const { status, stdout } = run(
      fakeNsyte(
        "[INFO] deploy: Comparison result: 3 to upload, 269 unchanged, 0 to delete.\nUpload complete.\n",
        0,
      ),
    );
    expect(status).toBe(0);
    expect(stdout).toContain("Upload complete.");
    expect(stdout).not.toContain("::notice");
  });

  it("still fails when uploads were attempted and something went wrong", () => {
    const output =
      "[INFO] deploy: Comparison result: 3 to upload, 269 unchanged, 0 to delete.\n" +
      "[ERROR] upload: Failed to upload /assets/index-abc123.js to https://blossom.example: 502\n";
    const { status, stdout } = run(fakeNsyte(output, 1));
    expect(status).toBe(1);
    expect(stdout).not.toContain("::notice");
  });

  it("still fails when the message appears but the comparison did find uploads", () => {
    // Belt and braces: the message alone is not enough, the comparison line
    // must also say nothing was due.
    const output = noopOutput.replace(
      "Comparison result: 0 to upload, 272 unchanged, 1 to delete.",
      "Comparison result: 2 to upload, 270 unchanged, 1 to delete.",
    );
    expect(output).not.toBe(noopOutput);
    expect(run(fakeNsyte(output, 1)).status).toBe(1);
  });

  it("still fails on an exit code nsyte does not use for the no-op", () => {
    expect(run(fakeNsyte(noopOutput, 2)).status).toBe(2);
  });

  it("still fails when nsyte dies before comparing anything", () => {
    const output =
      "[INFO] auth: Using NostrBunker (nbunksec from --sec) for signing...\n" +
      "[ERROR] auth: Failed to connect to bunker: timeout\n";
    expect(run(fakeNsyte(output, 1)).status).toBe(1);
  });

  it("refuses to run with no command", () => {
    const result = spawnSync("bash", [script], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });
});
