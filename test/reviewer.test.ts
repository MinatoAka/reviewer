import { describe, test } from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { execFileSync } from "node:child_process"
import plugin, { detectReviewIntent, extractLatestUserText, resolveOptions } from "../src/index.ts"
import { classifyAreas, reviewerScope, scanCode, scanSecurity, scanPerformance, scanNaming, type CodeFile } from "../src/review.ts"

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "reviewer-test-"))
}

async function loadPlugin(root: string, options: Record<string, unknown> = {}) {
  const defs = new Map<string, any>()
  const commands = new Map<string, any>()
  const hooks: Record<string, any> = {}
  const prompts: any[] = []
  let namespace: any
  const storageData = new Map<string, unknown>()
  const ctx: any = {
    options,
    location: { directory: root, project: { canonical: root } },
    storage: {
      get: async (k: string) => storageData.get(k),
      set: async (k: string, v: unknown) => {
        storageData.set(k, v)
      },
    },
    session: {
      hook: async (name: string, cb: any) => {
        hooks[name] = cb
        return { dispose: async () => {} }
      },
      prompt: async (input: any) => {
        prompts.push(input)
      },
    },
    command: {
      transform: async (cb: any) => {
        cb({
          add: (def: any) => commands.set(def.name, def),
        })
        return { dispose: async () => {} }
      },
    },
    tool: {
      transform: async (cb: any) => {
        cb({
          namespace: (n: any) => {
            namespace = n
          },
          add: (tool: any) => {
            const effective = namespace ? `${namespace.name}_${tool.name}` : tool.name
            defs.set(effective, tool)
          },
        })
        return { dispose: async () => {} }
      },
      hook: async () => ({ dispose: async () => {} }),
    },
  }
  await (plugin as any).setup(ctx)
  const call = async (name: string, input: any = {}, context: any = { signal: undefined }) => {
    const def = defs.get(name)
    assert.ok(def, `tool ${name} terdaftar`)
    const res = await def.execute(input, context)
    return typeof res.content === "string" ? JSON.parse(res.content) : res.output
  }
  return { defs, commands, hooks, prompts, storageData, call }
}

function gitFixture(): string {
  const root = tempRoot()
  const run = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" })
  run("init", "-b", "main")
  run("config", "user.email", "test@example.com")
  run("config", "user.name", "Test")
  fs.writeFileSync(path.join(root, "src.txt"), "awal\n")
  run("add", "-A")
  run("commit", "-m", "awal")
  return root
}

const cf = (rel: string, content: string): CodeFile => ({ rel, content })

describe("wiring + auto on/off (context hook)", () => {
  test("delapan tool reviewer_* terdaftar; default plugin on, forceOn off", async () => {
    assert.equal(resolveOptions({}).enabled, true)
    assert.equal(resolveOptions({}).forceOn, false)
    const { defs, commands } = await loadPlugin(tempRoot())
    assert.deepEqual(
      [...defs.keys()].sort(),
      [
        "reviewer_code",
        "reviewer_performance",
        "reviewer_record",
        "reviewer_report",
        "reviewer_scope",
        "reviewer_security",
        "reviewer_style",
        "reviewer_variants",
      ],
    )
    assert.ok(commands.has("review-on"))
    assert.ok(commands.has("review-off"))
  })

  test("detectReviewIntent mengenali frasa review Indonesia/Inggris", () => {
    assert.equal(detectReviewIntent("tolong review perubahan ini sebelum rilis"), true)
    assert.equal(detectReviewIntent("audit keamanan kode ini"), true)
    assert.equal(detectReviewIntent("periksa kode di fungsi login"), true)
    assert.equal(detectReviewIntent("pre-release check please"), true)
    assert.equal(detectReviewIntent("tambahkan fitur login baru"), false)
    assert.equal(detectReviewIntent("jalankan testnya"), false)
  })

  test("extractLatestUserText membaca bagian teks dari berbagai bentuk pesan", () => {
    const msgs = [
      { role: "user", content: [{ type: "text", text: "halo" }] },
      { role: "assistant", content: [{ type: "text", text: "balasan" }] },
      { role: "user", content: "tolong review kode ini" },
    ]
    assert.equal(extractLatestUserText(msgs), "tolong review kode ini")
    assert.equal(extractLatestUserText([]), "")
    assert.equal(extractLatestUserText("bukan array"), "")
  })

  test("context hook: tool reviewer disembunyikan saat bukan review, muncul saat niat terdeteksi dan menempel per sesi", async () => {
    const { hooks } = await loadPlugin(tempRoot())
    assert.equal(typeof hooks.context, "function")
    const mkEvent = (sessionID: string, text: string) => ({
      sessionID,
      tools: { reviewer_code: {}, reviewer_scope: {}, builder_write_file: {}, read: {} },
      messages: [{ role: "user", content: [{ type: "text", text }] }],
    })

    const coding = mkEvent("s1", "tambahkan fitur login baru")
    await hooks.context(coding)
    assert.equal(coding.tools.reviewer_code, undefined)
    assert.ok(coding.tools.builder_write_file)

    const review = mkEvent("s1", "tolong review perubahan ini sebelum rilis")
    await hooks.context(review)
    assert.ok(review.tools.reviewer_code)

    const sticky = mkEvent("s1", "lanjutkan, fokus ke bagian auth")
    await hooks.context(sticky)
    assert.ok(sticky.tools.reviewer_code)

    const otherSession = mkEvent("s2", "tambahkan fitur login baru")
    await hooks.context(otherSession)
    assert.equal(otherSession.tools.reviewer_code, undefined)
  })

  test("/review-off mematikan sesi; /review-on menyalakan lagi", async () => {
    const { hooks, commands, prompts } = await loadPlugin(tempRoot())
    const mkEvent = (text: string) => ({
      sessionID: "s9",
      tools: { reviewer_code: {} },
      messages: [{ role: "user", content: text }],
    })
    await hooks.context(mkEvent("audit kode ini"))
    assert.ok(prompts.length === 0)

    await commands.get("review-off").execute({ sessionID: "s9", prompt: { text: "" }, delivery: "steer" })
    const afterOff = mkEvent("lanjutkan coding biasa")
    await hooks.context(afterOff)
    assert.equal(afterOff.tools.reviewer_code, undefined)

    await commands.get("review-on").execute({ sessionID: "s9", prompt: { text: "" }, delivery: "steer" })
    const afterOn = mkEvent("lanjutkan coding biasa")
    await hooks.context(afterOn)
    assert.ok(afterOn.tools.reviewer_code)
    assert.ok(prompts.some((p) => String(p.text).includes("Mode review aktif")))
  })

  test("forceOn: tool selalu tampil tanpa deteksi niat", async () => {
    const { hooks } = await loadPlugin(tempRoot(), { forceOn: true })
    const ev = { sessionID: "sx", tools: { reviewer_code: {} }, messages: [{ role: "user", content: "coding biasa" }] }
    await hooks.context(ev)
    assert.ok(ev.tools.reviewer_code)
  })
})

describe("scope + klasifikasi risiko", () => {
  test("classifyAreas mengenali auth/payment/database/concurrency/ui/tests", () => {
    assert.ok(classifyAreas("src/auth/login.ts").includes("auth"))
    assert.ok(classifyAreas("src/billing/checkout.ts").includes("payment"))
    assert.ok(classifyAreas("db/migrations/001.sql").includes("database"))
    assert.ok(classifyAreas("internal/worker/pool.go").includes("concurrency"))
    assert.ok(classifyAreas("src/components/Button.tsx").includes("ui"))
    assert.ok(classifyAreas("src/auth/auth.test.ts").includes("tests"))
  })

  test("reviewer_scope pada git fixture: file berubah + area auth terdeteksi", async () => {
    const root = gitFixture()
    fs.mkdirSync(path.join(root, "src/auth"), { recursive: true })
    fs.writeFileSync(path.join(root, "src/auth/session.ts"), "baru\n")
    fs.writeFileSync(path.join(root, "src.txt"), "berubah\n")
    const { call } = await loadPlugin(root)
    const out = await call("reviewer_scope", {})
    assert.equal(out.ok, true, JSON.stringify(out))
    const paths = out.files.map((f: any) => f.path)
    assert.ok(paths.includes("src/auth/session.ts"), JSON.stringify(paths))
    assert.ok(paths.includes("src.txt"))
    assert.ok(out.areas.includes("auth"))
  })

  test("autodetect repo: cwd folder induk dengan satu subrepo langsung ketemu", async () => {
    const parent = tempRoot()
    const repo = path.join(parent, "ChronosPrem")
    fs.mkdirSync(repo)
    const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" })
    run("init", "-b", "main")
    run("config", "user.email", "test@example.com")
    run("config", "user.name", "Test")
    fs.writeFileSync(path.join(repo, "main.go"), "package main\n")
    run("add", "-A")
    run("commit", "-m", "awal")
    fs.writeFileSync(path.join(repo, "main.go"), "package main\n// berubah\n")
    const { call } = await loadPlugin(parent)
    const out = await call("reviewer_scope", {})
    assert.equal(out.ok, true, JSON.stringify(out))
    assert.equal(out.repo, "ChronosPrem")
    assert.deepEqual(out.files.map((f: any) => f.path), ["main.go"])
  })

  test("autodetect repo: banyak kandidat dilaporkan sebagai error yang jelas", async () => {
    const parent = tempRoot()
    for (const name of ["repo-a", "repo-b"]) {
      const dir = path.join(parent, name)
      fs.mkdirSync(dir)
      execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "pipe" })
    }
    const { call } = await loadPlugin(parent)
    const out = await call("reviewer_scope", {})
    assert.equal(out.ok, false)
    assert.match(out.error, /repo-a/)
    assert.match(out.error, /repo-b/)
  })

  test("reviewer_scope mode path pada satu file", async () => {
    const root = tempRoot()
    fs.writeFileSync(path.join(root, "a.py"), "x = 1\n")
    const { call } = await loadPlugin(root)
    const out = await call("reviewer_scope", { path: "a.py" })
    assert.equal(out.mode, "path")
    assert.deepEqual(out.files.map((f: any) => f.path), ["a.py"])
  })
})

describe("scanner code/security/performance/style", () => {
  test("scanCode menangkap empty catch, promise ditelan, as any, debugger, console.log", () => {
    const findings = scanCode([
      cf("src/a.ts", ["try { f() } catch { }", "g().catch(() => {})", "const x = y as any", "debugger", "console.log('halo')", "// TODO: rapikan", ""].join("\n")),
    ])
    const types = findings.map((f) => f.type)
    for (const t of ["empty_catch", "swallowed_promise", "unsafe_cast", "debug_statement", "debug_leftover", "incomplete_marker"]) {
      assert.ok(types.includes(t), `${t} hilang dari ${JSON.stringify(types)}`)
    }
  })

  test("scanSecurity menangkap SQL concat, TLS off, pickle, weak crypto", () => {
    const findings = scanSecurity([
      cf("src/a.py", [
        'cur.execute("SELECT * FROM users WHERE id=" + uid)',
        "pickle.loads(data)",
        "import hashlib; hashlib.md5(pw)",
        "requests.get(url, verify=False)",
      ].join("\n")),
      cf("src/b.ts", 'const q = "SELECT * FROM t WHERE x=" + input'),
    ])
    const types = findings.map((f) => f.type)
    assert.ok(types.includes("sql_injection_risk"), JSON.stringify(findings))
    assert.ok(types.includes("unsafe_deserialization"))
    assert.ok(types.includes("weak_crypto"))
    assert.ok(types.includes("tls_verify_disabled"))
  })

  test("scanPerformance menangkap N+1 di loop, SELECT *, dan blocking call", () => {
    const findings = scanPerformance([
      cf("src/a.ts", [
        "for (const u of users) {",
        "  const posts = await db.query('SELECT * FROM posts WHERE user_id = ?', u.id)",
        "}",
        "const all = fs.readFileSync('/tmp/x')",
      ].join("\n")),
    ])
    const types = findings.map((f) => f.type)
    assert.ok(types.includes("n_plus_one_risk"), JSON.stringify(findings))
    assert.ok(types.includes("select_star"))
    assert.ok(types.includes("blocking_sync_call"))
  })

  test("scanNaming idiom Go: Pascal exported + camel unexported sah, snake ditandai", () => {
    const content = [
      "package x",
      "func AmbilData() {}",
      "func simpanData() {}",
      "func BacaFile() {}",
      "func tulis_file() {}",
      "",
    ].join("\n")
    const findings = scanNaming([cf("x.go", content)])
    const naming = findings.filter((f) => f.type === "naming_inconsistent")
    assert.equal(naming.length, 1, JSON.stringify(findings))
    assert.match(naming[0].message, /tulis_file/)
  })

  test("scanPerformance mengenali db.Query di loop Go", () => {
    const content = [
      "package x",
      "func f(db *sql.DB, ids []int) {",
      " for _, id := range ids {",
      '   rows, _ := db.Query("SELECT * FROM t WHERE id=?", id)',
      "   _ = rows",
      " }",
      "}",
    ].join("\n")
    const findings = scanPerformance([cf("x.go", content)])
    assert.ok(findings.some((f) => f.type === "n_plus_one_risk"), JSON.stringify(findings))
  })

  test("scanNaming menandai gaya nama minoritas pada Python", () => {
    const content = ["def ambil_data():", "def simpan_data():", "def hapus_data():", "def baca_file():", "def tulisFile():", ""].join("\n")
    const findings = scanNaming([cf("app.py", content)])
    assert.ok(findings.some((f) => f.type === "naming_inconsistent" && f.message.includes("tulisFile")), JSON.stringify(findings))
  })
})

describe("record temuan manual + variants", () => {
  test("record menyimpan temuan semantik, mendedupe, dan ikut ke gate report", async () => {
    const root = tempRoot()
    const { call } = await loadPlugin(root)
    const finding = { file: "main.go", line: 42, severity: "high", type: "logic_bug", message: "guard saldo terbalik: lolos saat saldo negatif" }
    const first = await call("reviewer_record", { findings: [finding] })
    assert.equal(first.ok, true, JSON.stringify(first))
    assert.equal(first.added, 1)
    const dup = await call("reviewer_record", { findings: [finding] })
    assert.equal(dup.added, 0)
    const bad = await call("reviewer_record", { findings: [{ file: "/abs/path.go", line: 1, severity: "high", type: "x", message: "pesan cukup" }] })
    assert.equal(bad.ok, false)

    const report = await call("reviewer_report", {})
    assert.equal(report.ok, true)
    assert.equal(report.gate, "fail")
    assert.ok(report.findings.some((f: any) => f.type === "logic_bug" && f.file === "main.go"))
  })

  test("variants membandingkan dua proyek dan allowlist menyembunyikan sisi premium", async () => {
    const root = tempRoot()
    const mk = (name: string, files: Record<string, string>) => {
      const dir = path.join(root, name)
      fs.mkdirSync(dir, { recursive: true })
      for (const [rel, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
        fs.writeFileSync(path.join(dir, rel), content)
      }
      return dir
    }
    mk("oss", {
      "go.mod": "module example.com/oss\n\ngo 1.22\n\nrequire example.com/liba v1.0.0\n",
      "main.go": "package main\nfunc Shared() {}\nfunc OssOnly() {}\n",
    })
    mk("premium", {
      "go.mod": "module example.com/prem\n\ngo 1.22\n\nrequire example.com/libb v2.0.0\n",
      "main.go": "package main\nfunc Shared() {}\nfunc PremiumOnly() {}\n",
      "premium/extra.go": "package premium\nfunc PremiumExtra() {}\n",
    })
    const { call } = await loadPlugin(root)
    const out = await call("reviewer_variants", { a: "oss", b: "premium" })
    assert.equal(out.ok, true, JSON.stringify(out))
    assert.deepEqual(out.only_in_a.functions.map((f: any) => f.name), ["OssOnly"])
    assert.deepEqual(out.only_in_b.functions.map((f: any) => f.name).sort(), ["PremiumExtra", "PremiumOnly"])
    assert.ok(out.only_in_b.files.includes("premium/extra.go"))
    assert.equal(out.shared_functions, 1)

    const allowed = await call("reviewer_variants", { a: "oss", b: "premium", allowBOnly: ["premium/*", "PremiumOnly", "PremiumExtra"] })
    assert.deepEqual(allowed.only_in_b.files, [])
    assert.deepEqual(allowed.only_in_b.functions, [])
  })
})

describe("report gate", () => {
  test("security high membuat gate fail; tanpa temuan tersimpan report menolak", async () => {
    const root = tempRoot()
    fs.writeFileSync(path.join(root, "a.py"), 'cur.execute("SELECT * FROM users WHERE id=" + uid)\n')
    const { call } = await loadPlugin(root)
    const before = await call("reviewer_report", {})
    assert.equal(before.ok, false)

    const sec = await call("reviewer_security", { files: ["a.py"] })
    assert.equal(sec.ok, true)
    const report = await call("reviewer_report", {})
    assert.equal(report.ok, true)
    assert.equal(report.gate, "fail")
    assert.ok(report.counts.high >= 1)
    assert.ok(report.findings.some((f: any) => f.type === "sql_injection_risk"))
  })

  test("style membaca aturan AGENTS.md dan menyimpan temuan", async () => {
    const root = tempRoot()
    fs.writeFileSync(path.join(root, "AGENTS.md"), "# Aturan\n- naming fungsi pakai snake_case untuk Python\n- komentar error pakai bahasa Indonesia\n")
    fs.writeFileSync(path.join(root, "app.py"), "def ambil_data():\n    pass\n\ndef simpan_data():\n    pass\n\ndef hapus_data():\n    pass\n\ndef baca_file():\n    pass\n\ndef tulisFile():\n    pass\n")
    const { call } = await loadPlugin(root)
    const out = await call("reviewer_style", { files: ["app.py"] })
    assert.equal(out.ok, true, JSON.stringify(out))
    assert.ok(out.rules.some((r: string) => r.includes("snake_case")))
    assert.ok(out.findings.length >= 1)
  })
})
