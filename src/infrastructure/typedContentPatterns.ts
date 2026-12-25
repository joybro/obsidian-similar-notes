import { contentPatternsInUse, type RuleSettings } from "@/utils/noteExclusion";

/**
 * The content patterns while the user may be typing them (frontmatter-exclusion
 * spec §2). Settings are saved at every key, so the saved patterns can be half
 * typed: on the way to `.*draft.*` the pattern `.` empties every note, and on
 * the way from it to another pattern the lines it hides are in the open.
 */
export class TypedContentPatterns {
    /** The patterns as of the last startup sync or Reindex. */
    private applied = "[[]]";
    /** Notes whose text was taken with patterns other than the applied ones, by the patterns used. */
    private readonly held = new Map<string, string>();

    constructor(private readonly settings: () => RuleSettings) {}

    /**
     * The saved patterns are in force for every note from here on; while one is
     * being typed, those from before the typing.
     */
    apply(): void {
        const settings = this.settings();
        const { excludeRegexPatterns } = settings.rulesBeforeTyping ?? settings;
        this.applied = JSON.stringify([excludeRegexPatterns ?? []]);
    }

    /** Remembers a note whose text is being taken with the patterns in use. */
    hold(path: string): void {
        const used = JSON.stringify(contentPatternsInUse(this.settings()));
        if (used === this.applied) this.held.delete(path);
        else this.held.set(path, used);
    }

    isHeld(path: string): boolean {
        return this.held.has(path);
    }

    clearHeld(): void {
        this.held.clear();
    }

    /** Lets go of the notes taken with other patterns than the saved ones, but for those that must stay held. */
    release(staysHeld: (path: string) => boolean): string[] {
        const patterns = JSON.stringify([this.settings().excludeRegexPatterns ?? []]);
        const released = [...this.held]
            .filter(([path, used]) => used !== patterns && !staysHeld(path))
            .map(([path]) => path);
        released.forEach((path) => this.held.delete(path));
        return released;
    }
}
