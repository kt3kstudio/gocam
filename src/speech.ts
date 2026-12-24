import { type Game, moveColor } from "./go/game.ts"
import { BLACK } from "./go/rules.ts"
import { settings } from "./store.ts"

/** Human readable coordinates such as "16の4", counted from the top-left */
export function pointName(sgf: string): string {
  if (sgf === "") return "パス"
  return `${sgf.charCodeAt(0) - 96}の${sgf.charCodeAt(1) - 96}`
}

export function moveName(game: Game, index: number): string {
  const color = moveColor(game, index) === BLACK ? "黒" : "白"
  return `${color} ${pointName(game.moves[index])}`
}

/**
 * Speaks the text. Browsers only allow this after it was once called in
 * response to a user action.
 */
export function speak(text: string) {
  const synth = globalThis.speechSynthesis
  if (!synth || !settings.voice) return
  const u = new SpeechSynthesisUtterance(text)
  u.lang = "ja-JP"
  u.rate = 1.1
  const voice = synth.getVoices().find((v) => v.lang.startsWith("ja"))
  if (voice) u.voice = voice
  synth.speak(u)
}

export function stopSpeaking() {
  globalThis.speechSynthesis?.cancel()
}
