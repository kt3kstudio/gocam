// Builds the PWA into dist/. With --dev it also serves and rebuilds it.
//
// GOCAM_API_URL: the URL of the Cloudflare Worker

const REPOSITORY = "https://github.com/kt3kstudio/gocam"

const dev = Deno.args.includes("--dev")

async function run(...args: string[]) {
  const { success } = await new Deno.Command(Deno.execPath(), { args }).spawn()
    .status
  if (!success) throw new Error(`Failed: deno ${args.join(" ")}`)
}

/** Links to the commit which is being built. Empty outside of a repository. */
async function versionHtml(): Promise<string> {
  try {
    const { success, stdout } = await new Deno.Command("git", {
      args: ["log", "-1", "--format=%H %cd", "--date=format-local:%Y-%m-%d"],
      env: { TZ: "Asia/Tokyo" },
      stderr: "null",
    }).output()
    const [hash, date] = new TextDecoder().decode(stdout).trim().split(" ")
    if (!success || !date) return ""
    return `<a class="hover:underline" href="${REPOSITORY}/commit/${hash}">` +
      `${hash.slice(0, 7)}</a> <time>${date}</time>`
  } catch {
    return ""
  }
}

async function build() {
  await Deno.mkdir("dist", { recursive: true })
  const minify = dev ? [] : ["--minify"]
  const bundle = (name: string) =>
    run(
      "bundle",
      "--platform=browser",
      ...minify,
      "-o",
      `dist/${name}.js`,
      `src/${name}.ts`,
    )
  await Promise.all([
    bundle("main"),
    bundle("sw"),
    bundle("analyzer"),
    run(
      "run",
      "-A",
      "@tailwindcss/cli",
      "-i",
      "src/style.css",
      "-o",
      "dist/style.css",
      ...minify,
    ),
  ])
  for await (const { name } of Deno.readDir("static")) {
    await Deno.copyFile(`static/${name}`, `dist/${name}`)
  }
  const api = Deno.env.get("GOCAM_API_URL") ??
    (dev ? "http://localhost:8787" : "")
  if (api && !/^https?:\/\/[^\s"<>]+$/.test(api)) {
    throw new Error(`GOCAM_API_URL is not a URL: ${api}`)
  }
  if (!api) console.warn("GOCAM_API_URL is not set: sync will be disabled")
  const html = await Deno.readTextFile("dist/index.html")
  const meta = '<meta name="gocam-api" content="'
  if (!html.includes(meta)) throw new Error("The API meta tag is missing")
  await Deno.writeTextFile(
    "dist/index.html",
    html.replace(meta, meta + api)
      .replace("<!-- version -->", await versionHtml()),
  )
}

await build()

if (dev) {
  const { serveDir } = await import("@std/http/file-server")
  Deno.serve({ port: 8000 }, (req) => serveDir(req, { fsRoot: "dist" }))
  let timer: number | undefined
  for await (const _ of Deno.watchFs(["src", "static"])) {
    clearTimeout(timer)
    timer = setTimeout(() => build().catch((e) => console.error(e)), 200)
  }
}
