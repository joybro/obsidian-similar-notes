/**
 * Resolve a note's display title from a frontmatter property
 * (title-property spec §3). Returns undefined when the property is not set,
 * so the caller falls back to the file name.
 */
export function propertyTitle(
    frontmatter: Record<string, unknown> | undefined,
    property: string
): string | undefined {
    const key = property.trim();
    if (key === "" || frontmatter === undefined) {
        return undefined;
    }
    const value = frontmatter[key];
    if (Array.isArray(value)) {
        for (const item of value) {
            const text = nonBlankText(item);
            if (text !== undefined) return text;
        }
        return undefined;
    }
    return nonBlankText(value);
}

function nonBlankText(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const text = value.trim();
    return text === "" ? undefined : text;
}
