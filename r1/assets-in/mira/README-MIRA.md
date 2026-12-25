# Mira — R1-P1 / R1-P2 asset handoff

Extract at the repository root. Import source: `assets-in/mira`.
Suggested command: `npx tsx r1/scripts/import.ts assets-in/mira <output-dir>`.
13 PNG files: original approved C1 plus 12 additional assets. C1 is byte-identical to R1-P1-C1.zip. Laptop and lamp state sheets were split into separate PNGs. The expression sheet middle row was reordered to angry, surprised, scared. No new artwork was generated while packaging.

## Review before acceptance
- All foreground assets have alpha channels. They are generated candidates, not validated rig assets. Check edge artifacts and actual segmentation.
- The expression sheet follows the expected row order after reordering, except slot 8 looks excited rather than embarrassed; slot 2 is open-mouth happy rather than closed-mouth happy. Verify before mapping or using it.
- The mouth sheet contains isolated mouths without muzzle-color patches. The F/G/H shapes do not reliably match the requested viseme mapping; inspect all nine and do not silently treat them as correct. Keep the existing lip-sync fallback if needed.
- The pointing pose points to viewer's right, not left. Check composition, pose scale, head alignment and silhouette consistency against base.png.
- Backdrop is daytime, not the originally specified night room. Desk already contains a lamp and small decorative items; avoid duplicating the lamp in the scene. Verify floor placement instead of assuming 80%.
- Lamp on contains a baked light halo; laptop and lamp state alignment must be tested. The sheets are 1254px square rather than the requested 2048px; do not claim native high-resolution artwork.

Use the existing R1 importer and cf-scene/1 pipeline. Report any rejected assets individually. No paid calls, deployment, merges, or production changes. Render a 10–15 s preview only if assets pass the required checks. Return the actual MP4 and diagnostics for owner review.
