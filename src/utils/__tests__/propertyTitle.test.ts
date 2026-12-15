import { describe, expect, it } from "vitest";
import { propertyTitle } from "../propertyTitle";

describe("propertyTitle", () => {
    it("returns undefined when no property is configured", () => {
        expect(propertyTitle({ title: "Readable" }, "")).toBeUndefined();
        expect(propertyTitle({ title: "Readable" }, "   ")).toBeUndefined();
    });

    it("returns undefined when the note has no frontmatter", () => {
        expect(propertyTitle(undefined, "title")).toBeUndefined();
    });

    it("returns the trimmed string value", () => {
        expect(propertyTitle({ title: "  Readable title " }, "title")).toBe(
            "Readable title"
        );
    });

    it("ignores spaces around the configured property name", () => {
        expect(propertyTitle({ title: "Readable" }, " title ")).toBe("Readable");
    });

    it("takes the first non-blank string of a list (aliases)", () => {
        expect(
            propertyTitle({ aliases: ["", 3, "First alias", "Second"] }, "aliases")
        ).toBe("First alias");
    });

    it("falls back for missing, blank and non-string values", () => {
        expect(propertyTitle({}, "title")).toBeUndefined();
        expect(propertyTitle({ title: "   " }, "title")).toBeUndefined();
        expect(propertyTitle({ title: 2024 }, "title")).toBeUndefined();
        expect(propertyTitle({ title: { a: 1 } }, "title")).toBeUndefined();
        expect(propertyTitle({ title: null }, "title")).toBeUndefined();
        expect(propertyTitle({ aliases: [] }, "aliases")).toBeUndefined();
    });
});
