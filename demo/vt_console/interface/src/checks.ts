// What each check of the detector does, written two ways: plain words first, then the exact technical description.
// Everything here follows the detector code (detector/ensemble_detector.py, detector/card_regression_detector.py, demo/proxima_pay/server.py).
// The measured numbers and the limits are not written here: the page reads them from the model files and the saved notebook.
export type CheckInfo = {
  id: string; name: string; kind: "ML MODEL" | "RULE"
  short: string      // one line: what it asks
  how: string[]      // plain words
  weak: string       // what it cannot see
  needs?: string
  tech: string[]     // the exact method
  limitKey?: "pair_rf_model" | "window_rf_model" | "sd_rule_ms"
  notebookRow?: string
}

export const CHECKS: CheckInfo[] = [
  {
    id: "card_rule", name: "Per-card regression-residual", kind: "RULE",
    short: "Does this tap fit what we know about this card from earlier recordings?",
    how: [
      "For each enrolled card, earlier recordings show a steady pattern between how fast it answers PPSE and the time between its PPSE and AID answers.",
      "A relay adds time to both answers, so the PPSE time goes up while the gap between the two stays about the same. That moves the tap off the card's pattern.",
      "If the tap is too far off the pattern, it fires. Because the reference is the card's history and not this tap, it still works when the relay was on from the start.",
    ],
    weak: "It only works for cards with recorded history; for a new card it steps aside and the other checks decide.",
    needs: "A card with history: card_1 to card_5 here. card_6 was marked as not protected when the parameters were frozen, so it is treated like a new card.",
    tech: [
      "gap = AID − PPSE for each pair; the window gap is the median of the 10 window gaps.",
      "If the window gap is below the card's recorded range, it fires. If it is above the range, it cannot judge (see Verify PIN).",
      "Inside the range: expected PPSE = slope × gap + intercept (fitted per card on earlier sessions). Residual = (window PPSE median − expected PPSE) ÷ the line's spread. It fires when the residual is above the card's frozen limit.",
      "Not run in fast mode: its parameters were frozen for taps of 30 + 10 pairs. Its parameters are frozen and checked by hash before use.",
    ],
  },
  {
    id: "pair_rf", name: "Pair-level random forest model", kind: "ML MODEL", limitKey: "pair_rf_model", notebookRow: "Pair-level RF model",
    short: "Does each single pair look like a relayed one?",
    how: [
      "A random forest is a set of many small decision trees that vote. This one was trained on recorded genuine and relayed taps.",
      "It looks at each of the last 10 pairs on its own, compared with the first 30, and gives each a score from 0 (normal) to 1 (relay).",
      "The 10 scores are averaged. If the average is above its limit, it fires.",
    ],
    weak: "On its own it caught about half of the relayed windows in the notebook. It is kept as one part of the combination; its own share of the combined result was not measured separately.",
    tech: [
      "Six numbers per pair: the difference from the baseline median for PPSE, AID and gap (ms), and the same three divided by the baseline noise.",
      "Score = mean of the forest's relay probability over the 10 window pairs. Fires when the score is above the limit below.",
      "Trained leave-one-card-out; the limit is 99.5 % of the other cards' genuine windows.",
    ],
  },
  {
    id: "window_rf", name: "Window-level random forest model", kind: "ML MODEL", limitKey: "window_rf_model", notebookRow: "Window-level RF model",
    short: "Do the last 10 pairs, taken together, look like a relay?",
    how: [
      "Also a random forest, but it looks at the whole group of 10 pairs at once.",
      "Besides how much slower the answers are, it sees how much they jump around. A relay over a network usually adds a delay that changes from one command to the next.",
      "It gives one score from 0 to 1. If the score is above its limit, it fires.",
    ],
    weak: "Its limit is set by the noisiest genuine taps (mostly card_3 at 23 mm), so a card with very uneven timing raises more false alarms.",
    tech: [
      "15 numbers per window: the median of the six pair numbers, plus the standard deviation, the standard deviation ÷ baseline noise, and the range (largest − smallest) of PPSE, AID and gap.",
      "Fires when the forest's relay probability is above the limit below.",
      "Trained leave-one-card-out; the limit is 99.5 % of the other cards' genuine windows.",
    ],
  },
  {
    id: "sd_rule", name: "Standard-deviation rule", kind: "RULE", limitKey: "sd_rule_ms", notebookRow: "Standard-deviation rule",
    short: "Do the answer times jump around more than a card normally does?",
    how: [
      "It measures how spread out the 10 PPSE answer times are.",
      "A card on the reader answers in a steady rhythm. A relay over a network adds a delay that changes each time, so the answers spread out.",
      "If the spread is above its limit, it fires. Nothing is trained.",
    ],
    weak: "On its own it catches few relays. Its value is in the combination: it adds the uneven relays that the forests miss.",
    tech: [
      "Standard deviation of the 10 PPSE times of the window, in ms. Fires when it is above the limit below.",
      "The limit is 99.5 % of the genuine windows of the other cards, like the forests.",
    ],
  },
]

export const checkIdOf = (name: string) => CHECKS.find((c) => c.name === name)?.id
