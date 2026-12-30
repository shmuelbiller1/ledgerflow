# F-5 — Add a fixed asset, then place it in service

## What a fixed asset is here

A fixed asset is one thing the business owns and uses for more than a year: a van, a lathe, a laptop. Its record lives in the existing `assets` collection. It keeps:

- **Name** and **kind** (for example Vehicle, Computer or Machine).
- **Cost**: what it cost, in the books' currency.
- **Bought on**: the day the business bought it.
- **In service on**: the day it was ready to use. This can be later than the day it was bought.
- **Life**: the useful life in years. It can be blank. A blank life means **no depreciation**, and the asset shows a note that says so. This is the safe default.
- **Method**: straight line only for a new asset. Older assets that already use declining balance keep working as before.
- **Salvage value**: what the asset is expected to be worth at the end of its life.
- **Asset account**: the balance-sheet account where its cost sits (for example Equipment).
- **Accumulated depreciation account**: the balance-sheet account where its used-up value adds up. The existing depreciation expense account is also kept.

The purchase itself is still recorded the usual way: a bill or a journal entry to the asset account. The asset record is the register entry; it does not post the purchase again.

## Adding an asset that is not yet in service

The Add asset form now creates a normal bought asset in the **not yet in service** state by default. Its cost is already in the asset account, but nothing depreciates while it waits. The list shows it as **Not yet in service** and offers **Place in service**.

Placing it in service:

- asks for the day it was ready to use (not in the future, and not before it was bought);
- saves that day as the in-service day;
- makes the asset active;
- posts no transfer entry, because the cost is already in the asset account;
- starts the depreciation clock from that day.

Construction in progress still works as before: costs are added while it is built, placing it in service moves the cost from the construction account to the asset account with one entry, and its old whole-month depreciation rule is unchanged.

## Depreciation for a month, and a part month

Depreciation uses whole calendar months and integer cents.

- A **full month** is a whole calendar month after the asset is in service. It takes the straight-line amount: `(cost − salvage) ÷ (life in years × 12)`, rounded to cents.
- A **part month** is the month the asset is placed in service. That month takes a share of the monthly amount: the days from the in-service day through the last day of the month, divided by the number of days in that month. For example, a 1,200.00 asset with a 12-month life has 100.00 a month; placed in service on 11 March, March has 21 of 31 days, so March takes `round(100.00 × 21 ÷ 31) = 67.74`.
- The life in months includes that first part month. The last month takes the rounding difference, so the total over the life is always exactly cost minus salvage.
- An asset with no life (blank or zero years) has no schedule and posts nothing.
- Nothing is posted automatically on the day of placement. The existing month-end run (`Post depreciation`, `period.depreciation`) posts one entry for the month, with one line per expense and accumulated account and the asset's share recorded on the entry. Running the same month again posts only what is still missing.

## When an asset is sold or thrown away

Selling or scrapping already works through the existing disposal entry. On the disposal date it posts any depreciation still due through that month, takes the cost out of the asset account and the accumulated depreciation out of its account, records any money received, and puts the difference (gain or loss) on the disposal account. The asset is marked disposed and leaves the active register. Throwing it away is the same with zero money received; the remaining book value becomes a loss. Undo still works while the date is open.

## Money choices, with safe defaults

These are written in `docs/FOR_YOU.md` for the owner:

1. **No life:** no depreciation, with a note. Safe default: blank life means never depreciate until the owner changes it.
2. **Part month:** days in service ÷ days in the month, first month counted in the life, last month takes the rounding difference. Safe default: round to the nearest cent.
3. **Sale against book value:** keep the existing disposal rule; money received minus the book value on that date is a gain or a loss. Safe default: any remaining book value on a scrap is a loss.

## Screens and wording

- **Fixed Asset Register:** kind, status, bought on, in service on, life (or no-life note), cost, depreciation and book value, with **Place in service** for waiting assets and **Details** for each asset.
- **Asset details:** one dialog for one asset, with its fields, accounts and depreciation history from the posted entries, plus the schedule.
- English and Hebrew wording is added (and Spanish, because Spanish is a menu language).
