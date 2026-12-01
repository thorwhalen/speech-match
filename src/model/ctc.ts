/**
 * CTC over a target phone sequence: the forward score (log-likelihood of all alignments) and the
 * best alignment (Viterbi), on a small state graph that allows what a plain label sequence cannot:
 * a slot that accepts any of several tokens (`u` or devoiced `U`), and an optional slot (a
 * word-boundary token, a vowel that may be devoiced away). A slot whose `tokens` is `'any'` accepts
 * any non-blank token, which is how a goodness-of-pronunciation denominator ("anything could be
 * here") is built. With one required token per slot this is the textbook CTC forward algorithm, and
 * with alternatives it is exact too (one state per alternative); the tests check both against
 * brute-force enumeration of paths. Two approximations, harmless where they are used (the scorer
 * reads best paths, and the forward value only as a log-likelihood for display): when optional slots
 * can spell the same phones two ways (two adjacent optional `a`), the forward sum counts both; and a
 * wildcard's state may run through several different tokens, so a wildcard is an upper bound, not a
 * probability.
 */

export interface Slot {
  /** Token ids accepted here, or `'any'` for any non-blank token. */
  tokens: readonly number[] | 'any';
  /** The path may skip this slot. */
  optional?: boolean;
}

const NEG = -Infinity;
const lse2 = (a: number, b: number) => (a === NEG ? b : b === NEG ? a : a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b)));

interface Graph {
  /** Per state: -1 blank, else the slot index. */
  slotOf: Int32Array;
  /** Per state: the token it emits (the blank for blank states), or -1 for a wildcard. */
  tokenOf: Int32Array;
  preds: Int32Array[];
  starts: number[];
  finals: number[];
}

/**
 * Blank states b_0..b_n (b_k before slot k, b_n after the last) and one state per alternative token
 * of each slot, so a path commits to one alternative per slot and the CTC rule (the same token twice
 * in a row needs a blank between) holds exactly. Skipping an optional slot links what is before it
 * to what is after it.
 */
function graphOf(slots: readonly Slot[], blank: number): Graph {
  const n = slots.length;
  const slotOf: number[] = [];
  const tokenOf: number[] = [];
  const blankState: number[] = [];
  const altStates: number[][] = [];
  const add = (slot: number, token: number) => (slotOf.push(slot), tokenOf.push(token), slotOf.length - 1);
  for (let k = 0; k <= n; k++) {
    blankState.push(add(-1, blank));
    if (k < n) {
      const t = slots[k]!.tokens;
      altStates.push(t === 'any' ? [add(k, -1)] : [...new Set(t)].map((tok) => add(k, tok)));
    }
  }
  const preds: number[][] = slotOf.map((_, s) => [s]);
  for (let k = 0; k <= n; k++) {
    if (k > 0) preds[blankState[k]!]!.push(...altStates[k - 1]!);
    if (k === n) break;
    for (const s of altStates[k]!) {
      const p = preds[s]!;
      p.push(blankState[k]!);
      for (let m = k - 1; m >= 0; m--) {
        // Straight from the previous slot, unless it is the same token (that would merge). A wildcard follows anything.
        for (const q of altStates[m]!) if (tokenOf[q] !== tokenOf[s] || tokenOf[s] === -1) p.push(q);
        if (!slots[m]!.optional) break;
        p.push(blankState[m]!); // slot m skipped: from the blank before it
      }
    }
  }
  const starts = [blankState[0]!];
  for (let k = 0; k < n; k++) {
    starts.push(...altStates[k]!);
    if (!slots[k]!.optional) break;
  }
  const finals = [blankState[n]!];
  for (let k = n - 1; k >= 0; k--) {
    finals.push(...altStates[k]!);
    if (!slots[k]!.optional) break;
    finals.push(blankState[k]!);
  }
  return { slotOf: Int32Array.from(slotOf), tokenOf: Int32Array.from(tokenOf), preds: preds.map((p) => Int32Array.from(p)), starts, finals };
}

/** Per frame: log P(any non-blank token) (`sum`), or the best non-blank token's log-probability (`max`). */
function anyNonBlank(logp: readonly Float32Array[], blank: number, max: boolean): Float64Array {
  return Float64Array.from(logp, (row) => {
    let m = NEG;
    for (let k = 0; k < row.length; k++) if (k !== blank && row[k]! > m) m = row[k]!;
    if (max) return m;
    let s = 0;
    for (let k = 0; k < row.length; k++) if (k !== blank) s += Math.exp(row[k]! - m);
    return m + Math.log(s);
  });
}

/** Emission log-score of a state at a frame. A wildcard scores all non-blank tokens summed (a likelihood) or the best one (a best path). */
function emissions(logp: readonly Float32Array[], g: Graph, blank: number, max: boolean): (t: number, state: number) => number {
  let anyCache: Float64Array | undefined;
  return (t, s) => {
    const tok = g.tokenOf[s]!;
    return tok >= 0 ? logp[t]![tok]! : (anyCache ??= anyNonBlank(logp, blank, max))[t]!;
  };
}

/** log P(slots | frames), summed over every alignment. -Infinity when no alignment fits (too few frames). */
export function ctcForward(logp: readonly Float32Array[], slots: readonly Slot[], blank: number): number {
  if (!logp.length) return slots.every((s) => s.optional) ? 0 : NEG;
  const g = graphOf(slots, blank);
  const emit = emissions(logp, g, blank, false);
  const S = g.slotOf.length;
  let alpha = new Float64Array(S).fill(NEG);
  for (const s of g.starts) alpha[s] = emit(0, s);
  for (let t = 1; t < logp.length; t++) {
    const next = new Float64Array(S).fill(NEG);
    for (let s = 0; s < S; s++) {
      let acc = NEG;
      for (const p of g.preds[s]!) acc = lse2(acc, alpha[p]!);
      if (acc !== NEG) next[s] = acc + emit(t, s);
    }
    alpha = next;
  }
  let total = NEG;
  for (const s of g.finals) total = lse2(total, alpha[s]!);
  return total;
}

export interface Alignment {
  /** Best-path log-probability. */
  score: number;
  /** Per slot: [first frame, last frame + 1), or null when the path skipped it. */
  spans: Array<[number, number] | null>;
}

/** The single best alignment (Viterbi); a wildcard scores as the best token at each frame. */
export function ctcAlign(logp: readonly Float32Array[], slots: readonly Slot[], blank: number): Alignment {
  const T = logp.length;
  const g = graphOf(slots, blank);
  const emit = emissions(logp, g, blank, true);
  const S = g.slotOf.length;
  const none = { score: NEG, spans: slots.map(() => null) };
  if (!T) return none;
  const back = Array.from({ length: T }, () => new Int32Array(S).fill(-1));
  let delta = new Float64Array(S).fill(NEG);
  for (const s of g.starts) delta[s] = emit(0, s);
  for (let t = 1; t < T; t++) {
    const next = new Float64Array(S).fill(NEG);
    for (let s = 0; s < S; s++) {
      let best = NEG;
      let arg = -1;
      for (const p of g.preds[s]!) if (delta[p]! > best) (best = delta[p]!), (arg = p);
      if (arg >= 0) (next[s] = best + emit(t, s)), (back[t]![s] = arg);
    }
    delta = next;
  }
  let end = -1;
  for (const s of g.finals) if (end < 0 || delta[s]! > delta[end]!) end = s;
  if (end < 0 || delta[end] === NEG) return none;
  const spans: Array<[number, number] | null> = slots.map(() => null);
  let s = end;
  for (let t = T - 1; t >= 0; t--) {
    const k = g.slotOf[s]!;
    if (k >= 0) spans[k] = spans[k] ? [t, spans[k]![1]] : [t, t + 1];
    s = back[t]![s]!;
  }
  return { score: delta[end]!, spans };
}

/** Best-path tokens with repeats merged and blanks dropped. */
export function greedyDecode(logp: readonly Float32Array[], blank: number): number[] {
  const out: number[] = [];
  let prev = -1;
  for (const row of logp) {
    let b = 0;
    for (let k = 1; k < row.length; k++) if (row[k]! > row[b]!) b = k;
    if (b !== prev && b !== blank) out.push(b);
    prev = b;
  }
  return out;
}
