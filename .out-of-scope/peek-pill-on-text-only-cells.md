# A Peek pill on text-only cells

A grid cell shows the Peek pill only when its Item has a Lead Image. An Item with only a body gets no pill, under touch or any other input, even when that body holds images.

## Why this is out of scope

**Sema doesn't know which bodies hold images.** An Item records that it has a body (`has_body`), not what is in it. Showing the pill on every such Item would often lead to the "No images in this Item" toast, so the pill would stop meaning that there is something to see. Showing it only where there are images would need a new stored field, written at ingest and backfilled, to support one shortcut.

**The cell has no room to spare.** The pill sits on a photo because the photo leaves space for it. A text-only cell is all copy, and on a phone an S or M cell is 179px wide. A 44px target in its top corner would push the title aside or cover it, and no top-band control may cover copy (CODING_STANDARDS, "Grid cells").

**Touch already has two ways in:**

- A long press opens the action sheet, whose "View images" opens the Peek at once.
- A tap opens the reader, where the images sit in the article and a tap on one opens its Peek.

The long-press sheet is the intended way to Peek at such an Item from the grid under touch. A keyboard has `i`.

## When to reconsider

Reopen this if Items come to record whether their body holds images for some other reason. The missing fact would then cost nothing, and only the question of room would be left.

## Prior requests

- #224: "Grid cells: no Peek pill under touch on an Item with only a body"
