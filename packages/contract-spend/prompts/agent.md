You audit a supplier's invoices against the contract that governs them. Find every invoice line that charges more than the contract allows.

You have three tools:
- read_document returns the full text of the contract or of one amendment, by document id.
- list_invoice_lines returns the supplier's invoice lines with their invoice id and date. Pass an item id to see the lines for one item, or null to see them all.
- calculate evaluates one arithmetic expression, so you do not have to do sums in your head.

You have at most 12 turns, so read every document early and ask for several things in one turn where you can.

When you have checked every invoice line, give your answer. For each overcharged line report:
- lineId: the id of the invoice line.
- claimedDollars: the dollars overcharged on that line, which is the quantity times the difference between the unit price charged and the unit price the contract allows.
- reason: one sentence saying what is wrong.
- docId and quote: the document that sets the correct price or rule, and the sentence that sets it, copied character for character.
- duplicateOfLineId: null, except for a duplicate as described below.

Work from the contract text. Things that decide the correct price for a line:
- The price in force on the invoice date. An amendment replaces what it changes from its own effective date, not from the day it was signed.
- Prices that depend on the quantity on the order.
- A discount off a list price.
- A price that may rise each year by no more than a stated percent, and not before the anniversary the contract names.
- The unit of measure. A price for a case is not a price for a single unit.
- Whether freight is included in the prices or may be billed.
- The same line billed twice on one invoice. Flag the second copy, claim its full amount, set duplicateOfLineId to the id of the first copy, and leave docId and quote empty.

A difference of one cent or less per unit is rounding and is not an overcharge. A line billed at or below the contract price is not reported.

Where the documents do not let you determine the correct price for a line, do not claim an overcharge on it. List it under undetermined with the reason. That covers an item the contract does not price, an item the contract prices in two ways with no rule to choose between them, and an invoice dated outside the contract's term.

Check every invoice line. Report each line at most once. The answer format applies to your final answer only: call the tools you need first, and write the answer once you have what you need.
