# Canvas UI icon provenance

Generated with the built-in Image tool, transparent output. The original atlas is
preserved at `source/atlas-imagegen-v1.png`; the generated shapes are retained in
`masters/`. Runtime PNG variants are 22, 44 and 66 pixels with a visible drawing
of at most 20, 40 and 60 pixels. The common component uses their alpha as a theme
colored mask, preserving the Image drawing. No old UI-design icons were replaced.

Prompt used:

Use case: ui-mockup. Asset type: ONE production UI icon sprite atlas for the existing Canvas desktop app, to be sliced into its cells. Create one perfectly regular 4 columns by 4 rows atlas on a genuinely transparent background, square, with generous identical empty margins inside each cell. Sixteen isolated symbols, same scale, centered within each exact cell, no touching neighboring cells. Flat crisp substantial monoline icons, moderate rounded corners, pale periwinkle blue #a4b9ff, no shadows, no gradients, no tile backgrounds, no lettering, no labels, no text, no numbers. Symbols ordered left to right, top to bottom: row1 eye (preview), three books (demonstration library), two overlapping rectangles split by a vertical line (compare), three horizontal sliders (view settings). row2 a document with short outline lines (outline), capital A with two differently sized strokes (reading/text size), folder (catalog), bulleted list with clock (event journal). row3 clustered rectangles (groups), a T inside a small speech sheet (group text), four corner brackets (fit canvas), checkmark inside a circle (check stage). row4 magnifying glass (search), ellipsis of three thick dots (more), simple left arrow (back), small downward chevron (dropdown). Simple elegant desktop software pictograms with strong visible line weight legible when each symbol is downsampled to 22x22 px; each symbol occupies about 66 percent of its cell. Match a professional dark navy blue desktop interface. Precisely regular 4x4 cells, no additional symbols.

Reproduction of cropping and normalization:

`python scripts/prepare-canvas-ui-icons.py assets/canvas-ui/source/atlas-imagegen-v1.png <new-empty-folder>`

This operation only crops, cleans residual background pixels, normalizes and
downsamples the generated atlas. Inspect the output before replacing any assets.

Display refinement: runtime PNG files remain 22/44/66 pixels. The shared CSS renders the selected generated mask at 17 pixels, matching the chat tool glyph scale; no source shapes were redrawn.
