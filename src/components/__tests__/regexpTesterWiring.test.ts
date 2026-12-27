import { expect, it, describe } from "vitest";
import type { SettingsService } from "@/application/SettingsService";
import { IndexSettingsSection } from "../IndexSettingsSection";
import { RegexpExclusionTester } from "../regexpExclusionTester";

// previewIndexedText is tested on its own. These tests hold the tester's
// result box and the settings toggle to it: what the user sees in the box
// has to follow the frontmatter setting and show skipped patterns.

const el = (tag = "div"): any => {
    const e: any = document.createElement(tag);
    e.addClass = (c: string) => e.classList.add(c);
    e.setText = (t: string) => {
        e.textContent = t;
    };
    e.createEl = (t: string) => e.appendChild(el(t));
    e.createDiv = (c?: string) => {
        const d = e.appendChild(el());
        if (c) d.className = c;
        return d;
    };
    return e;
};
const fakeSetting = (): any => {
    const s: any = { settingEl: el(), controlEl: el(), descEl: el() };
    s.setName = s.setDesc = () => s;
    return s;
};
const NOTE = "---\ntags: a\n---\nBody";
const service = (over: Record<string, unknown> = {}): SettingsService => {
    const values: any = {
        includeFrontmatter: false,
        excludeRegexPatterns: [],
        regexpTestInputText: NOTE,
        ...over,
    };
    return {
        get: () => values,
        update: async (patch: any) => {
            Object.assign(values, patch);
        },
    } as unknown as SettingsService;
};
// The second textarea is the result box ("content that will be indexed").
const resultBox = (setting: any): string => setting.controlEl.querySelectorAll("textarea")[1].value;

describe("RegExp tester result box", () => {
    it("drops the frontmatter when frontmatter is not indexed", () => {
        const tester = new RegexpExclusionTester(service());
        const setting = fakeSetting();
        tester.render(setting);
        tester.run();
        expect(resultBox(setting)).toBe("Body");
    });

    it("names a pattern that was skipped as invalid", () => {
        const tester = new RegexpExclusionTester(service({ excludeRegexPatterns: ["("] }));
        const setting = fakeSetting();
        tester.render(setting);
        tester.run();
        expect(resultBox(setting)).toContain('Skipped invalid RegExp "("');
    });

    it("is refreshed when Include frontmatter is switched", async () => {
        const settingsService = service();
        const section: any = new IndexSettingsSection({
            plugin: {},
            settingsService,
            app: {},
        } as any);
        const setting = fakeSetting();
        section.regexpTester.render(setting);
        section.regexpTester.run();
        expect(resultBox(setting)).toBe("Body");

        const isRow = (o: any) => o?.name === "Include frontmatter in indexing and search";
        const find = (o: any): any => {
            if (Array.isArray(o)) return o.map(find).find(Boolean);
            if (isRow(o)) return o;
            return o && typeof o === "object" ? find(Object.values(o)) : undefined;
        };
        const row = find(section.getIndexSettingBuilders());
        let change: ((value: boolean) => Promise<void>) | undefined;
        const toggleRow = fakeSetting();
        toggleRow.addToggle = (cb: any) => {
            const toggle: any = {
                setValue: () => toggle,
                onChange: (fn: any) => {
                    change = fn;
                    return toggle;
                },
            };
            cb(toggle);
            return toggleRow;
        };
        row.render(toggleRow);
        await change?.(true);

        expect(resultBox(setting)).toBe(NOTE);
    });
});
