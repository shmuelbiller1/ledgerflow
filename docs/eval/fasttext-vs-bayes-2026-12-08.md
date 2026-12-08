# fastText vs the current category classifier (8 Dec 2026)

**Question:** would fastText (facebookresearch/fastText) categorise bank lines better than the app's
`BayesianClassifier` (`src/lib/algorithmInternals/classification.ts`)?

**Answer: no, not on the data we have.** With settings chosen only from the training months, fastText gets
**88.0% ± 1.0%** of the test months right against **92.5%** for the current classifier. It is worse on typos
(79.5% against 90.6%), it never says "not sure", and its confidence numbers are much less trustworthy (calibration
error 0.18 against 0.02). Keep the current classifier. Look again when the labelled set is several times larger.

## How fastText works (what was ported)

fastText's supervised mode (Joulin et al. 2016, "Bag of Tricks for Efficient Text Classification"; subwords from
Bojanowski et al. 2017) is a linear model with a small hidden layer:

1. **Inputs.** Each line becomes a list of rows in one big table:
   - every known word;
   - the word's character n-grams (`minn`..`maxn` letters, with `<` and `>` marking the word's ends, so
     `<amaz`, `zon>` and so on);
   - pairs of neighbouring words (`wordNgrams`).

   N-grams are not stored by name. They are hashed (32-bit FNV-1a) into a fixed number of `bucket` rows, so
   unseen n-grams still land somewhere.
2. **Hidden layer.** The average of those rows, a vector of `dim` numbers.
3. **Output.** One score per category from a second table, turned into probabilities by softmax. The other
   option is hierarchical softmax: a Huffman tree over the categories, so each step only touches about
   log₂(categories) rows.
4. **Training.** Plain stochastic gradient descent, one line at a time. The learning rate falls in a straight line
   to zero over all epochs. The gradient for the hidden layer is divided by the number of inputs and added to every
   input row.

The port is about 300 lines of TypeScript with no dependencies. It follows the reference C++ (`dictionary.cc`,
`model.cc`, `loss.cc`), including the hash, the word-pair hash (`h × 116049371 + next`), the boundary rules for
n-grams, the Huffman tree, and how the gradient is normalised. Left out, because they only matter at a much larger
scale: threads, quantisation, negative sampling, and pretrained vectors.

Lines go through the same text clean-up as the rest of the app (`normalizeSearchText`) and are split into words
on anything that isn't a letter or digit, so Hebrew and mixed lines are handled the same way for both models.

## Data and method

- **Data:** the D-31 categorisation fixture, `scripts/eval/fixtures/categorisation.json`: 131 labelled bank lines
  (English, Hebrew and mixed) in 10 categories.
- **Time split:** the existing evaluation split, train before 2026-04-01 (91 lines), test after (40 lines).
- **Scoring:** both models are scored by `scorePredictions` (`src/lib/evalMetrics.ts`), the same scorer the D-31
  report uses.
- **Choosing fastText's settings:** the settings were picked by 5-fold cross-validation **on the 91 training lines
  only**. The grid was dim 16/32, epochs 25/50/100, learning rate 0.2/0.5/1.0, and subwords on (2–4 letters) or
  off. The pick was dim 32, 25 epochs, learning rate 0.5, word pairs on, subwords off. The current classifier was
  not tuned for this run either.
- **Seeds:** fastText's result depends on its random start, so it was run with 5 seeds.
- **The test set is small:** with 40 test lines, one line is 2.5 points. Differences under about 5 points are
  within noise.

### Column meanings

| Column | Meaning |
| --- | --- |
| Answered | The share of lines the model gave an answer for instead of "not sure". fastText always answers. |
| Accuracy | The share of all lines it got right. A "not sure" counts as wrong. |
| Top-1 if forced | The share right when the model must pick (its best guess, even when it would have abstained). |
| Top-2 | The share where the right category is one of its two best guesses. |
| P@x% | Precision on the x% of lines it is most confident about. |
| ECE | Calibration error: how far its stated confidence is from how often it is actually right. Lower is better. |

## 1. Time split (91 training lines, 40 test lines)

| Model | Answered | Accuracy | Top-1 if forced | Top-2 | P@25% | P@50% | P@80% | P@100% | ECE | Train ms | µs / line |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Current classifier** | 95.0% | **92.5%** | **92.5%** | **95.0%** | 100.0% | **100.0%** | **100.0%** | — | **0.019** | 4.8 | 54 |
| fastText seed 1 | 100.0% | 87.5% | 87.5% | 90.0% | 100.0% | 95.0% | 96.9% | 87.5% | 0.183 | 53.3 | 11 |
| fastText seed 2 | 100.0% | 87.5% | 87.5% | 90.0% | 100.0% | 95.0% | 96.9% | 87.5% | 0.184 | 36.8 | 10 |
| fastText seed 3 | 100.0% | 90.0% | 90.0% | 95.0% | 100.0% | 95.0% | 96.9% | 90.0% | 0.188 | 48.6 | 11 |
| fastText seed 4 | 100.0% | 87.5% | 87.5% | 92.5% | 100.0% | 95.0% | 96.9% | 87.5% | 0.185 | 45.7 | 10 |
| fastText seed 5 | 100.0% | 87.5% | 87.5% | 95.0% | 100.0% | 95.0% | 96.9% | 87.5% | 0.188 | 37.0 | 11 |
| fastText, hierarchical softmax | 100.0% | 87.5% | 87.5% | 92.5% | 100.0% | 95.0% | 96.9% | 87.5% | 0.259 | 63.2 | 58 |

fastText over 5 seeds: 88.0% ± 1.0%.

By language (top-1 if forced):

| Language | Current classifier | fastText |
| --- | ---: | ---: |
| English | 14/16 | 13/16 |
| Hebrew | 13/14 | 12/14 |
| Mixed | 10/10 | 10/10 |

Hierarchical softmax gives the same answers but worse confidence numbers. With 10 categories it saves nothing.

## 2. Leave-one-out over all 131 lines

Each line is predicted by a model trained on the other 130. This ignores time order, so it is more optimistic than
the time split, but it uses every line.

| Model | Top-1 if forced | Answered | Precision when answering |
| --- | ---: | ---: | ---: |
| Current classifier | 80.9% | 94.7% | **85.5%** |
| fastText (3 seeds) | **82.7% ± 0.7%** | 100.0% | 82.7% |

When both must answer every line, fastText is about 2 points ahead, which is about 2 lines out of 131. When the
current classifier may say "not sure" (the app's real behaviour), the answers it does give are right more often.

## 3. Typos and bank noise (160 lines, made by changing the test lines)

These lines are made up, not real bank lines. Each of the 40 test lines was changed four ways:

- one letter dropped;
- two letters swapped;
- two words run together;
- a store number and `POS` added.

| Model | Answered | Accuracy | Top-1 if forced | Top-2 | P@50% | P@80% | ECE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Current classifier** | 93.1% | **89.4%** | **90.6%** | **93.1%** | **100.0%** | **98.4%** | **0.045** |
| fastText (settings above) | 95.0% | 78.8% | 78.8% | 81.3% | 98.8% | 96.9% | 0.271 |

fastText over 5 seeds: 79.5% ± 0.5%.

The current classifier already handles typos with its character trigrams (`c3_`). The fastText settings chosen
from the training months have no subwords, so they have nothing to fall back on for a misspelled word.

## The subword result, and why it doesn't count

fastText is supposed to handle typos through subwords. So its subword settings were also run directly on the test
lines (5 seeds each):

| Subwords | Epochs | Test lines (clean) | Typo lines |
| --- | ---: | ---: | ---: |
| off | 25 | 88.0% | 79.5% |
| 2–4 letters | 50 | 92.0% | 91.3% |
| 3–5 letters | 50 | 93.5% | 91.6% |
| 3–6 letters | 50 | 96.0% | 91.8% |

3–6 letter subwords with 50 epochs beat the current classifier on both: 96.0% against 92.5%, and 91.8% against
90.6%. **That number is not a fair result.** It was found by looking at the test lines. Repeated 5-fold
cross-validation on the training months alone (5 shuffles) ranks the same settings far below "no subwords", and
below the current classifier too:

| Model on training-month cross-validation | Top-1 |
| --- | ---: |
| Current classifier | 54.1% |
| fastText, no subwords, 25–100 epochs | 57.1–57.8% |
| fastText, 3–6 letters, 100 epochs | 54.5% |
| fastText, 3–6 letters, 50 epochs | 45.3% |
| fastText, 2–4 letters, 25 epochs | 32.3% |

The cross-validation figures are low because each fold trains on about 73 lines, and many categories only appear
a handful of times.

What this means: subwords give each line hundreds of input rows to learn, and with 70 to 90 lines the model is
very sensitive to the epoch count. Nobody could have chosen the winning setting without peeking at the test months.
This is the same overfitting-to-the-test-set trap that `docs/eval` reports are meant to avoid, so the 96% is
reported here only as a sign of what fastText might do with more data.

## Speed and size

| | Current classifier | fastText |
| --- | --- | --- |
| Training on 91 lines | about 5 ms | 35–65 ms |
| Prediction | about 54 µs per line | about 10 µs per line |
| Model size | a few KB of word counts | 8.4 MB of float32 (65,536 hash rows × 32), regardless of how little was learnt |

Speed doesn't matter at this scale. The size does: 8 MB per workspace model would be far too large to ship to the
browser, so fastText would at least need a much smaller `bucket` (more hash collisions) or quantisation.

## Conclusions

1. **Keep `BayesianClassifier`.**
   - On honest settings it wins on the test months: 92.5% against 88.0%.
   - It wins on typos: 90.6% against 79.5%.
   - It has an abstain rule the app relies on ("not sure" goes to the review queue), which fastText lacks.
   - Its confidence numbers are about 10× better calibrated.
2. **fastText's strengths need data we don't have yet.** It was built for hundreds of thousands of labelled lines.
   On 91 it can't learn its embedding tables reliably, and choosing its settings is a guess.
3. **Re-run when the labelled set grows.** A trigger could be about 1,000 labelled lines (for example from
   accepted review-queue answers), or a category set much larger than 10, where hierarchical softmax starts to save
   time. The subword result above suggests it could then be competitive on typos.
4. **Nothing to copy into the current classifier right now.** Its two main ideas are already there in simpler form:
   - fastText's word pairs ≈ the classifier's bigrams (×1.65);
   - fastText's character n-grams ≈ the classifier's `c3_` trigrams.

   The one untested idea is variable-length character n-grams (3–6 instead of only 3). That is a cheap experiment
   on the current classifier, and should be run with the same rule of choosing settings on the training months only.

## Reproducing

The port (`fastText.ts`) and the benchmark (`bench.ts`, `sub.ts`, `cv.ts`) were run from a scratch folder against
main at f77b71bbd:

```bash
npx tsx bench.ts /path/to/ledgerflow
```

The full run takes about 30 s. If they are worth keeping, they belong in `scripts/eval/fasttext/` through a pull
request (code, so not straight to main).
