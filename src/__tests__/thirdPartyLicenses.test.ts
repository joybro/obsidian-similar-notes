import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const root = join(__dirname, "../..");

// A separate Node process: esbuild refuses to run inside the jsdom test environment.
function run(expression: string): string {
    const url = JSON.stringify(join(root, "scripts/third-party-licenses.mjs"));
    const code = `const m = await import(${url}); process.stdout.write(${expression});`;
    return execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, encoding: "utf8" });
}

describe("THIRD_PARTY_LICENSES.md", () => {
    test("covers what main.js bundles; run `npm run licenses` when this fails", () => {
        const committed = readFileSync(join(root, "THIRD_PARTY_LICENSES.md"), "utf8").replace(/\r\n/g, "\n");
        expect(run("await m.renderLicenses()")).toBe(committed);
    }, 60_000);

    test("finds packages in the plugin, in the inlined workers and inside prebundled packages", () => {
        const names = JSON.parse(run("JSON.stringify(await m.bundledPackages())")) as string[];
        expect(names).toEqual(expect.arrayContaining(["react", "@orama/orama", "@huggingface/tokenizers"]));
    }, 60_000);
});
