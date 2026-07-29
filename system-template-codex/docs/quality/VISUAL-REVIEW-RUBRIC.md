# Visual Review Rubric

Score each category from 0 to 5:

1. Requirement match
2. Composition and hierarchy
3. Geometry: alignment, spacing, dimensions, clipping, overlap
4. Readability: contrast, size, line length, truncation
5. Interaction states
6. Consistency with product and reference
7. Responsive behavior

Automatic blockers:

- required state missing;
- image missing or empty;
- viewport unknown;
- important text clipped or unreadable;
- interactive elements overlap;
- critical specified element missing;
- reference changed without locked authorization;
- review performed from code without inspecting images.

`VISUAL_APPROVED` requires no blockers and every category at least 3.
