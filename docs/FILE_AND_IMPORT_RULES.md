# Referencer — File, Folder, Schema & Import Rules Reference

This document records the authoritative rules currently implemented in Referencer so any future feature or refactor preserves them intact.

---

## 1. Workspace & Base Folder Isolation (`electron/store.ts`, `electron/temp-explorer.ts`)

* **Workspace root**: A user-selected directory (`rootPath`) holds `.referencer/` metadata.
* **Multi-Base Folder profiles**:
  * `.referencer/bases.json` tracks `activeBaseId` and `baseProfiles` (`{ id, baseFolderName }`).
  * The `'default'` profile stores `workspace.json`, `draft-state.json`, and `history.json` directly in `.referencer/`; additional profiles store theirs in `.referencer/bases/<baseId>/`.
  * Legacy workspaces without `bases.json` load `'default'` transparently.
* **Base Folder name rules (`assertValidBaseFolderName`)**:
  * Must be non-empty after trimming and after Windows sanitization (`sanitizeWindowsName`).
  * `.referencer` is reserved and rejected.
  * Names must be unique (case-insensitive) across all profiles in the workspace.
* **Vault boundary**: File Explorer, Preview, and Finalize strictly operate inside `<rootPath>/<baseFolderName>`. Unrelated files/folders in `rootPath` stay untouched and hidden unless explicitly staged or imported.
* **Profile deletion**: Deleting a Base Folder profile deletes only its `.referencer` metadata; finalized files on disk are preserved. The last remaining profile cannot be deleted.

---

## 2. Class Tree & Schema Naming Rules (`src/core/hierarchy.ts`, `src/core/schema.ts`, `src/core/pattern.ts`)

* **Class codes**:
  * Each `ClassNode` has a numeric integer `index`.
  * Full node code joins ancestor indices with `workspace.codeSeparator` (`'.'`, `'-'`, or `'_'`), e.g. `1.2.3`.
* **Schema resolution (`getSchemaForNodePath`, `resolveEffectiveFolderBlocks`, `resolveEffectiveFileBlocks`)**:
  * Walk deepest ancestor -> root for custom overrides (`customFolderBlocks` / `customFileBlocks`), then explicit `node.schemaId`, then `workspace.defaultSchemaId`.
  * **Default Schema**:
    * Folder level 0: `{number}. {name}` (e.g. `1. Category`)
    * Folder level 1+: `{number} {name}` (e.g. `1.1 Subfolder`)
    * File blocks: `{number}_{orig}` (e.g. `1.1.1_invoice.pdf`)
* **Schema blocks (`renderBlocks`)**:
  * `number`: renders `<nodeCode>`; in file blocks without a separate `seq` block, renders `<nodeCode><sep><seq>`.
  * `seq`: renders auto-incrementing sequence number with configurable zero-padding (`padding`).
  * `orig`: original filename stem (with leading matching class index stripped via `stripNodeIndexPrefixFromOrig`). Supports optional `format` (`'raw'` [default], `'smart'`, `'title'`, `'sentence'`, `'lower'`, `'upper'`), `separator` (`'preserve'`, `'space'`, `'dash'`, `'underscore'`), and `periodStyle` (`'preserve'` [default], `'dash'`, `'apostrophe'`, `'spaced-fy'`, `'compact'`) via `formatOriginalFileName` (`src/core/origFormat.ts`):
    * `'smart'` (**Smart Clean**): fixes erratic casing (e.g. `naMti-reTurn` -> `Namti-Return`), collapses noisy/repeated delimiters, splits genuine multi-word camelCase while preserving single-word typos, keeps canonical/tree-learned acronyms (`GST`, `PAN`, `HDFC`, `PDFs`, etc.), PAN/GSTIN codes, `FY`/`Q1..Q4`, short alphanumeric codes (`B2B`, `GSTR1`), version tags (`v1.2`), ordinals (`1st`), and middle English connectors (`of`, `and`, `for`, etc.).
    * **Cohesive period handling**: recognized period tokens (`fy 25-26`, `apr-26`, `Apr'26`, `Q4_FY26`, dot-dates like `30.12.2025`, ranges like `apr'26 to mar'26`, and glued forms with explicit year suffixes like `gstr1apr26`, `gstapr26`, `gstfy25-26`, `returnApr26`, `namtireturnmar26`, via shared `src/core/period.ts`) stay intact as single tokens when changing word separators and format cleanly per `periodStyle`, while guarding against splitting personal/entity names or common words (`Kumar26`, `Arjun26`, `codec26`, `verify25-26`, `holiday25-26`). When a schema includes a `period` block, `{orig}` automatically strips the extracted period span (and adjacent dangling delimiter) so the period isn't duplicated.
  * `period`: extracts period terms from the filename (`FY25-26` / `FY 25-26`, `Apr-26` / `Apr'26` / `Apr26`, `Apr-Mar'26`, `Dec-25`, `Q1`–`Q4`, etc.) using selectable `style` (`'dash'`, `'apostrophe'`, `'spaced-fy'`, `'compact'`). Omits cleanly when no period is detected so adjacent separators collapse.
  * `date`: `YYYY-MM-DD` (file `mtimeMs`).
  * `text`: literal text or separator; separator-only blocks (`^[._\-\s]+$`) collapse cleanly without leaving leading/trailing/duplicate separators if adjacent optional `field`, `orig`, or `period` blocks are empty.
  * `field` / `ancestor_field`: node or per-file prompted field values.
* **Sequence continuation (`extractExistingMaxSeq`)**:
  * Scans both finalized siblings on disk and virtual draft siblings to assign the next file sequence at `maxSeq + 1`.
* **Windows / POSIX filename safety (`sanitizeWindowsName`)**:
  * Replaces `[<>:"/\\|?*\x00-\x1f]` with `-`, collapses whitespace, strips trailing dots/spaces.
  * Appends `_` to Windows reserved device stems (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`).
  * Caps single path segments at 240 characters while keeping the file extension.
* **Live virtual draft reconciliation (`syncVirtualDraftWithTree`)**:
  * Whenever tree nodes, indices, `codeSeparator`, or schemas change, virtual draft folders are moved/renamed atomically and non-`manuallyEdited` files are automatically renumbered/reformatted in memory.

---

## 3. File Deck Auto-Routing & Smart Name Rules (`src/core/routing.ts`)

* **Routing suggestion priority**:
  1. Node **Auto-Match Rules** (`keywords` with `'any'` / `'all'` match mode, `excludeKeywords`, `extensions`, matched with Unicode boundary-aware regexes).
  2. **Leading numeric index** prefix matching an existing node code.
  3. **Class / ancestor name** and source folder path matching.
* **Smart Name (`SmartNameConfig`)**:
  * Optional cleaned `{orig}` suggestion (`includeParent`, `includeDetails`, `includePeriod`, `pruneUmbrellaWords`, `maxLength: 34`, `maxDetails: 4`, `excludeWords`, `separator: '-'`). Shares the `src/core/period.ts` period extractor (including range, dot-date, and safe glued periods) and `src/core/origFormat.ts` word formatting (`splitCleanCamelCase` + `formatSmartWord`) so erratic mixed-case words (`naMti-reTurn` -> `Namti-Return`) clean consistently without breaking words mid-token.

---

## 4. Import Scanner & Existing Progress Detection Rules (`electron/import-scanner.ts`, `src/core/importDetect.ts`)

### 4.1 Directory Scanning
* Recursively walks the picked directory (`SCAN_CONCURRENCY = 12`).
* Always skips `.referencer`.
* Rejects UNC symlink targets, out-of-root symlinks, and directory cycles, recording them in `scanIssues`.

### 4.2 Import Modes
1. **Import Folder as Class (`single-branch`)**:
   * Scope is the **single selected root folder** (`scanned.root`), added as a class branch (either at root or under a chosen `targetParentId`).
   * If `scanned.root.name` already passes `parseIndexedFolderName`, its parsed index is used (and can optionally be overridden via `rootIndexOverride`).
   * If `scanned.root.name` is **not** already indexed, the user is prompted for an index number (`rootIndexOverride`) for that singular folder; the folder's name becomes the class name at that index.
   * **Internal subfolders and files inside the folder are still processed strictly under the standard rules below.**
2. **Import as Base Folder / Merge Base Folder (`org-root`)**:
   * Wider scope: `scanned.root` acts as a Base Folder container (**Import as Base Folder** creates a new Base Folder profile; **Merge Base Folder** merges into the active Base Folder).
   * Only direct subfolders already indexed as single-segment classes (`1. Finance`, `04_Tax`) and organizational wrapper folders containing already-indexed class branches are imported as classes.
   * Unindexed direct subfolders and loose files inside `scanned.root` are **never prompted for indexing** and are strictly swept to the **File Deck** (`untrusted-subfolder` / `unindexed-name`).
   * If the user selects an indexed Class Folder (e.g. `4. Finance`) or a folder containing multi-segment `orphan-multi-segment-root` subfolders while in Base Folder (`org-root`) mode, the UI warns that the folder appears to be a non-root class/subfolder and offers a one-click switch to **Import Folder as Class**.
   * **Internal subfolders and files inside each class folder are processed strictly under the standard rules below.**
3. **Auto mode (engine default when `modeOverride` is omitted)**:
   * Automatically selects `single-branch` if `scanned.root.name` is already indexed, otherwise `org-root`.

### 4.3 Folder Prefix Validation (`inspectFolderPrefix`)
* **Accepted**: `<digits>` (or `<digits><sep><digits>...` with one consistent separator `.`, `-`, or `_`) followed by `[._-\s]+` and a non-empty class name (e.g. `4. Finance`, `04_Tax`, `4-1 Bank`, `4.1.1 SBI`).
* **Rejected as untrusted (`untrustedSubtrees`)**:
  * `unindexed`: no leading numeric prefix + delimiter + name.
  * `mixed-separator`: mixed internal separators (e.g. `4.1-2`).
  * `date-like`: any segment is a 4-digit year (`1900..2099`) or 8-digit `YYYYMMDD` date (e.g. `2026 Audits`, `2025-26 GST`, `2026-04-01`).
  * `parent-prefix-mismatch` / `mixed-separator`: inside a class branch, every child folder must have `segments.length === parent.segments.length + 1`, share the exact parent prefix (`segmentsStartWith`), and use the branch's `codeSeparator`.
  * `orphan-multi-segment-root`: multi-segment folder directly under an `org-root` without an explicit class index override.
* **Leaf vs. Non-leaf rule**: A class node is a **leaf** (`isLeaf`) only when it has **zero** valid indexed child classes (`children.length === 0`). Files inside non-leaf classes or untrusted subtrees are sent to the **File Deck** (`non-leaf-folder` / `untrusted-subfolder`).
* **Strict subtree boundary**: Unindexed folders *inside* an already-indexed class branch are untrusted and never traversed for nested classes. (Unindexed wrappers directly under an `org-root` without an explicit index override continue to be traversed for nested indexed branches.)

### 4.4 Leaf File Classification (`classifyLeafStem`)
* Inside an active leaf class with disk segments `S` and branch separator `sep`:
  * **Already-Referenced (`referencedFiles`)**: Filename stem starts with `<S joined by sep><sep><seqDigits>` (matching `sep`, non-date `<seqDigits>`), followed by `[._-\s]` or end-of-stem. Preserves `seq` and `origStem`. Flagged `isBorderline` if `origStem` is missing or `seq > 999`.
  * **Sent to File Deck (`deckFiles`)**:
    * `mixed-separator`: leading code matches segments `S` using a different separator.
    * `date-like-prefix`: `<seqDigits>` looks like a year/date (`1900..2099` or `YYYYMMDD`).
    * `misplaced`: stem starts with numeric tokens matching a *different* detected leaf class in the scan (`suggestedNodeId` populated).
    * `unindexed-name`: does not match `<S><sep><seq>`.
  * Leaf deck files (`promotable: true`) can be manually promoted to referenced; referenced files/branches can be manually demoted to File Deck.

### 4.5 Schema Inference & Git-Like Merge Plan (`buildImportMergePlan`, `applyImportMergePlan`)
* Infers a `SchemaTemplate` from most frequent folder delimiters/padding and file sequence delimiters (leading zeros stripped; `wasZeroPadded` flagged).
* Detects `codeSeparator` mismatches between imported branches and workspace (`convert` vs `switch-workspace`).
* **Class conflicts**: Same index + same name (case-insensitive) at the target parent merges automatically; same index + different name surfaces a conflict (`reindex` [default], `merge`, `replace`, or `to-deck`).
* **File conflicts**: Checks target `relPath` and sequence collisions against both finalized disk entries and virtual draft files (`resequence` [default, non-cascading `maxSeq + 1`], `to-deck`, or `skip`). Exact source paths already finalized at the target path are skipped automatically.
* **Deck deduplication**: Deduplicates added File Deck candidates against `existingDeckPaths`, newly staged draft files, and within the same import batch.
