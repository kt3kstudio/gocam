const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}

/** Escapes text for use in HTML. Names come from other people. */
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c])

export function playersHtml(g: { black: string; white: string }): string {
  return `<span aria-hidden="true">●</span> ${esc(g.black || "黒")}` +
    ` <span class="text-muted-foreground">対</span> ` +
    `<span aria-hidden="true">○</span> ${esc(g.white || "白")}`
}

export function resultText(result: string): string {
  if (result === "0") return "持碁"
  const m = result.match(/^([BW])\+(.*)$/)
  if (!m) return ""
  const winner = m[1] === "B" ? "黒" : "白"
  if (m[2] === "R") return `${winner}中押し勝ち`
  if (m[2] === "T") return `${winner}時間切れ勝ち`
  return m[2] ? `${winner}${m[2]}目勝ち` : `${winner}勝ち`
}

/** The switch for sending pictures. People see it before each recording. */
export const shareImagesField = (id: string) => `
  <div class="field">
    <label class="label"><input type="checkbox" role="switch" class="input" id="${id}">読み取りの改善のため、盤の写真を送る</label>
    <p>記録中にときどき送ります。盤とそのすぐ周り以外は塗りつぶします。開発者が確認し、公開のテストデータに使うことがあります。オフでも、記録や観戦は同じように使えます。</p>
  </div>`

export async function share(title: string, url: string): Promise<string> {
  if (navigator.share) {
    try {
      await navigator.share({ title, url })
      return ""
    } catch (e) {
      if ((e as Error).name === "AbortError") return ""
    }
  }
  try {
    await navigator.clipboard.writeText(url)
    return "観戦用のリンクをコピーしました"
  } catch {
    return url
  }
}
