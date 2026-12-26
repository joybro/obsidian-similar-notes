// Writes THIRD_PARTY_LICENSES.md: the license text of every open source package
// whose code ends up in main.js. Run `npm run licenses` after a dependency change;
// src/__tests__/thirdPartyLicenses.test.ts fails when the file is out of date.
//
// The list comes from what esbuild really emits, not from package.json. The metafile
// of the plugin build alone is not enough: the workers are bundled by a separate
// nested build and arrive as one string, so they are built here as well. A package
// that ships already bundled hides the packages inside it; those are read from the
// path comments its bundler left.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import inlineWorkerPlugin from "esbuild-plugin-inline-worker";
import { polyfillNode } from "esbuild-plugin-polyfill-node";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outputFile = join(root, "THIRD_PARTY_LICENSES.md");

// Code in the bundle that no package path shows.
const EXTRA = [
    // Adds a small snippet that starts the inlined workers.
    { name: "esbuild-plugin-inline-worker" },
    // Generated runtime code inside onnxruntime-web's bundle. Offered under MIT or NCSA; used under MIT.
    { name: "emscripten", license: "MIT", url: "https://github.com/emscripten-core/emscripten", file: "emscripten.txt" },
    // src/infrastructure/markdownTextSplitter.ts is a port of its Markdown splitter.
    { name: "@langchain/textsplitters", license: "MIT", url: "https://github.com/langchain-ai/langchainjs", file: "langchain.txt" },
];

// Packages published without a license file: the text comes from their repository.
const MISSING_TEXT = {
    "onnxruntime-common": "onnxruntime.txt",
    "onnxruntime-web": "onnxruntime.txt",
};

const PACKAGE_PATH = /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//;
const PREBUNDLED_COMMENT = /^\s*\/\/ \S*node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\/\S+$/gm;

async function build(options) {
    const external = ["obsidian", "electron", ...builtinModules.filter((m) => !m.startsWith("_"))];
    const { metafile } = await esbuild.build({
        absWorkingDir: root,
        bundle: true,
        write: false,
        metafile: true,
        minify: true,
        treeShaking: true,
        platform: "browser",
        target: "es2020",
        outdir: "out",
        logLevel: "error",
        external,
        ...options,
    });
    return metafile;
}

const polyfills = () => polyfillNode({ globals: false, polyfills: { stream: true } });

/** Input files that contribute at least one byte to the output. */
function emittedInputs(metafile) {
    return Object.values(metafile.outputs).flatMap((output) =>
        Object.entries(output.inputs)
            .filter(([, info]) => info.bytesInOutput > 0)
            .map(([path]) => path)
    );
}

export async function bundledPackages() {
    const main = await build({
        entryPoints: ["src/main.ts"],
        format: "cjs",
        define: { "process.env.NODE_ENV": '"production"' },
        plugins: [inlineWorkerPlugin({ define: { __IS_TEST__: "false" }, plugins: [polyfills()] })],
    });
    const mainInputs = emittedInputs(main);
    const workers = await build({
        entryPoints: mainInputs.filter((path) => /\.worker\.(js|jsx|ts|tsx)$/.test(path)),
        format: "esm",
        define: { __IS_TEST__: "false" },
        plugins: [polyfills()],
    });

    const names = new Set();
    for (const path of [...mainInputs, ...emittedInputs(workers)]) {
        const match = PACKAGE_PATH.exec(path);
        if (!match) continue;
        names.add(match[1]);
        for (const [, inner] of readFileSync(join(root, path), "utf8").matchAll(PREBUNDLED_COMMENT)) {
            names.add(inner);
        }
    }
    return [...names].sort();
}

const readText = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").replace(/^\n+|\s+$/g, "");

function describePackage(name) {
    const dir = join(root, "node_modules", name);
    if (!existsSync(dir)) throw new Error(`${name} is bundled but not installed at the top level of node_modules`);
    const info = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const files = readdirSync(dir).filter((file) => /^(licen[sc]e|copying|notice)/i.test(file)).sort();
    const paths = files.map((file) => join(dir, file));
    if (paths.length === 0) {
        const fallback = MISSING_TEXT[name];
        if (!fallback) throw new Error(`${name} ships no license file: add its text to scripts/licenses`);
        paths.push(join(root, "scripts/licenses", fallback));
    }
    return {
        name,
        license: info.license,
        url: `https://www.npmjs.com/package/${name}`,
        text: paths.map(readText).join("\n\n"),
    };
}

const describeExtra = ({ name, license, url, file }) =>
    file ? { name, license, url, text: readText(join(root, "scripts/licenses", file)) } : describePackage(name);

export async function renderLicenses() {
    const entries = [...(await bundledPackages()).map(describePackage), ...EXTRA.map(describeExtra)];
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));

    const byText = new Map();
    for (const entry of entries) byText.set(entry.text, [...(byText.get(entry.text) ?? []), entry]);

    const lines = [
        "# Third-party licenses",
        "",
        "Similar Notes is released under the [MIT License](LICENSE). Its `main.js` includes code from the open source projects below, each under its own license.",
        "",
        "This file is generated by `npm run licenses`. Do not edit it by hand.",
        "",
        "| Project | License |",
        "| --- | --- |",
        ...entries.map(({ name, url, license }) => `| [${name}](${url}) | ${license} |`),
    ];
    for (const [text, group] of byText) {
        lines.push("", `## ${group.map(({ name }) => name).join(", ")}`, "", "```text", text, "```");
    }
    return lines.join("\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    writeFileSync(outputFile, await renderLicenses());
}
