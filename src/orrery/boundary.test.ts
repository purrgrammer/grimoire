import { describe, expect, it } from "vitest";
import { ESLint } from "eslint";
import path from "node:path";

/**
 * The import boundary around Orrery is an eslint rule, and a rule that is
 * misconfigured reports nothing. This runs the repository's real config
 * against small sources at real paths and checks that it fires where it
 * should and stays quiet where it should.
 */
const root = path.resolve(import.meta.dirname, "../..");
const eslint = new ESLint({ cwd: root });

async function restricted(file: string, source: string): Promise<string[]> {
  const [result] = await eslint.lintText(source, {
    filePath: path.join(root, file),
  });
  return result.messages
    .filter((message) => message.ruleId === "no-restricted-imports")
    .map((message) => message.message);
}

describe("the Orrery import boundary", () => {
  it("refuses Astryx and StyleX outside src/orrery", async () => {
    const messages = await restricted(
      "src/components/Example.tsx",
      [
        'import { Button } from "@astryxdesign/core/Button";',
        'import * as stylex from "@stylexjs/stylex";',
        'import type { DefinedTheme } from "@astryxdesign/core/theme";',
        "export const used = [Button, stylex] as const;",
        "export type T = DefinedTheme;",
        "",
      ].join("\n"),
    );
    expect(messages).toHaveLength(3);
    expect(messages.join(" ")).toContain("only inside src/orrery/");
  });

  it("refuses imports from src/orrery anywhere else, by alias or by path", async () => {
    const messages = await restricted(
      "src/components/Example.tsx",
      [
        'import { tokens } from "@/orrery/theme/tokens";',
        'import { PRODUCT_NAME } from "../orrery/name";',
        "export const used = [tokens, PRODUCT_NAME] as const;",
        "",
      ].join("\n"),
    );
    expect(messages).toHaveLength(2);
    expect(messages.join(" ")).toContain("has to stay removable");
  });

  it("holds in test files outside Orrery too", async () => {
    const messages = await restricted(
      "src/components/Example.test.tsx",
      'import { Button } from "@astryxdesign/core/Button";\nexport const used = Button;\n',
    );
    expect(messages).toHaveLength(1);
  });

  it("lets Orrery use Astryx, its own modules and Grimoire's core", async () => {
    const messages = await restricted(
      "src/orrery/components/Example.tsx",
      [
        'import { Button } from "@astryxdesign/core/Button";',
        'import { tokens } from "../theme/tokens";',
        'import { NSITE_KIND_NAMED } from "@/lib/nsite-kinds";',
        "export const used = [Button, tokens, NSITE_KIND_NAMED] as const;",
        "",
      ].join("\n"),
    );
    expect(messages).toEqual([]);
  });

  it("keeps the Kehto seam closed inside Orrery", async () => {
    const messages = await restricted(
      "src/orrery/components/Example.tsx",
      'import { something } from "@kehto/shell";\nexport const used = something;\n',
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("src/services/kehto.ts");
  });
});
