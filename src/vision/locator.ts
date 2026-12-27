import { EMPTY } from "../go/rules.ts"
import { type Alignment, Classifier, UNKNOWN } from "./classify.ts"
import { detectBoard, refineCorners } from "./detect.ts"
import type { Corners, Frame } from "./geometry.ts"

/** The first and the longest pause between searches for a lost board */
const SEARCH_MS = 400
const MAX_SEARCH_MS = 2500
/** Interval of following slow movements, which do not disturb the reading */
const FOLLOW_MS = 5000
/** Points which may differ from the record at a new position, e.g. new moves */
const MAX_DIFFERENT = 3
/** The same after a long search, when many moves may have been missed */
const MAX_DIFFERENT_LATE = 8
const LATE_MS = 5000

/**
 * Keeps track of where the board is in the image. If the camera or the board
 * is moved, it finds the board again, and makes sure that it is the same grid
 * in the same orientation by means of the recorded stones.
 */
export class Locator {
  classifier: Classifier
  /** Since when the board is not where it was, or undefined */
  lostSince: number | undefined
  #expected: Alignment | undefined
  #nextSearch = 0
  #pause = SEARCH_MS
  #lastFollow: number | undefined

  constructor(
    public corners: Corners,
    readonly size: number,
    /** Whether the lines of the board are light, if this is known */
    readonly light?: boolean,
    readonly width = 0,
    readonly height = 0,
  ) {
    this.classifier = new Classifier(corners, size, width, height)
  }

  /**
   * Must be called for each frame. Returns whether the frame can be read.
   * @param stones The recorded stones
   */
  update(frame: Frame, stones: Uint8Array, now: number): boolean {
    this.#expected ??= this.classifier.align(frame)
    this.#lastFollow ??= now
    if (this.lostSince === undefined) {
      if (this.#isAligned(this.classifier, frame)) {
        if (now - this.#lastFollow > FOLLOW_MS) this.#follow(frame, now)
        return true
      }
      this.lostSince = now
      this.#nextSearch = now
      this.#pause = SEARCH_MS
    }
    if (now < this.#nextSearch) return false
    // Searching takes long, so do it less often if it is in vain
    this.#nextSearch = now + this.#pause
    this.#pause = Math.min(MAX_SEARCH_MS, this.#pause * 1.5)
    const isLate = now - this.lostSince > LATE_MS
    const found = this.#search(
      frame,
      stones,
      isLate ? MAX_DIFFERENT_LATE : MAX_DIFFERENT,
    )
    // The grid is right, although the stones are not: let the user decide
    if (!found && !(isLate && this.#isAligned(this.classifier, frame))) {
      return false
    }
    this.lostSince = undefined
    this.#lastFollow = now
    return true
  }

  /**
   * Looks for a better position although the grid fits, since the stones
   * do not. Returns whether there is one.
   */
  reconsider(frame: Frame, stones: Uint8Array): boolean {
    const before = this.classifier
    return this.#search(frame, stones, MAX_DIFFERENT) &&
      this.classifier !== before
  }

  #isAligned(c: Classifier, frame: Frame): boolean {
    const { inside, outside } = this.#expected!
    // The lines are too faint to tell anything
    if (inside < .35) return true
    const a = c.align(frame)
    return a.inside > inside * .7 && a.outside < outside + .35
  }

  #search(frame: Frame, stones: Uint8Array, limit: number): boolean {
    // Most often only a hand was over the board
    if (
      this.#isAligned(this.classifier, frame) &&
      this.#differences(this.classifier, frame, stones) <= limit
    ) return true

    const { size, light } = this
    const near = refineCorners(frame, this.corners, size, 8, light)
    const found = detectBoard(frame, [size])
    // Small movements keep the order of the corners
    const candidates = [
      near.corners,
      ...found
        ? [0, 1, 2, 3].map((n) =>
          found.corners.map((_, i) => found.corners[(i + n) % 4]) as Corners
        )
        : [],
    ]
    const score = Math.max(near.score, found?.score ?? 0)
    const best = candidates.flatMap((corners, i) => {
      if ((i === 0 ? near.score : found!.score) < score * .9) return []
      const classifier = this.#classifier(corners)
      if (!this.#isAligned(classifier, frame)) return []
      const differences = this.#differences(classifier, frame, stones)
      if (differences > limit) return []
      const spacing = Math.hypot(
        corners[0].x - corners[1].x,
        corners[0].y - corners[1].y,
      ) / (size - 1)
      const distance = corners.reduce((sum, p, i) =>
        sum + Math.hypot(p.x - this.corners[i].x, p.y - this.corners[i].y), 0) /
        4 / spacing
      // Without stones the orientation is that which is the least different
      const cost = differences + distance -
        (i === 0 ? near.score : found!.score) / score * 5
      return [{ corners, classifier, cost }]
    }).sort((a, b) => a.cost - b.cost)[0]
    if (!best) return false
    this.#accept(best.corners, best.classifier)
    return true
  }

  #classifier(corners: Corners) {
    return new Classifier(corners, this.size, this.width, this.height)
  }

  #accept(corners: Corners, classifier: Classifier) {
    this.corners = corners
    this.classifier = classifier
  }

  /** The number of points which contradict the record, or infinity */
  #differences(c: Classifier, frame: Frame, stones: Uint8Array): number {
    const seen = c.classify(frame)
    let known = 0, different = 0, stonesKnown = 0, stonesSeen = 0
    seen.forEach((v, p) => {
      if (v >= UNKNOWN) return
      known++
      if (v !== stones[p]) different++
      if (stones[p] === EMPTY) return
      stonesKnown++
      if (v === stones[p]) stonesSeen++
    })
    // Too much is hidden, or the stones are elsewhere
    if (known < seen.length * .6 || stonesSeen < stonesKnown * .7) {
      return Infinity
    }
    return different
  }

  #follow(frame: Frame, now: number) {
    this.#lastFollow = now
    const { corners } = refineCorners(
      frame,
      this.corners,
      this.size,
      3,
      this.light,
    )
    const moved = Math.max(
      ...corners.map((p, i) =>
        Math.hypot(p.x - this.corners[i].x, p.y - this.corners[i].y)
      ),
    )
    if (moved < .7 || moved > 8) return
    this.#accept(corners, this.#classifier(corners))
  }
}
