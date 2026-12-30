import type { TFile } from "obsidian";
import picomatch from "picomatch";

// Cache for compiled matchers to improve performance
const matcherCache = new Map<string, (path: string) => boolean>();

/**
 * Check if a file path matches any of the exclusion patterns.
 * Uses picomatch for standard glob pattern matching.
 * 
 * @param filePath The file path to check
 * @param patterns Array of glob patterns
 * @returns true if the file should be excluded
 */
export function shouldExcludeFile(filePath: string, patterns: string[]): boolean {
    for (const pattern of patterns) {
        if (matchesGlobPattern(filePath, pattern)) {
            return true;
        }
    }
    return false;
}

/**
 * Filter markdown files based on exclusion patterns.
 * 
 * @param files Array of TFile objects
 * @param patterns Array of glob patterns to exclude
 * @returns Filtered array of files
 */
export function filterMarkdownFiles(files: TFile[], patterns: string[]): TFile[] {
    if (patterns.length === 0) {
        return files;
    }
    
    return files.filter(file => !shouldExcludeFile(file.path, patterns));
}

/**
 * Check if a path matches an exclusion pattern: as a glob (picomatch), or as
 * the plain path of a file or folder.
 * 
 * @param path The file path to test
 * @param pattern The glob pattern
 * @returns true if the path matches the pattern
 */
export function matchesGlobPattern(path: string, pattern: string): boolean {
    // Handle empty pattern
    if (!pattern) return false;
    
    try {
        // Get cached matcher or create new one
        let matcher = matcherCache.get(pattern);
        if (!matcher) {
            matcher = compilePattern(pattern);
            matcherCache.set(pattern, matcher);
        }
        
        return matcher(path.normalize());
    } catch {
        // If pattern is invalid, picomatch will throw
        // Return false for invalid patterns
        return false;
    }
}

/**
 * A folder name can hold glob characters (`[2024-01] Work/`, `{a,b}/`) or be
 * typed without its slash, and a rule that misses it sends the notes it is for
 * to a cloud provider without a word. So a pattern also excludes the file or
 * folder with exactly that path (frontmatter-exclusion spec §4).
 */
function compilePattern(pattern: string): (path: string) => boolean {
    // Vault paths have no leading slash. The same visible name can be stored in
    // two Unicode forms, and one pasted from Finder may be in the other.
    const rooted = pattern.normalize().replace(/^\/+/, "");
    const plain = rooted.replace(/\/+$/, "");
    if (!plain) return () => false; // picomatch throws on an empty pattern

    // Handle trailing slash - match as directory prefix
    const glob = picomatch(
        escapeLiteralParens(rooted.endsWith("/") ? `${rooted}**` : rooted)
    );
    return (path) =>
        glob(path) || path === plain || path.startsWith(`${plain}/`);
}

/**
 * The patterns after a file or folder got another path (renamed or moved, or
 * one of its parent folders was). A pattern that spells the old path gets a
 * second one with the new path: otherwise its notes would be indexed, and sent
 * to a cloud provider, though nobody took the rule away. The old pattern stays:
 * `Archive` may be renamed `Archive 2026` to make room for a new `Archive`
 * (frontmatter-exclusion spec §2.2). The same array when nothing is added.
 */
export function followRename(patterns: string[], oldPath: string, newPath: string): string[] {
    const old = oldPath.normalize();
    // Excluded there already? `Archive/*` takes the folder `Archive/Private` by
    // its name but not the notes in it, so ask for notes at two depths.
    if (["x.md", "x/x.md"].every((note) => shouldExcludeFile(`${newPath}/${note}`, patterns))) return patterns;
    const added = patterns.flatMap((pattern) => {
        const rooted = pattern.normalize().replace(/^\/+/, "");
        if (rooted !== old && !rooted.startsWith(`${old}/`)) return [];
        const rest = rooted.slice(old.length);
        // Beside a wildcard the pattern works as a glob only, so the glob
        // characters of a name have to be plain ones there.
        const name = /[*?[\]{}]/.test(rest) ? newPath.replace(/[\\*?[\]{}]/g, "\\$&") : newPath;
        // `!` at the start would exclude everything else.
        return [name.replace(/^!/, "\\!") + rest];
    });
    return added.length > 0 ? [...new Set([...patterns, ...added])] : patterns;
}

/**
 * Escape parentheses that are plain characters, as in folder names like
 * `Archive (2023)/`: picomatch reads a bare pair as a regex group and would
 * then match `Archive 2023/` instead. A pair stays a group when it is
 *   - an extglob: `@(…)`, `!(…)`, `?(…)`, `+(…)`, `*(…)`
 *   - an alternation: a bare pair with its own `|`, as in `(Daily|Work)/`
 *   - a regex group: `(?:…)`, `(?=…)`, `(?!…)`, `(?<…)`
 * The last two have always worked here, so escaping them would silently put
 * excluded folders back into the index.
 */
function escapeLiteralParens(pattern: string): string {
    const chars = [...pattern];
    const open: { index: number; group: boolean }[] = [];
    const literal = new Set<number>();
    for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        if (ch === "\\") {
            i++;
        } else if (ch === "(") {
            const extglob = i > 0 && "@!?+*".includes(chars[i - 1]);
            const regexGroup =
                chars[i + 1] === "?" && ":=!<".includes(chars[i + 2] ?? " ");
            open.push({ index: i, group: extglob || regexGroup });
        } else if (ch === "|" && open.length > 0) {
            open[open.length - 1].group = true;
        } else if (ch === ")") {
            const pair = open.pop();
            if (!pair) {
                literal.add(i);
            } else if (!pair.group) {
                literal.add(pair.index).add(i);
            }
        }
    }
    // An opening parenthesis that is never closed cannot start a group
    for (const { index } of open) literal.add(index);
    return chars.map((ch, i) => (literal.has(i) ? `\\${ch}` : ch)).join("");
}

/**
 * Validate if a glob pattern is valid.
 * 
 * @param pattern The glob pattern to validate
 * @returns true if the pattern is valid
 */
export function isValidGlobPattern(pattern: string): boolean {
    try {
        picomatch(pattern);
        return true;
    } catch {
        return false;
    }
}