/**
 * The content patterns while the user may be typing them (frontmatter-exclusion
 * spec §2). Settings are saved at every key, so the saved patterns can be half
 * typed: on the way to `.*draft.*` the pattern `.` empties every note, and on
 * the way from it to another pattern the lines it hides are in the open.
 */
export class TypedContentPatterns {
    /** The patterns as of the last startup sync or Reindex. */
    private applied = "[[]]";
    /** The patterns as of then, or as the user last left them. */
    private settled: string[] = [];
    /** Notes whose text was taken with patterns other than the applied ones, by the patterns used. */
    private readonly held = new Map<string, string>();

    constructor(private readonly saved: () => string[]) {}

    /** The saved patterns are in force for every note from here on. */
    apply(): void {
        this.settled = this.saved();
        this.applied = JSON.stringify([this.settled]);
    }

    /** The user is done typing. */
    settle(): void {
        this.settled = this.saved();
    }

    /**
     * The lists of patterns that take text out of a note now, each from its
     * full text (applyExclusionPatternLists). While a pattern is being changed,
     * those from before the typing still apply, so that the lines they hide do
     * not reach a cloud provider.
     */
    inUse(): string[][] {
        const typed = this.saved();
        // Patterns added after the settled ones take out all that those did.
        if (this.settled.every((pattern, i) => typed[i] === pattern)) return [typed];
        return [this.settled, typed];
    }

    /** Remembers a note whose text is being taken with inUse(). */
    hold(path: string): void {
        const used = JSON.stringify(this.inUse());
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
        const patterns = JSON.stringify([this.saved()]);
        const released = [...this.held]
            .filter(([path, used]) => used !== patterns && !staysHeld(path))
            .map(([path]) => path);
        released.forEach((path) => this.held.delete(path));
        return released;
    }
}
