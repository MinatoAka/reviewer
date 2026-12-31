# Referensi tool terdaftar (generate)

> FILE INI DIGENERATE — jangan edit manual.
> Sumber kebenaran: registrasi tool di `src/index.ts` (`editor.add`).
> Regenerasi: `npm run docs:gen`. Pemeriksaan drift di CI: `npm run docs:check`.

Total tool terdaftar: 17.

## Daftar

| Tool | Deskripsi |
|---|---|
| `reviewer_scope` | Determine the review scope: changed files (worktree/staged/base ref/a path), commits, diff stats, and risk areas (auth/payment/database/conc… |
| `reviewer_code` | Scan code for review smells: empty catches, swallowed promises, debug leftovers, unsafe type casts, TODO markers, and lint suppressions. Sta… |
| `reviewer_security` | Deep code-security patterns beyond secrets: SQL/command injection shapes, weak crypto, disabled TLS verification, CORS wildcards, unsafe des… |
| `reviewer_performance` | Scan code hotspots: likely N+1 queries/fetches inside loops, SELECT *, queries without LIMIT, blocking sync calls, nested loops, and allocat… |
| `reviewer_database` | Scan database hazards in SQL/migrations/code: destructive DDL (DROP/TRUNCATE), DELETE/UPDATE without WHERE, ALTER DROP, foreign_keys=OFF, CR… |
| `reviewer_style` | Check style consistency: run the project's own formatters/linters (gofmt/go vet/npm lint when configured), extract AGENTS.md conventions, an… |
| `reviewer_report` | Aggregate all findings saved by the reviewer scanners in this project into a gated pre-release report (fail when any high-severity open find… |
| `reviewer_preflight` | Preflight-screen a repo before adopting it: fetch into a tmp quarantine without executing anything (git clone --no-checkout, or local dir/ar… |
| `reviewer_loc` | Count lines by language (files/code/comments/blanks) for the project or a subdirectory, honoring .gitignore. Uses the tokei binary when avai… |
| `reviewer_inventory` | Snapshot an installed plugin/package directory as an inventory (path, bytes, sha256 per source file; node_modules/.git/dist skipped) with an… |
| `reviewer_doctor` | Health-check the local plugin ecosystem: schema burden of installed plugins (from schema audit), latest plugin load failures in the server l… |
| `reviewer_schema_audit` | Measure installed plugins' tool-schema burden: chars and approx tokens per tool (name+description+input), always-on vs gated split when a pl… |
| `reviewer_log_summary` | Summarize the OpenCode server log (~/.local/share/opencode/log/opencode.log by default): failed plugin loads, top HTTP error URLs, per-plugi… |
| `reviewer_record` | Record manual/semantic review findings (logic bugs, edge cases) into this project's findings store so reviewer_report's gate includes them. … |
| `reviewer_variants` | Compare two project directories (e.g. an OSS variant vs a premium variant): files, functions, and Go dependencies present on only one side, … |
| `reviewer_outline` | Compact outline of one source file: declarations with signatures and line ranges (Go funcs/methods/generics and types parsed properly; Pytho… |
| `reviewer_refs` | All definitions and usages of a symbol across a file or project (tests included by default), grouped as file:line occurrences classified def… |

## `reviewer_scope`

Determine the review scope: changed files (worktree/staged/base ref/a path), commits, diff stats, and risk areas (auth/payment/database/concurrency/network/ui/config). For a plain directory listing without review scope use builder_list_files.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `base` | string |  | Base ref to diff against HEAD (e.g. main) |
| `staged` | boolean |  | Only staged changes |
| `path` | string |  | A specific file/directory to review instead of git scope |
| `repo` | string |  | Git repo subdir (auto-detected) |

Output (properti teratas): `ok`, `mode`, `repo`, `files`, `commits`, `areas`, `stats`, `truncated`, `error`

## `reviewer_code`

Scan code for review smells: empty catches, swallowed promises, debug leftovers, unsafe type casts, TODO markers, and lint suppressions. Static smells in changed code — for live build/runtime errors use builder_get_errors. Findings are saved for reviewer_report.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `files` | array<string> |  | Explicit files to scan (overrides scope) |
| `dir` | string |  | Directory to scan (default: files changed in the working tree) |
| `repo` | string |  | Git repo subdir for diff scope (auto-detected) |

Output (properti teratas): `ok`, `findings`, `total`, `files_scanned`, `truncated`, `error`

## `reviewer_security`

Deep code-security patterns beyond secrets: SQL/command injection shapes, weak crypto, disabled TLS verification, CORS wildcards, unsafe deserialization, SSRF/path-traversal shapes. (For hardcoded secrets use builder_audit_secrets.)

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `files` | array<string> |  | Explicit files to scan (overrides scope) |
| `dir` | string |  | Directory to scan (default: files changed in the working tree) |
| `repo` | string |  | Git repo subdir for diff scope (auto-detected) |

Output (properti teratas): `ok`, `findings`, `total`, `files_scanned`, `truncated`, `error`

## `reviewer_performance`

Scan code hotspots: likely N+1 queries/fetches inside loops, SELECT *, queries without LIMIT, blocking sync calls, nested loops, and allocations inside loops. For bundle size/load time use builder_audit_performance.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `files` | array<string> |  | Explicit files to scan (overrides scope) |
| `dir` | string |  | Directory to scan (default: files changed in the working tree) |
| `repo` | string |  | Git repo subdir for diff scope (auto-detected) |

Output (properti teratas): `ok`, `findings`, `total`, `files_scanned`, `truncated`, `error`

## `reviewer_database`

Scan database hazards in SQL/migrations/code: destructive DDL (DROP/TRUNCATE), DELETE/UPDATE without WHERE, ALTER DROP, foreign_keys=OFF, CREATE TABLE without PRIMARY KEY. Heuristic checklist, not a migration runner — pair with reviewer_security for injection patterns.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `files` | array<string> |  | Explicit files to scan (overrides scope) |
| `dir` | string |  | Directory to scan (default: files changed in the working tree) |
| `repo` | string |  | Git repo subdir for diff scope (auto-detected) |

Output (properti teratas): `ok`, `findings`, `total`, `files_scanned`, `truncated`, `error`

## `reviewer_style`

Check style consistency: run the project's own formatters/linters (gofmt/go vet/npm lint when configured), extract AGENTS.md conventions, and flag naming-style outliers.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `files` | array<string> |  | Explicit files to scan (overrides scope) |
| `dir` | string |  | Directory to scan (default: files changed in the working tree) |
| `repo` | string |  | Git repo subdir for diff scope (auto-detected) |

Output (properti teratas): `ok`, `findings`, `total`, `files_scanned`, `truncated`, `rules`, `formatters_run`, `error`

## `reviewer_report`

Aggregate all findings saved by the reviewer scanners in this project into a gated pre-release report (fail when any high-severity open finding exists). Manual findings closed via reviewer_record resolvedReason stay listed under resolvedFindings but leave the gate; verdict carries risk_level, merge_recommendation, and security_concerns derived from open findings. Release readiness (git/version/tag) is deployer_check_release.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `repo` | string |  | Git repo subdir (auto-detected) |

Output (properti teratas): `ok`, `gate`, `counts`, `verdict`, `findings`, `resolvedFindings`, `truncated`, `error`

## `reviewer_preflight`

Preflight-screen a repo before adopting it: fetch into a tmp quarantine without executing anything (git clone --no-checkout, or local dir/archive), then scan for planted-malware patterns (download-exec, decode+exec, reverse shells), prompt injection in docs, escaping symlinks, risky submodules, unsafe workflows, lifecycle install scripts, and manifest problems (invalid/missing name/version/license, declared paths that do not exist, stray .env files). Verdict blocked/warn/clean plus separate quality and trust scores; quarantine is deleted unless keepQuarantine. Submodule contents are cloned separately (depth 1, URL allowlist, path-validated) and scanned with path-prefixed findings unless scanSubmodules:false; obfuscated payloads (base64/escape/concat) are decoded and pattern-matched; anything not scanned is named in limitations.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `url` | string |  | Git URL or local repo path to clone (exactly one of url/path) |
| `path` | string |  | Local directory or .zip/.tar/.tar.gz archive to scan in quarantine |
| `ref` | string |  | Git branch/tag to clone (url mode only) |
| `keepQuarantine` | boolean |  | Keep the quarantine dir for inspection (default false: deleted) |
| `scanSubmodules` | boolean |  | Clone (depth 1, allowlisted URLs) and scan submodule contents too (default true) |

Output (properti teratas): `ok`

## `reviewer_loc`

Count lines by language (files/code/comments/blanks) for the project or a subdirectory, honoring .gitignore. Uses the tokei binary when available, otherwise a built-in approximate counter. If tokei exists but fails (spawn/timeout/unparsable or truncated output), the result says so in tokei_error while still falling back to native counts. Optionally list the largest files.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `path` | string |  | Subdirectory to count (default: project root) |
| `files` | boolean |  | Also list largest files by lines (default false) |

Output (properti teratas): `ok`

## `reviewer_inventory`

Snapshot an installed plugin/package directory as an inventory (path, bytes, sha256 per source file; node_modules/.git/dist skipped) with an overall digest. With baselinePath (JSON {entries:[...]} inside the project) also reports drift: added/removed/changed files since the baseline was taken. Read-only.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `dir` | string |  | Directory inside the project to inventory (default: project root) |
| `baselinePath` | string |  | Baseline inventory JSON inside the project to diff against (optional) |

Output (properti teratas): `ok`

## `reviewer_doctor`

Health-check the local plugin ecosystem: schema burden of installed plugins (from schema audit), latest plugin load failures in the server log (latest run only, exact totals), log size, config structure, skill specs, a planted-fixture scanner selftest, package/tag version consistency, context-budget sanity (compaction/tool_output), session-memory bank health (exact duplicates, contradictory duplicate keys, corrupt lines, handoffs missing required parts), per-session tool discipline (shell file reads, full local suites, chained commands from opencode.db), and per-project AGENTS.md coverage. Each check reports a stable diagnostic code (REV-DOC-00x), PASS/WARN/FAIL status, and a concrete fix command where one applies. Read-only.

Input: _(tanpa properti)_

Output (properti teratas): `ok`

## `reviewer_schema_audit`

Measure installed plugins' tool-schema burden: chars and approx tokens per tool (name+description+input), always-on vs gated split when a plugin exports a core set, heaviest tools first. Read-only; runs plugin setups against a stub context.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `configPath` | string |  | opencode.json path (default: user config) |
| `pluginsDir` | string |  | Auto-discovered plugins dir (default: user config plugins/) |
| `top` | integer |  | Heaviest tools listed per plugin (default 8) |

Output (properti teratas): `ok`

## `reviewer_log_summary`

Summarize the OpenCode server log (~/.local/share/opencode/log/opencode.log by default): failed plugin loads, top HTTP error URLs, per-plugin load counts, and the latest run. Read-only.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `path` | string |  | Log file path (default: user opencode.log) |
| `top` | integer |  | Rows per list (default 10) |

Output (properti teratas): `ok`

## `reviewer_record`

Record manual/semantic review findings (logic bugs, edge cases) into this project's findings store so reviewer_report's gate includes them. Duplicates are ignored; resubmitting an identical finding with resolvedReason closes it with that reason (counted in `resolved`), and resolved findings leave the gate but remain listed.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `findings` | array<object> | ya |  |
| `repo` | string |  | Git repo subdir (auto-detected) |

Output (properti teratas): `ok`, `added`, `resolved`, `total`, `error`

## `reviewer_variants`

Compare two project directories (e.g. an OSS variant vs a premium variant): files, functions, and Go dependencies present on only one side, minus allowAOnly/allowBOnly prefixes.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `a` | string | ya | First project directory inside the session root |
| `b` | string | ya | Second project directory inside the session root |
| `allowAOnly` | array<string> |  | Path/function prefixes allowed to exist only in a (e.g. premium/*) |
| `allowBOnly` | array<string> |  | Path/function prefixes allowed to exist only in b |

Output (properti teratas): `ok`, `a`, `b`, `only_in_a`, `only_in_b`, `shared_files`, `shared_functions`, `truncated`, `error`

## `reviewer_outline`

Compact outline of one source file: declarations with signatures and line ranges (Go funcs/methods/generics and types parsed properly; Python and mainstream JS/TS patterns). Read this instead of dumping hundreds of lines into context.

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `path` | string | ya | File path inside the project |

Output (properti teratas): `ok`, `path`, `lines`, `declarations`, `truncated`, `error`

## `reviewer_refs`

All definitions and usages of a symbol across a file or project (tests included by default), grouped as file:line occurrences classified definition/reference/test/import. Selector-aware for Go (pkg.Symbol and method calls count).

Input:

| Nama | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `symbol` | string | ya | Identifier or qualified name, e.g. HitungTotal or pkg.HitungTotal |
| `path` | string |  | File or directory scope inside the project (default: project root) |
| `includeTests` | boolean |  | Include test files (default true) |

Output (properti teratas): `ok`, `symbol`, `scope`, `files_scanned`, `occurrences`, `truncated`, `error`
