import { expect, test, vi } from "vitest";
import { Setting } from "obsidian";
import { deviceStorage } from "@/__mocks__/deviceStorage";
import { SettingsService } from "@/application/SettingsService";
import { buildExcludePathsSetting } from "../fileExclusionSettings";

async function openField(patterns: string[]) {
    let file: unknown = { excludeFolderPatterns: patterns };
    const service = new SettingsService({
        app: deviceStorage(),
        loadData: async () => file,
        saveData: async (data: unknown) => { file = structuredClone(data); },
    } as never);
    await service.load();
    const page = document.body.appendChild(document.createElement("div"));
    const onChanged = vi.fn();
    buildExcludePathsSetting(new Setting(page), service.get(), service, onChanged, { settle: () => undefined, redraw: () => undefined });
    const field = page.querySelector("textarea")!;
    const type = (value: string) => {
        field.value = value;
        field.dispatchEvent(new Event("input"));
    };
    return { service, page, field, onChanged, type };
}

test("a folder renamed while the settings are open: the next key keeps its new rule", async () => {
    const { service, field, onChanged, type } = await openField(["Private/"]);
    await service.followRename("Private", "Personal");
    expect(field.value).toBe("Private/\nPersonal/");
    expect(onChanged).toHaveBeenCalledTimes(1);
    type(`${field.value}\nTe`);
    expect(service.get().excludeFolderPatterns).toEqual(["Private/", "Personal/", "Te"]);
});

test("what is typed is not written back into the field", async () => {
    const { service, field, type } = await openField(["Private/"]);
    type("Private/\n");
    await vi.waitFor(() => expect(service.get().excludeFolderPatterns).toEqual(["Private/"]));
    type("Private/\n  Te ");
    await vi.waitFor(() => expect(service.get().excludeFolderPatterns).toEqual(["Private/", "Te"]));
    expect(field.value).toBe("Private/\n  Te ");
});

test("a field that is gone is left alone", async () => {
    const { service, page, field } = await openField(["Private/"]);
    page.remove();
    await service.followRename("Private", "Personal");
    expect(field.value).toBe("Private/");
});
