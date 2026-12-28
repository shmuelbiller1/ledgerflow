# First-page pictures — draft for the owner's second yes

These 16 PNGs are **mockups only** of a proposed first page. The app is unchanged: no component, screen, route, test fixture or runtime library is added, and the building starts only after the owner's second yes. The branch holds only these pictures and this file.

Every picture is shown at **1280 px wide** (computer) and **390 px wide** (phone), in **English** and **Hebrew** (right to left). All pictures use a made-up sample book on the same fixed sample day, **Monday 30 November 2026**. No real data is used.

The pictures are rendered from a throwaway HTML file outside the branch. They are not screenshots of the running app.

## Sample books and figures

| Scene | Made-up sample book | Figures in the pictures |
| --- | --- | --- |
| Five shops, busy day (ideas A and B) | `fiveShopsBooks` (`fiveShops.ts`), 230 entries, five shops, two unpaid Oakview Contractors bills, one shared March electricity bill split 60% Alder / 40% Cedar | Sales $134,750; costs $9,750; profit $125,000; unpaid contractor bills $2,180 (2 bills, both overdue: $1,480 due 20 May 2025 and $700 due 8 October 2025). Same months of 2025: sales $134,750; costs $15,430; profit $119,320. Last year had $5,680 repairs; this year has none. The $420 shared bill is split $252 Alder / $168 Cedar. |
| Building company, empty day | `secondBusiness` in `fiveShops.ts`: Project Alpha and Project Beta | Money in $54,450; project costs $19,057.50; profit $35,392.50; 2 active projects. Alpha: $35,200 in, $12,320 costs. Beta: $19,250 in, $6,737.50 costs. Same months of 2025 are the same. |
| Accountant, busy day (idea B) | `buildGuestSampleBook('complex')`: 5,210 transactions, 3 clients, 3 suppliers, USD and EUR | Income $454,147.00; costs $197,739.02; profit $256,407.98; open client invoices $2,400.00 (Dune Client $900 left of $1,800, Elm Client $1,500). Same months of 2025: income $459,357.58; costs $200,414.96; profit $258,942.62. Bills to pay: $1,450 (Dune Supplier $700 left of $1,200, Elm Supplier $750). |

Notes:

- The simple sample book is not pictured. The requested scenes use the five-shops book, the building project data, and the complex book. The complex book has three named clients and three named suppliers; the "Accountant" pictures do not invent more clients.
- The building project data has no invoices or bills, so the building pictures show **nothing about invoices or bills**. Warnings are not hidden: the accountant pictures show the open bills and the Euro rate check; the shops pictures show the overdue bills and the electricity-split question.
- Figures are sums from the made-up sample books at 30 November 2026. The comparison with **the same months of 2025** is a fair-comparison proposal derived from the same sample books. The current reports may not yet offer this same-period comparison; these pictures do not promise a new report or a figure the reports do not give.
- The accountant figures include Euro entries at **1 EUR = 1.10 USD** (the rate in the sample book). That rate is shown in the pictures, as the two-currency rule requires.

## How every picture answers the seven points

| Point | Answer in the pictures |
| --- | --- |
| 1. Next step first, with its button | The first block inside the page is **Next step** (idea A, green) or **Do this first** (idea B, amber), with its main button. |
| 2. Fewer bars above the page | One slim header only. Help is an icon in that header, not a separate bar. No second, third or fourth bar. On the phone the header labels become icons. |
| 3. No duplicated name, search, help, menu or "New" | The books name appears once in the header; search once, help once, menu once. There is no "New" button and no page title repeating the name. "Add project cost" / "Record sale" / "New invoice" appear once each, never beside a second "Add Entry". |
| 4. Plain shop-owner words | The pictures say **Sales, Costs, Profit, Money in, Project costs, Unpaid contractor bills, Open client invoices, Electricity, Euro rate, Bills to pay**. They do not use "Liquid Cash & Bank Funds", "Sparklines", "Double-Entry Balanced" or "Past payments are not reconstructed". |
| 5. "Views" with "Default" badges lower down or in Settings | No Views toolbar or Default badges above the page. There is one quiet **Views & settings** link at the bottom of every picture. |
| 6. Quick buttons for daily actions | A row of four buttons chosen for the business: shops — Record sale, Enter bill, Money received, Upload receipt; building — Add project cost, Enter bill, Money received, Upload receipt; accountant — New invoice, Record bill, Money received, Match bank. |
| 7. Four main figures at once, no advertising | Four figures are visible together in every picture (four cards on computer, a 2×2 grid on phone). There is no advertising, upgrade banner or sample offer. |

The ten-second test: in each picture the tester can see the next step and the four figures at the top, and can say what the business stands at and what needs the owner.

---

## Set 1 — Five shops, busy day, idea A ("one clear next step")

Why this idea: a shop owner with a busy day sees one named bill as the first action, then two separate cards for the other things that need them, then four separate figure cards. The bill in **Next step** is not repeated in **Needs you**. This is the warmer, card-based version.

- **`shops-busy-a-en-1280.png`** — Computer, English, 1280 wide. Shows the green **Next step** card: "Pay Oakview Contractors $1,480" with **Pay bill** and **Open bill**; **Needs you (2)** as two separate cards (the $700 part-paid Oakview bill and the March electricity-split question; the next-step bill is not repeated); **How you stand** as four separate figure cards; **Quick actions** as one card with four buttons; **What was done** as a list with Open and, where allowed, Undo. Why: the single most urgent action is first, and a busy owner can scan each card on its own. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`shops-busy-a-en-390.png`** — Phone, English, 390 wide. The same page stacked for a phone: next-step buttons full width; needs cards stack their buttons; figures in a 2×2 grid; quick buttons in a 2×2 grid; activity rows keep the amount and action buttons readable. Why: the same first answer and four figures fit a phone without horizontal scrolling. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`shops-busy-a-he-1280.png`** — Computer, Hebrew, 1280 wide, right to left. The same idea A page with Hebrew labels and right-to-left cards, buttons and figures. Why: Hebrew readers get the same order of attention — next step first, then what needs them, then how they stand. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`shops-busy-a-he-390.png`** — Phone, Hebrew, 390 wide, right to left. The same phone layout mirrored, with the header name, icons, amounts and dates in their right-to-left places. Why: checks that the phone version still reads correctly in Hebrew and that the four figures remain visible together. **Answers points 1, 2, 3, 4, 5, 6 and 7.**

## Set 2 — Five shops, busy day, idea B ("sort the list, then act")

Why this idea: the same busy day and the same figures, but calmer and more compact. The navy header and amber strip make the next step a grouped task instead of one bill: "Sort out 2 unpaid contractor bills" with **Open unpaid bills**. Needs you is one numbered panel, the first row is highlighted, figures are a single four-column strip instead of four cards, and the activity list is a lighter timeline.

- **`shops-busy-b-en-1280.png`** — Computer, English, 1280 wide. Shows the dark header, the amber **Do this first** strip with **Open unpaid bills**, **Needs you (3)** as one numbered panel, four figures in one strip, quick-action pills and a compact **What was done** timeline. Why: a different way to answer point 1 without choosing the bill for the owner; it lets them open the two unpaid bills together. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`shops-busy-b-en-390.png`** — Phone, English, 390 wide. The numbered needs panel becomes stacked rows with full-width buttons; the four figures stay in one 2×2 block; quick actions are a 2×2 pill grid; the activity timeline stays compact. Why: the grouped next step and calmer scan still work on a phone. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`shops-busy-b-he-1280.png`** — Computer, Hebrew, 1280 wide, right to left. The same idea B page in Hebrew, with the numbered panel, strip and timeline mirrored. Why: Hebrew readers can compare the two ideas directly on the same data. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`shops-busy-b-he-390.png`** — Phone, Hebrew, 390 wide, right to left. The same compact idea B phone page in Hebrew. Why: completes the four views for idea B and checks the RTL phone stack. **Answers points 1, 2, 3, 4, 5, 6 and 7.**

## Set 3 — Building company, empty day (idea A styling)

Why this picture: an empty day still has a first step and four figures. The project book has no questions or missing papers, so **Needs you (0)** says "Nothing needs you today"; the next regular step is recording this week's site costs. The building sample has no invoices or bills, so there is no invoice or bill content here.

- **`building-empty-en-1280.png`** — Computer, English, 1280 wide. Shows **Next step**: "Record this week's site costs" with **Add project cost** and **Open projects**; **Needs you (0)** with the all-clear card; four figures (Money in, Project costs, Profit, Active projects) with Alpha/Beta detail; four building quick buttons; **What was done** from November project entries. Why: shows how the page looks when nothing is waiting, while still telling the owner what to do next. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`building-empty-en-390.png`** — Phone, English, 390 wide. The same empty-day page stacked: full-width next-step buttons, all-clear card, 2×2 figures, 2×2 quick buttons and activity rows. Why: shows the empty-day page on a phone. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`building-empty-he-1280.png`** — Computer, Hebrew, 1280 wide, right to left. The same building empty-day page in Hebrew, with the all-clear message and project names mirrored. Why: shows the empty-day answer in Hebrew. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`building-empty-he-390.png`** — Phone, Hebrew, 390 wide, right to left. The same building page on a Hebrew phone. Why: checks the all-clear card, four figures and quick buttons in RTL on a small screen. **Answers points 1, 2, 3, 4, 5, 6 and 7.**

## Set 4 — Accountant, busy day (idea B styling)

Why this picture: the complex sample book has many transactions, two currencies, clients who still owe money and supplier bills still to pay. The amber **Do this first** strip follows up the two open client invoices; **Needs you (5)** lists the two invoices, the two supplier bills and the Euro rate check. The figures show income, costs, profit and open client invoices, with the conversion rate under them.

- **`accountant-busy-b-en-1280.png`** — Computer, English, 1280 wide. Shows **Do this first**: "Follow up on 2 open client invoices" with **Open client invoices**; numbered **Needs you (5)**; four figures in one strip; four accountant quick buttons; **What was done** with a project cost, a Euro receipt and a USD receipt. Why: a bookkeeping practice sees what is waiting with clients and suppliers in one calm panel, and the Euro rate is not hidden. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`accountant-busy-b-en-390.png`** — Phone, English, 390 wide. The same busy accountant page on a phone: stacked numbered needs, 2×2 figures, 2×2 quick buttons and compact activity. Why: checks the busiest scene still fits a phone. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`accountant-busy-b-he-1280.png`** — Computer, Hebrew, 1280 wide, right to left. The same accountant page in Hebrew, including the Euro rate line and right-to-left need rows. Why: shows the two-currency busy scene in Hebrew. **Answers points 1, 2, 3, 4, 5, 6 and 7.**
- **`accountant-busy-b-he-390.png`** — Phone, Hebrew, 390 wide, right to left. The same accountant page on a Hebrew phone, with the numbered needs and the rate check visible. Why: completes the four views of the busiest scene. **Answers points 1, 2, 3, 4, 5, 6 and 7.**

## What is a mockup only

The first page shown here does **not exist in the app yet**. In particular, these controls and behaviours are drawn for review and are **not in the app**:

- **Next step / Do this first**, **Needs you**, **Quick actions**, and the first-page **What was done** panel. The app has report pages and a "Who did what" page, but not this first-page arrangement.
- All action buttons on the pictures: **Pay bill**, **Open bill**, **Pay $1,480**, **Pay $700**, **Looks right**, **Change split**, **Open unpaid bills**, **Add project cost**, **Open projects**, **Open invoice**, **Record payment**, **Open bill**, **Pay $700**, **Pay $750**, **Review rate**, **Record sale**, **Enter bill**, **Money received**, **Upload receipt**, **New invoice**, **Record bill**, **Match bank**, **Open**, **Undo**.
- The electricity-split question and its **Looks right / Change split** answer are mockup content based on the sample book's shared March bill. No question-answer control exists yet.
- The **Euro rate** check and **Review rate** button are mockup content based on the complex sample book's rate. No rate-review control exists yet.
- **Undo** is drawn only on rows where the mockup allows it (two rows in each activity list); no new undo rule or permission is promised by these pictures.
- The quiet **Views & settings** footer link is mockup placement for the moved Views area; this footer link does not exist yet.
- The fair same-period comparisons and, for the accountant, the "open client invoices" figure as a headline are mockup presentation of sums from the sample books. No new report is built or promised here.
- The Hebrew copy is mockup copy for the pictures; this branch adds no translation files.
