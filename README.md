# PlanMark

PlanMark is a free PDF markup, measuring and takeoff app for construction drawings, for Mac and Windows.
Markups it saves are standard PDF annotations, made to look and behave right in Bluebeam Revu and Foxit
PDF Editor, and it opens their markups too.

> **Provided as is.** PlanMark is a personal project, shared in the hope that it's useful. There is no
> warranty and no promised support (see [LICENSE](LICENSE)). Bug reports and ideas are welcome, but there is
> no guarantee they'll be answered or fixed. Check anything that matters, such as a measurement or a
> quantity, before you rely on it.

- **License:** GNU General Public License v3.0 ([LICENSE](LICENSE)). You may use, copy and change PlanMark.
  If you share a changed version, you share its source code under the same license.
- **Outside code it includes:** see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
- **Download:** the newest Mac and Windows apps are on the [Releases](https://github.com/atbarajas/PlanMark/releases) page. These copies don't update themselves: check back there for new versions.
- **Contributing:** anyone can fork PlanMark and send a change: see [CONTRIBUTING.md](CONTRIBUTING.md). AI tools: [AGENTS.md](AGENTS.md).
- **Bug reports and ideas:** Help › Report a Bug… or Help › Suggest a Feature… in PlanMark, or the
  [Issues](https://github.com/atbarajas/PlanMark/issues) page.
- **Updates for the people already using PlanMark at work don't change.** The app keeps updating itself
  from the same shared company folder as before. This repository being public doesn't change where
  updates come from or who can publish them: only a release merged into `main` by the owner is signed and
  uploaded there.

PlanMark is not made by, or connected with, Bluebeam, Inc., Foxit Software or Drawboard. Their names are
used here only to say which apps PlanMark works with.

The rest of this file is the full user guide and notes for building PlanMark.

---

# PlanMark user guide

A PDF markup and measuring tool for drawings, modeled on Drawboard PDF. It adds:

- **Viewports:** several scales on one page.
- **Callouts with multiple arrows.**
- **Angle measurement.**

## Running it

**Mac app (recommended):** open **PlanMark** from your Applications folder. You can also
right-click a PDF in Finder and choose Open With > PlanMark. Save writes straight back to the
file, and PlanMark warns you about unsaved changes when you quit.

**Rebuilding the app after code changes:** run `mac/build.sh --install`. It needs only Apple's
Command Line Tools and puts a fresh `PlanMark.app` in Applications.

**A test build without Terminal:** each push to `main` or a `claude/…` branch that changes the app makes
GitHub build it (`.github/workflows/mac-test-build.yml`, 3–5 minutes). On github.com, open the repository's
**Actions** tab, click the newest **Mac test build** run, and download **PlanMark-test-build-…** under
Artifacts. Double-click the zip, then the disk image, and drag PlanMark onto Applications. The first time,
macOS asks before opening it (it isn't signed by Apple): System Settings › Privacy & Security › Open Anyway.
A test build isn't a release: it keeps the version number, and the updater never offers it.

**Releasing:** merging into `main` a change that moves the version number on (`mac/Info.plist` and
`win/PlanMark.csproj`) is a release. GitHub builds both apps, signs them for the updater, puts them in the
shared folders PlanMark updates from, checks them there, and removes the older version
(`.github/workflows/release.yml`, about 20 minutes). Other branches only get unsigned test builds: the
signing key is kept in a GitHub environment only `main` may use. Set up once, in Microsoft Entra and
GitHub's settings: see [docs/release-setup.md](docs/release-setup.md).
Building by hand (`mac/build.sh --dmg`, `win/build.sh`, then copying the files) still works.
The native wrapper is `mac/main.swift`, a Swift window around the same web code.
Pages are drawn with PDFium by two to eight helper copies of PlanMark (`mac/pdfium.swift`). When a
helper takes over 20 seconds for one piece, macOS draws that piece too, and the other helpers go on without it. One that
quits, or takes over two minutes, is ended. What the helpers can't draw macOS draws, slower.
`mac/tests/render-helpers.swift` checks that (how to run it: see the top of the file).
The app icon (the Angular Split P: a dark stem with an angled head and a bowl in the accent color, apart by 45° gaps) is one
shape, `src/appicon-shape.json`, drawn by `src/appicon.js` (the logos in the app), `mac/appicon.swift` (the Dock
icon while PlanMark runs) and `win/AppIcon.cs` (the title bar and taskbar icons). It follows Preferences › Colors ›
Accent color while PlanMark runs; the .icns, .ico and `logo.png`, made at build time by `mac/icon.swift`, use the
default accent (Blue).
Interface icons all live in `src/icons.js` (not the PDF symbols and stamps, which are document content):
Tabler Icons for generic controls, and PlanMark's own drawings, on the same 24×24 grid, for markup, measuring and
PDF tools. They share one look, set in `styles.css` under "Icons": line art in the text color, the same 1.5px line at
every size (12, 16, 20 and 24px), and the same hover, pressed, selected, disabled and keyboard-focus states.
To see every icon at every size, in light and dark, open `tests/icons.html` from the test server.

**Windows app:** unzip **PlanMark-<version>-x64.zip** (right-click › Extract All; use the `arm64` zip on ARM PCs) and
open **PlanMark.exe**. The first time, Windows may say "Windows protected your PC": click More info › Run anyway.
PlanMark then offers to install itself for you (Start menu, Settings › Apps to uninstall; no administrator needed).
It remembers the folder the zip was in: put a newer zip in that folder (say a shared OneDrive folder) and PlanMark
offers the update when it starts, or from Help › Check for Updates. Drawing sets open on double-click; PDFs get
PlanMark under Open with (pick it as the default PDF app in Settings › Default apps if you like). Shortcuts use Ctrl
where the Mac uses ⌘. If Windows restarts or PlanMark is ended with unsaved changes, it offers them back next time.

**Building the Windows app:** run `win/build.sh` on the Mac (needs the .NET 8 SDK, installed in `~/.dotnet`). It makes
`dist/windows/PlanMark-<version>-x64` and `-arm64`, each with a .zip. The wrapper is in `win/` (C#, a WebView2 window
around the same web code; `win/shim.js` connects the page to it). Pages are drawn and printed with PDFium, by up to four
helper copies of PlanMark at once (`win/RenderPool.cs`; one fewer than the PC's cores, at least two); a view bigger than
about 200,000 pixels is cut into strips that they draw together. `win/pdfium-check` runs the same drawing code on the Mac to check it.
When a helper is busy with one piece for 20 seconds, the page stops waiting and PlanMark draws it itself, slower; the
helpers leave that page alone until it answers. After two minutes it's ended, and so is one that answers nonsense; the
others go on without it. `dotnet run --project tests/render-pool` checks that, on any computer.
`tests/recovered-path` checks, in Windows, where a PDF recovered after a crash may be saved (how to run it is at its top).
Signatures and other form fields take a drawing step of their own; `tests/render-worker.js` checks that in a built Mac app.
PlanMark answers every request to its page address itself (`win/Resources.cs`), page files included: WebView2's
folder mapping would also claim the special `/__file` and `/__render` addresses and fail them. Tested in Windows 11
(ARM, and the x64 build under emulation) in Parallels, at 100% and 150% display scaling, with a 42-sheet,
59 MB plan set (paging through all of it keeps memory flat: the pictures PDF.js decodes while reading a
sheet's linework for snapping are let go once read, and when a page leaves the screen).

**Browser version:** double-click **Start PlanMark.command**. A small Terminal window opens and PlanMark opens in
Microsoft Edge. Close the Terminal window to stop it.
(First time only: if macOS blocks it, right-click the file, choose Open, then Open again.)

Edge or Chrome is recommended: **Save** writes straight back to the file you opened.
Safari works too, but saves as a download.

Try `samples/sample-plan.pdf`. It has a floor plan at 1/4" = 1'-0", a detail at 1" = 1'-0",
and a site plan at 1" = 20' on one sheet.

## Tools

**Markup**

| Key | Tool | How |
|---|---|---|
| V | Select | Click to select, drag to move, drag handles to reshape, drag on empty space for a selection window. Delete removes the selection |
| ⇧V | Pan | Drag to move around the sheet (Space-drag, the middle button or the trackpad pan with any tool). Double-click the middle button to fit the page to the screen (in the scrolling view, the page you clicked) |
| T | Text box | Click or drag, then type |
| Q | Callout | Press where the arrow points and pull back to where the note goes, then type (or click the tip, move, and click for the note; drag that second click to set the note's width). That finishes the callout and goes back to Select. Each leader leaves the box with a short straight jog. Add more arrows with the **+** |
| L | Line | Drag, or click two points (hold Shift to snap to 45°) |
| A | Arrow | Same as Line, with an arrowhead at the end |
| ⇧N | Polyline | Click points, then double-click or press Enter to finish |
| P | Highlighter pen | Drag to draw freehand, like a highlighter marker (yellow, 12 pt, see-through, so the drawing under it stays readable). Pick the color and width in the style bar. Strokes are saved as standard PDF pen (Ink) markups and listed as Highlighter |
| ⇧P | Pen | Drag to draw freehand in a solid line (red, 1.5 pt to start; any color and width). Saved as standard PDF pen (Ink) markups and listed as Pen |
| R / E | Rectangle / Ellipse | Drag |
| K | Revision cloud | Drag for a rectangle, or click points and double-click / Enter to close |
| B | Cloud Callout | Draw a cloud (drag, or click points), then move to where the note goes (it follows the pointer), click, and type (the tool then goes back to Select). To mark more spots for the same note, select the note, click its **+** and draw another cloud. Each cloud gets its own leader, with no arrowhead. The leader always runs from the note to the nearest point on the cloud. Drag the note to move just the note; drag the cloud to move both |
| W | Typewriter | Click where the text goes and type: no box to draw, and it widens to fit the text (it never wraps). Click somewhere else and keep typing there (as in Foxit); click typewriter text to change it. Return starts a new line; Esc finishes, Esc again puts the tool away. Black, no border or fill, like typing on the sheet. Saved as a standard PDF typewriter text (FreeText, typewriter intent), so Bluebeam and Acrobat show it as their own typewriter text. Selected typewriter text shows a small bar above it: **A−** / size / **A+** (also ⌘⇧< / ⌘⇧>, which work on any text box and while typing; A− / A+ are on the typing bar too) |
| H | Highlight | Drag across text to highlight it, snapped to whole characters. The drag follows the text's columns and paragraphs: dragging down one column of a two-column page (or a table column) stays in that column. Click a line of text to highlight all of it. Gaps between words in justified text (where words are placed apart with no space character) are filled, so the highlight is one solid band per line. On scans without text, drag a box. Uses highlighter (multiply) blending so the text stays fully readable, and saves as standard PDF highlights. Pick yellow, green, blue, pink, orange or purple from the highlighter palette, or recolor a selected highlight the same way |
| | Area highlight | Drag a box: the whole box fills with see-through highlighter, over text or drawing alike (a plain Highlight drag snaps to the words instead). Same colors as Highlight; saves as a standard PDF highlight |

**Measure**

| Key | Tool | How |
|---|---|---|
| P | Viewport | Drag a region, then pick a preset scale, a custom one, or **Calibrate** from a known dimension. Tick **Separate vertical (Y) scale** for profiles and sections with vertical exaggeration (e.g. H 1"=20', V 1"=2'). Calibrating then takes two steps: a known horizontal dimension, then a known vertical one. Lengths, areas and perimeters all use the correct scale in each direction; angles are measured as drawn, as in Bluebeam. Saved as standard PDF /Y + /CYX measure data |
| | Verify scale | Drag along a dimension line, tick to tick. The dimension written beside it is read and checked against the scale (see **Checking scales and takeoffs**) |
| M | Length | Drag, or click two points. Selected, drag the small square in its middle to move the line off the points, like a dimension (witness lines go back to them); Details › Appearance › **Ends** (Ticks, Slashes, Arrows, Dots, None) and **End size** |
| J | Polylength | Click points along a path, then double-click or press Enter. Shows the total length; Details › **Show each segment's length** labels every segment too (the total moves to the end of the line) |
| A | Area | Click the corners, then click the first point or double-click. Or drag for a rectangle. Shows area and perimeter. **Add cutout** in Properties subtracts holes |
| U | Volume | Same as Area, then set the **depth** in Properties. Shows cu yd, cu ft or m³ (always m³ on metric scales). Cutouts work here too |
| O | Radius / diameter | Drag from a circle's center to its edge. Switch between radius and diameter in Properties |
| | Angle | Click three points: one arm, the vertex, then the other arm (Measure toolbar) |
| G | Snapshot | Drag a box: it's copied as it shows, sharp at any zoom here (and as a picture for Mail, Word…) |
| ⇧G | Snapshot content | Drag a box: its linework and text are copied, sharp at any zoom |
| ⌥⇧C | Count | Click each item. ⌥-click a marker to remove it. Enter or Esc finishes. A **Counting** box at the top of the drawing names the count: type it once (Fire hydrant) and every click, on any page or sheet, adds to the count with that name, with the same color and subject. Go to another page and keep clicking: the count carries on there. Each marker shows its number, and the numbers carry on from page to page (page 2 starts at 4 if page 1 has 3), like Bluebeam's sequences; Details › **Number each marker** turns them off for that count name. The label shows this page's count and, when the name is on other pages too, the running total (Fire hydrant: 3 · 12 total). Leave the box empty for Count 1, Count 2… |
|  | Dimension | Click the two points to dimension, then where the dimension line goes: witness lines, arrows, and the length at the scale there (or your own text, in Details). Saved as a PDF dimension line, so other apps show it. Not counted in takeoff totals |

**Fill area** (Measure): click inside a closed outline and it becomes an area on the drawing's lines, with
islands cut out. For an outline with openings (a driveway, a doorway), type how wide they are in **Close
gaps up to** at the top of the drawing (4', 1.2 m): each is closed straight across and the area keeps its
true size. A space narrower than that counts as closed too. **Scanned sheets** work as well: the lines are
read from the picture, letters and dirt are left out, and the outline runs along the middle of the lines.

**Units.** A scale shows lengths in feet & inches, decimal feet, inches, yards, meters, centimeters
or millimeters, and areas in the matching square unit. Any single measurement can use its own in
Properties: **Length in** (or **Perimeter in** for areas) and **Area in** (square feet, yards,
inches, acres, square meters, centimeters, millimeters, hectares). "Same as scale" follows the
viewport. Totals add up each unit separately (e.g. "400 sq ft · 12 sq yd"). The chosen units are
saved in the PDF too, so other apps show the same.

**Slope** (Details, for lengths, polylengths and areas): for a roof, embankment or ramp drawn in
plan, give the slope as a pitch (6 for 6/12), percent, degrees or a ratio (2 for 2:1). The
measurement shows the true length or area along the slope ("894.43 sq ft (6/12 slope)"), with the
plan value underneath; an area's perimeter stays in plan. Legends, totals, CSV and assemblies use
the sloped amount. **Set as default** keeps a slope for the next ones.

**Use one trace for several items:** right-click a length, polylength, area or volume › **Use for Other
Items…** (also in Details, and Tools › Measure). One trench line becomes its pavement (type a width) and its
excavation (a width and a depth); an outline becomes the length around it, or a volume. Each row has its own
name, color and pay item, and shows its quantity as you type. **+ Add another** makes several at once, and one
Undo takes them all away. Select several lines to do them together.
- The trace isn't changed, and what's made doesn't follow it: move or reshape the line, and the others stay.
  (Only the line's label steps aside when a new edge would run through it, unless you've placed it yourself.)
- An area made from a line is the line's length times the width, at corners and curves too.
- A slope on a line carries over to its areas and lengths. Volumes are measured in plan.
- On a pay item, each gets the trace's **Installed** month, or this month if the trace isn't on an item.
- **Check takeoff** still asks about areas on the same ground (“Counted twice?”): that's expected for these.

**Curves:** select a line, arrow, polyline, polylength, polygon, area or volume and drag the small
square in the middle of any side to bend it into a true arc (drag it back to straighten). Lengths
and areas follow the arc, so curb returns and cul-de-sacs measure correctly.

**Rotate:** a selected line, shape, measurement, rectangle, ellipse or stamp has a round handle
above it; drag it around (Shift: 15° steps). A turned rectangle or ellipse keeps resizing along its
own sides.

**Symbol search** (Measure): drag a box around one symbol (a hydrant, an inlet, a sign) and PlanMark
finds every one like it on this page, every page or chosen pages, turned ones too (90°, 180°, 270°;
mirror images if you ask), and counts them: one Count per page under the name you give, so legends
and the Markups list total them across the set. **How alike** (80% to start) trades finding more
against look-alikes. With **Check each match before it counts** (on to start), PlanMark takes you
to each match in turn, zoomed in, with a bar at the top: **Enter** (or Y) keeps it, **Delete** (or N)
leaves it out, ← → step back and forth, a click on a ring jumps to it, **Keep the rest** counts the
ones you haven't checked, **Done** (Esc) counts the ones you kept. Without it, every match is counted
at once; to fix one later, select the count, **Add more**, then ⌥-click a wrong marker to remove it
or click a missed one. It searches the drawing as a picture, so it works on scans too;
pages are searched at the size of the first, so it suits sheets at the same scale. A symbol with
other linework running right through it may not be found.

**True-scale symbols** (Measure › True-scale): parking stalls (a row of any number), an accessible
stall with its striped aisle, design vehicles (P, pickup, SU-30, SU-40, BUS-40, WB-40, WB-62, fire
truck), footprints (site and office trailers, 20' and 40' containers, dumpster pad, portable
toilet, or your own size), a radius (crane reach, excavator swing, hydrant coverage) and trees by
canopy. Pick one, set its real sizes in feet, and click where it goes: it's drawn at real size from
the scale of the viewport it's in (change the scale and it follows). Drag to move, turn it with
its round handle, and change its sizes in Details. Parking stalls count as stalls in legends.

**Cutouts** subtract a hole (an island, a building pad) from an area or volume: select it, click
**Add cutout**, and draw the hole. Use one wherever you'd otherwise draw a separate negative area.

**Snapping** (the Snapping group in the Markup, Shapes and Measure toolbars): **Snap to PDF** (⇧⌘F8; **Snap to markups** ⇧⌘F7)
locks the cursor onto the drawing's own linework, **Snap to markups** onto other markups' points, and
**Snap settings** picks which kinds of point count and how close the pointer must be. The text tools
(highlight, underline, select text…) never snap; they show the text cursor over text and
crosshairs over the drawing (where a drag marks an area). Snap points:
- endpoints (square marker),
- intersections (×),
- midpoints (triangle),
- the nearest point on a line,
- centers (circle with a cross): of circles and arcs, and the middle of closed shapes (boxes, outlines),
- quadrants (diamond): the top, bottom, left and right points of circles and arcs,
- perpendicular (⊥): drawing from a point, where a line from it meets a nearby line square,
- tangent: drawing from a point, where a line from it just touches a circle,
- the corners and vertices of existing markups.

Lines of a circle drawn in short pieces no longer show as intersections where the pieces meet.

**Dragging a markup** snaps too: the corner, end, middle or centre nearest where you took hold of it
catches the drawing and other markups, so it can be lined up exactly. Hold ⌘ (Ctrl on Windows) to move
it freely (Shift, for a copy being ⌘-dragged). Text, callouts, notes and flags always move freely. Turn
it off in Snap settings.

**Snap tracking:** rest the pointer on a snap point for a moment and it's picked up (a small +, up to
three). Then the pointer locks onto the lines straight across and straight up and down from those
points (dotted guides), and where two of them cross. Good for lining things up with what's already
drawn. Placing a point lets them go. Turn it off in Snap settings.

**Polar tracking** (F10): drawing a line (or the next side of a polyline or area), the point locks
onto every 45° (as the page is shown) when the pointer comes close, with a dashed guide; beside it,
how long the line is at the page's scale and its angle. Preferences › Snapping (or Snap settings)
sets it to every 15°, 30°, 45° or 90°, or off; F10 turns it off and back on. With Tracking on, the
lines from points picked up follow the same angles, and where one crosses the polar guide from the
point you're drawing from, the pointer locks there. Snapping to the drawing wins over a guide.

Hold ⌘ to place a point freely. Hold Shift to snap the angle to 45° steps instead.

### Modify (CAD editing)

The **Modify** tab edits markups the way CAD programs edit lines. Most commands keep going until
**Esc**, show what a click would do (dashed blue; red for what goes) before you click, and undo one
step at a time with ⌘Z. They work on lines, arrows, polylines, lengths, areas, volumes, polygons and
clouds, curved sides included; Offset also does rectangles and ellipses. Distances are typed in real
units at the page's scale (10', 2.5 ft, 6", 1.5 m), or in inches on the sheet if it has no scale.
- **Offset:** a parallel copy a set distance away (or tick *Through a point I click*): click the markup,
  then the side. Corners stay sharp, curves stay curves (at the new radius). Good for curb and gutter,
  setbacks, easements, wall thicknesses.
- **Trim:** as in AutoCAD, click the boundary line first (a markup, or one of the drawing's lines when
  Snap to PDF is on), then click the part of each line to cut away: it's cut back to where it crosses the
  boundary, and the side you clicked goes. Press Enter instead of picking a boundary to cut back to
  every line that crosses it; Enter again later picks a new boundary. A shape trimmed open becomes a
  polyline (an area becomes a length).
- **Extend:** as in AutoCAD, click the boundary line first, then each line to lengthen: it stretches
  straight on until it meets the boundary (whichever end faces it). A straight boundary that's too
  short counts as carried on (for Trim too), so the line reaches where it would be. If the boundary is
  undone or hidden while the command is on, it asks for a new one. Enter instead of a boundary
  stretches to the next line in the way.
- **Break:** click two points on a line to take out the part between; click the same point twice to
  split it there.
- **Join:** the selected lines and polylines that meet end to end become one polyline (lengths become
  one length). **Explode:** the selected polylines and shapes become separate lines (lengths become
  separate lengths). **Reverse:** turns lines around (arrowheads, line-type symbols, stationing).
- **Fillet:** type a radius, then click two lines (or two sides of one polyline): both are trimmed or
  stretched to meet with a curve of that radius (0: a sharp corner). Separate lines get the curve as its
  own markup (Join them after if you want one). **Chamfer:** the same with a straight cut that far back
  from the corner.
- **Divide:** type a number of parts, click a line: a count is placed at each dividing point.
  **Measure along:** type a spacing, click a line near the end to start from: a count every so far
  (posts, valves, trees, light poles).
- **Mirror:** select markups, click two points of a mirror line: mirrored copies (text keeps reading
  the right way).
- **Scale to length:** select markups (e.g. a pasted aerial photo), click the two ends of a distance you
  know, type what it should be: they're scaled about the first point so it is.

- **Move** / **Copy:** select markups, click a base point, then where it goes (Copy keeps going: one
  copy per click). Instead of clicking, point the way and type a number: it goes that distance.
- **Rotate:** click the point to turn about, then a point to turn from (e.g. the end of an edge) and
  where it should point; or type an angle (counterclockwise; negative for clockwise). Text boxes keep
  reading upright; rectangles, ellipses, stamps and symbols turn.
- **Scale:** as AutoCAD's SCALE: click the base point (it stays put), then type a factor (2, 0.5, 1/4;
  tick *Keep the originals* to scale a copy), or click a reference point and then where it should go
  (the size changes by how much farther or nearer it is); after the reference point, typing a length
  sets that distance's new real length (measured as the measurements do, separate vertical scale too).
- **Stretch:** click two corners of a box, a base point and where it goes: the points inside the box
  move and the lines to them stretch (the selection, or everything on the page if nothing's selected).
- **Lengthen:** type how much longer (or shorter, with a minus sign), or tick *Total length*, then click
  near the ends to change.
- **Arrays:** **Grid array** (rows and columns, the same as Multiply), **Polar array** (copies spread
  around a center you click, turned as they go or kept upright, round a full circle or part of one),
  **Path array** (copies along a line: so many from end to end, or every so far, turned to follow it).

Selecting markups keeps you on the Modify tab (instead of switching to Format).

**Group / Ungroup** (right-click, or Format › Arrange; ⌘G and ⇧⌘G): grouped markups select
together when you click any of them, so they move, copy, resize, restyle and delete as one. Copies of
a group (copy and paste, Duplicate, Multiply, arrays, Mirror) form a new group of their own. Groups
are saved with the PDF the way Bluebeam saves its groups (one markup leads and lists the others,
which point back at it), so they stay grouped in Bluebeam, and Acrobat keeps them together too. Groups
made in Bluebeam come into PlanMark as groups, and a group ungrouped in another app is ungrouped here
when the file is reopened. Ungroup to work on one markup again.

Measurements use the scale where they start: the viewport there if there is one (nested viewports
win), otherwise the page's own scale. See **Page scales and viewports** below.

**Style toolbar** (its own row under the tools):
- color and line weight
- **line type**: solid, dashed, hidden, dotted, dash-dot, center, phantom, and **line types with
  letters and symbols** along the line: water `—W—`, sanitary sewer `—SS—`, storm, force main,
  reclaimed, irrigation, gas, electric, overhead electric, telephone, fiber, cable TV, fence `—x—`,
  silt fence, limit of disturbance, railroad, tick marks and zigzag. The letters stay upright as
  the sheet is shown and follow curves. Next to it, the line type's **size** (0.5× to 4×).
  - **Edit line types…** (bottom of the menu, or Markup › Line types): copy a built-in one or make
    your own from pieces (line, space, letters, x, tick, dot, zigzag), with a live preview.
  - **Import line styles…** (in that window) brings in a Bluebeam Revu line style set (`.blx`, from
    Revu's settings folder, `%APPDATA%\Bluebeam Software\Revu\21` on Windows) or an AutoCAD line
    type file (`.lin`): each line style becomes one of yours, letters and symbols included. Revu's
    keep Revu's own description, so a markup drawn with one opens in Revu with the same Revu line
    style (changing its pieces here makes it PlanMark's own). Revu's dots come in as dots (that line
    type is then PlanMark's own). A line style of two or more lines side by side (walls, roads,
    ducts) is drawn with all its lines. AutoCAD lengths are taken as inches on paper (millimetres
    for metric files such as `acadiso.lin`); the circle, box, tick and zigzag symbols of AutoCAD's
    own line types come in as PlanMark pieces, other AutoCAD shapes are left out and listed.
    Importing the same file again adds nothing.
  - A markup keeps a copy of its line type, so the PDF shows it the same on any computer and in
    Acrobat or Bluebeam (it's drawn into the markup's appearance). Lines, arrows, polylines,
    shapes, lengths and areas can use them. A water line is listed as **Water** in legends and the
    Markups list, so a utility takeoff reads straight off a legend.
- **line ends** for lines, arrows and polylines: closed or open arrow, dot, tick, square, at either end
- **callout arrowhead** style
- fill and opacity, and the **fill pattern**: solid, or a hatch (diagonal, back diagonal, crosshatch,
  horizontal, vertical, grid or dots) in the fill color. Hatches are drawn into the markup's
  appearance, so they show the same in Acrobat and Bluebeam, line up from shape to shape, keep
  cut-outs clear, and get their own row in legends
  - **Hatch patterns of your own** (**Edit hatch patterns…** at the bottom of the pattern menu, or
    Preferences › Hatch patterns): a hatch is one tile, repeated across the shape. Drag in the tile
    to draw a line, click to place a dot or a big dot (Erase takes a piece out); points snap to the
    grid, and lines at the tile's edges carry on into the next tile. Set the tile's size (on the
    paper), its height and the line width. Copy a built-in hatch to start from it.
  - **Import .bhx…** brings in a Bluebeam Revu hatch set; **Export .bhx…** saves yours as one, to
    load in Revu. A markup keeps a copy of its hatch, so the file shows it on any computer.
  - Saved, a hatched shape also carries its hatch the way Bluebeam keeps its own (the tile, its name
    and color), so the hatch stays when the markup is moved or changed in Revu, and a hatch changed
    there comes back changed. Bluebeam's own hatched shapes open as PlanMark markups with their
    hatch (one over a fill color, or a tile of anything but lines and dots, stays Bluebeam's own).
    Foxit shows hatches as saved, but drops them if it redraws the markup.
- **Highlight** (rectangles, ellipses, clouds, polygons, areas and volumes): makes the shape
  see-through like a highlighter marker, so the drawing underneath stays easy to read even with a
  solid fill. Turning it on also turns the fill on. It's saved into the PDF's own blending, so other
  PDF apps show it the same way
- **Add or delete points** on polylines, polylengths, polygons, areas, volumes and point-drawn
  clouds: right-click a side › **Add Point Here** (then drag the new point), or right-click a point
  › **Delete Point**. Lengths and areas update right away
- **Highlight** works on lines, arrows, polylines and length measurements too: the line becomes a
  highlighter stroke (e.g. to color a pipe run), and the drawing under it stays readable. Its width
  stays as it was; pick any width up to 18 pt
- **Highlight** works on text boxes, callouts and Cloud Callout notes too: a colored note box that
  doesn't hide the drawing under it (the text itself stays solid)
- text size and **text color**, which is separate from the box and arrow color
- **text alignment** for text boxes, callouts and Cloud Callout notes: left, center or right, and
  top, middle or bottom. Drag the note's corner handle to make the box bigger; a taller box keeps its
  height, so the text can sit in the middle or at the bottom. Other apps get the left/center/right
  alignment too (/Q)
- **Format bar while typing:** a small bar sits just above a text box, callout or Cloud Callout note
  while you type in it (in either toolbar layout): text size, bold / italic / underline, text color
  and left / center / right. Bold, italic and underline go on the selected words (or the whole note
  with nothing selected); the others are for the whole note.
- **bold, italic and underline** (B / I / U, or ⌘B / ⌘I / ⌘U) for text boxes, callouts and Cloud
  Callout notes. While typing in a note, select words and press B / I / U to style just those words;
  with nothing selected it's the whole note. With the note selected (not typing), it's the whole note.
  Pasted text comes in plain. ⌘B is Add Bookmark
  except when a text box is selected or being typed in. Other apps get them, word by word, through the
  PDF's rich text (/DS, /RC), and other apps' bold, italic or underlined words come in that way

It edits the
selected markup. With nothing selected, it sets the defaults for the current tool. Each tool
remembers its own style.

**Editing a note:** double-click it (or select it and press Enter, or *Edit text* in Details). Drag the
handles on its left and right edges to change the width, or the bottom-right corner to resize it diagonally.

**Callout arrows:**
- **Add an arrow:** select the callout, click the blue **+**, then click (or drag) where it points. You can also drag straight off the **+**, ⌥-click on the drawing, or use *Add arrow* in Details.
- **Right-click a text box** for **Add Leader** (an arrow from it to what it's about, any text box or callout) or **Add Cloud** (draw a revision cloud; a plain text box becomes a Cloud Callout, its leader running to the cloud; add more clouds the same way).
- **Move an arrow:** drag its tip.
- **Shape the jog:** select the callout, then drag the small blue square where the leader bends. That sets how far the jog runs and which side, or where along a side, it leaves the box. Double-click the square to put the jog back to automatic. The jog moves with the box, and Cloud Callout leaders work the same way.
- **Join legs:** legs stay separate on their own; drag one leg's blue square onto another leg's square and it snaps there, so both legs leave the box at the same place. Move the note and they stay joined while they leave from the same side, and part again by themselves when they wouldn't. Drag a square away to separate them for good.
- **Delete an arrow:** click the arrow, then press Delete, or right-click the arrow (or its tip or
  bend square) › **Delete Leader**. The rest of the callout stays.
- **Delete one cloud of a Cloud Callout:** right-click that cloud's outline or its leader ›
  **Delete This Cloud**. It goes with its leader; the note and the other clouds stay. (A note's last
  cloud goes only with the whole markup, so that row is greyed out then.)

## The Mac toolbar

Settings › **Toolbar › Mac** (the Standard and Compact layouts became this one):

- **In the title bar.** On the Mac the toolbar shares the window's top bar with the window buttons,
  Open / Save / Print and Search (drag an empty part of it to move the window; double-click to zoom),
  and the document tabs get a row of their own under it, as in Safari.
- **One row, no tabs.** Select and Pan, then Text ▾, Highlight ▾, Shapes ▾ | Measure ▾ | Content ▾,
  Stamps ▾ (Content ▾: snapshot, copy, cut and erase content; Stamps ▾: Library, Symbols, flag).
  Related tools share one button that shows (and repeats) the one you used last; click its ▾, or click
  it again while one of them is in use, for the rest (Text ▾: text box, callout, cloud callout, edit
  text; Shapes ▾: rectangle, ellipse, cloud, line, arrow, polyline, line types; Measure ▾: length,
  polylength, area, volume, count, symbol search, radius, angle, grade, alignment, station and N/E
  labels, scale, verify scale, true-scale; Highlight ▾: highlight, underline, strike out, select text,
  replace, redact).
- **Inspector.** Color, line, fill, highlight and text style are at the top of the right panel
  (Details), for the tool you picked or the markup you selected, instead of a strip under the toolbar.
- **Forms, Content and Insert** tools show in a bar of their own while you use one, with their
  commands and **Done** (pick them from the Tools menu or ⌘K).
- **Everything is in the menu bar**, spread out by kind (laid out like PlanDiFy's menus). **Tools**
  follows the toolbar: Select, Pan and Edit Text, then one submenu per ▾ group (your own groups too)
  with its tools and commands: **Measure** has Page Scale, Read Scales, Check Takeoff, Estimate, Excel
  Link, Pay Items, Pay Estimate and Plan Change; **Content** turns, flips, copies and deletes content, plus Apply
  Redactions and Recolor; **Forms** the form commands and Sign; **Review** the Markups List, Summary and
  Issues. Below them: OCR, Flatten / Unflatten, **Batch** (Batch Link, Batch Stamp, Batch
  Folder, Merge Markups) and Snap. **Page** has moving between pages and the page commands (Add,
  Insert, Slip Sheet, Extract, Delete, Rotate, Stitch, Page Size, Crop, Labels, Headers & Footers,
  Bookmark, Auto-link, Compare). **File** has Reduce File Size, Security, **Export** (Markups to CSV,
  Excel Link, Summary, Points for Survey or CAD, Issues, .bax / .fdf) and Import Markups. ⌘K finds
  them all too.
- **Toolbar position**: right-click the toolbar › Toolbar position › Top (title bar), Left side bar
  or Right side bar. On a side it runs down that bar, above the panel buttons.
- **Groups on a side bar**: drag a ▾ group (say Measure) onto the left or right side bar, or
  right-click it › Put the Measure tools on the … side bar: all its tools are laid out there under its
  name (they stay in the toolbar too). Drag a single tool out of a ▾ list to put just that one there.
  Right-click the group's name to move or remove it.
- **Your own groups**: Customize Toolbar › My groups › **+ New group**. Name it (say "Takeoff"),
  click tools and commands below to put them in it (Add tools to this group / Toolbar switches where a
  click goes), reorder or remove them with ‹ › ×. It's one ▾ button on the toolbar, like Shapes ▾, and
  can be dragged onto a side bar like any group. Delete removes the group only, not its tools.
- **Customize Toolbar…**: right-click the toolbar. Add or take away tools, groups, commands and
  panels, reorder them, add dividers, show or hide tool names, or restore the default set. Right-click
  an item › Remove from toolbar, or add it to a side bar.

## Side bar tools

- **Choose which side bar buttons show**: right-click a side bar for a list of its panel buttons,
  ticked when showing; click one to hide or show it. File › Settings › Side Bar Buttons (Windows) or
  View › Side Bar Buttons (Mac) does the same. A hidden
  panel still opens from View › Panels. Right-clicking a button also offers to move it to the other
  side; Reset panel layout puts every button back.
- **Measurement labels move**: drag a length's, area's or angle's label off the line (a thin dashed
  line keeps it tied to its measurement); drag it back to put it home. While you're measuring, the
  running figure shows in a small tag beside the pointer, so it never covers the next point.
- **Zoom tool (Z)**: drag a box to zoom to it; click to zoom in, ⌥-click to zoom out. Settings ›
  **Wheel zoom step** sets how far one click of a mouse wheel zooms (Small, the default, is 7%).
- **⌘-drag (Ctrl-drag on Windows) copies**: drag a markup (or the selection) with ⌘ held and a copy goes where you let go; the original stays. ⌘-click without dragging still adds to or takes from the selection.
- **Fold a side away**: the small arrow at the foot of each side bar folds that side (bar and panel)
  down to a thin strip; click the strip to bring it back. **Side bars** in Settings also has Icons
  only (narrow) and Hidden. **Ribbon buttons** (Settings, or View › Ribbon Buttons on the Mac and
  File › Settings › Ribbon Buttons on Windows) can be Icons only too; point at a button for its name.
- **Style pop-up** (ribbon): a markup tool's or a selected markup's color, line width, line style and
  fill are in a small pop-up under the ribbon that opens only when you click the ribbon's **Style**
  button (its chip shows the current color), and × closes it. Selecting, drawing or switching tools
  never brings a style bar up by itself with the ribbon: the bar that floats under a selected markup
  is for the Mac toolbar and Toolbars layouts. (Style settings › Under the toolbar still keeps a strip
  under the ribbon, if you prefer that.) The same settings are always in Details › Appearance. While Details is open on a markup (double-click it)
  the pop-up steps aside, and it's back when Details closes.
- **Ribbon wider than the window**: a ‹ or › at the edge where more is hidden; click it to scroll, or
  scroll the mouse wheel (or swipe the trackpad) over the ribbon to move it sideways. The ribbon has no
  scroll bar of its own, so nothing covers its bottom row.
- **Cloud Callout**: drag the note to move just the note, or a cloud to move just that cloud; the arrow
  re-routes and ends on the cloud's scallops. ⌥-drag (Alt on Windows) moves the whole thing.
- **Details, laid out like a properties panel**: the markup's name (and who made it, when) at the top,
  then the same sections for every markup: Measurement or Content, Appearance, General (subject,
  layer, author, dates), Layout, Columns, Pay item, Review and Photos. Click a section's header to
  fold it away; PlanMark remembers which ones you folded. At the bottom: Set as default, Add to
  library, Lock, Hide and Delete.
- **Layout** (in Details): X and Y (inches from the sheet's top left corner, as it's shown), width,
  height and rotation; type a number to move, size or turn the markup exactly. Shapes drawn by points
  stretch; text boxes size themselves, so their width and height are shown but not typed. Lines and
  polylines get "Turn by" (degrees about the middle).
- **Nothing selected**: Details shows the document (pages, markups) and the page you're on (size,
  scale, markups), with Set scale.
- **Several markups selected**: Details has an Appearance section with the settings they all share;
  a change goes to all of them.
- **Markups List look**: each markup's kind shows as a small icon in its own color; statuses are
  colored pills (no status is just a grey "None"); the totals sit in chips; group headings (sort by
  Subject, Page, Layer… with Groups on) show the kind, a count and their subtotals.
- **Colors in Details** are a dropdown: the palette with lighter and darker shades of each color,
  standard colors, your recent colors, and Custom (drag in the square for saturation and brightness,
  the rainbow slider for hue, or type a #RRGGBB code). Dragging previews on the markup as you go.
  Line style shows as small line samples.
- **One color menu everywhere**: the Style pop-up and every other color picker (dialogs, viewports…)
  open the same color menu as Details.
- **Markups List selection**: click a row, Shift-click another to select every row between them;
  ⌘-click (Ctrl on Windows) adds or takes away one row. The rows' text no longer gets highlighted.
- **Pay item for several markups**: select them (Shift/⌘-click in the Markups List, or drag a
  window) and pick the Pay item (and Installed month) in Details; every length, area, volume and count
  among them gets it. It says which ones won't count because they're measured in another unit.
- **Pay amount** column (Markups List; it replaced Pay qty): each markup's quantity in its pay item's
  unit × the item's unit price, totaled in dollars at the bottom and in each group. Blank when the
  item has no price or the markup is measured in another unit.
- **Pay amount in Details**: a markup's Pay item card shows its quantity, the unit price and the
  amount (large). With several markups selected, a Pay amount card lists each pay item among them
  (quantity · amount) and the total.
- **Details: Compact or Cards** (Settings › Details; Compact to start): Compact is a property grid,
  one thin row per setting with the label on the left and the value on the right, under small grey
  section bars that fold. Cards is the roomier look with large numbers.
- **Legends, kept simple**: the **Legend** tool (Tools › Measure › Legend, the Measure toolbar, or
  command search) opens **Build Legend**: tick the **Subjects** to list (the selected markups'
  Subjects come ticked; with nothing selected, every one), pick This page or Every page, then click
  where it goes. Every markup with a ticked Subject counts, new ones too. Afterwards, right-click a
  markup › **Legends** › **Add to Legend** / **Remove from Legend** adds or removes its whole Subject
  (every markup with it, not just that one); **Show This Markup in Legends** (untick to leave one
  markup out of every legend; also a tick in Details › General) is there too. A legend's Details tab
  has Title, Counts (this page / every page / these pages), its **Subjects** with a tick each (or
  Every subject, new ones joining by themselves), its **Columns** as chips (drag to reorder, × to
  take off, + Add column), Headings/Totals row, and its Rows (rename, untick to hide). Older legends
  set up one markup at a time still count as before, with a button to switch to whole Subjects.
  **More options** folds away Rows from (a Library set), Count by (a tally), Counts layer, Sort and Hide rows with none.
  How it looks (text size, colors, border, background, lines, and a folded Table look) is on the
  Look tab. A legend counts every layer unless Counts layer says otherwise. Pay amount and Pay
  quantity columns add up each row's markups, and the Totals row adds them up. A legend with
  markups picked by hand is saved to Bluebeam as a picture of the table, since Bluebeam's live
  legend would count every markup of that kind back in.
- **Quantity tool removed** (0.6.106): Legend took its place on the Measure tab (and left Review ›
  Reports). Quantity tags in older PDFs open as plain text boxes that say the same thing.
- **Preferences** (PlanMark › Settings…, ⌘, ; Windows File › Settings…, Ctrl+, ; or Settings ›
  Preferences…): every setting in one window, a line under each saying what it does. Pages: General,
  Appearance, Toolbars & panels, Drawing & snapping, Mouse & zoom, Measure & units, Account, AI apps,
  Updates.
  - **Find a setting** (the box at the top left): every page's matches at once, the words marked, and
    how many on each page.
  - Changes show at once. **Cancel** (or Esc) puts back everything changed since Preferences opened;
    **Save** keeps it. **Reset this page** and **Reset all…** go back to how PlanMark comes (Cancel
    undoes that too). **Import… / Export…** (bottom left): your setup in one file, to share.
  - Snap settings (kinds of points, distance, polar tracking, tracking) and the crosshair are on
    Drawing & snapping (no separate windows); rulers, thin lines, fade the drawing and count names on
    Appearance.
  - **General:** reopen last session's files when PlanMark starts on its own; how many recent files the
    start screen lists; when a file opens, where you left it or the whole page; page layout (as the
    last file was, single page or continuous); ask before deleting markups; how soon recovery copies
    are kept (5 s, 30 s, 2 min after you stop changing a PDF, or off).
  - **Markups List** (Toolbars & panels): markups the list's filter leaves out shown, dimmed or hidden
    on the sheets too.
  - **Mouse & zoom:** the wheel zooms a single page and scrolls the continuous view (as before), or
    always zooms, or always scrolls; reverse the wheel; zoom step; closest zoom (3,200–12,800%); zoom
    in to search matches.
  - **Measure & units:** lengths, areas and volumes everywhere in the units you pick (or as each
    scale says). A markup set to its own units keeps them.
- **Each PDF keeps its Markups List order**: how you sort it (and the second sort), whether Groups is
  on, and which groups are folded. It's remembered on this computer as soon as you change it, and saved
  in the PDF the next time you save, so it opens that way on any computer.
- **Style pop-up: Compact or Labeled** (Preferences › Appearance; Compact to start): Compact is the same
  grid as the Details panel, one thin row per setting (Color, Line width, Line style, Highlight, Fill,
  Text size, Text color, Text style, Alignment) with its name on the left; each fill and the alignment
  is one button that opens its settings below the row. Labeled is the earlier layout.
- **Alignment › Pick a known station…**: when a sheet's centerline starts at an odd station (a match
  line), draw one alignment for the whole sheet, click Pick a known station…, click a station printed on
  the drawing (a 12+00 tick) and type it: PlanMark works out the start station (Reverse is respected).
- **Return in a dialog** presses its main (highlighted) button, such as OK, rather than Cancel.
- **Station labels update themselves**: when the alignment's start station or line changes, or a
  label's arrow is moved, its STA and offset are worked out again. A label whose text you've typed over
  stays as you wrote it. Labels placed before 0.6.112 are taken in too.
- **Compact Details, all the way**: no large text; the markup's kind is a small title, its main value
  (an alignment's name, a measurement) is a row, and help sentences become the section bar's tooltip.
- **No sliders in Details or the style pop-up**: line width, opacity, end size, marker size and stamp
  opacity are pull-downs of the usual values (a markup's own odd value is kept in the list).
- **Search panel**: search box and Search; where to search (This PDF, All open PDFs, the drawing set,
  Recent files, A folder… with Include subfolders); Options to search page text, file names, file
  properties (title, author, subject, keywords), form fields and markups (text, comments, subjects,
  labels), Match case, Whole words only; Results grouped by file. Click a result to go there (opening
  the file or switching tabs if need be; a markup is selected).
- **Flags panel** (right side bar, ⌥G): every flag in page order with its color, page and note;
  Previous / Next and Add flag.
- **Markups at the lower left**: the button where Settings was opens and closes the Markups List;
  Settings are in Preferences (⌘, or the menu's Settings…).
- **Recent files panel** (left side bar, ⌥A): the files opened lately with their folders, a filter box,
  the open ones marked; click one to open it (or go to its tab), or Open… for another.
- **Right-click a side bar**: Show ▸ every panel (icons and ⌥ keys, ticked when on a side bar), Hide the
  one right-clicked, Move to ▸ the left or right side bar, Icons only, Hide the side bars, Reset.
- **Markups List across the whole window**: it runs along the bottom under both side bars.
- **Review tab**: Summary moved to Markup files (Import, Export, Merge markups, Summary); the Reports
  group is now **Compare** (overlay a previous revision, red removed / green added). Tally was removed
  (a Legend's Count by does the same). One **Markups List** button opens and closes the list; the ribbon's
  second button for it, Markups, is gone.
- **Counts in the Markups List, one row per point**: a count of 12 hydrants is 12 rows, each 1 ea with its
  own page, coordinates and station, all under the count's own Subject; the Label column numbers them
  straight across the pages (counts with the same subject carry on from each other, always). Totals,
  groups and pay amounts add them up.
- **Select one count point**: click a dot on the sheet, or its row in the Markups List: just that point is
  picked (a ring around it, its row highlighted, Details › Selected point). Delete (or Remove this point)
  takes out only it; dragging moves only it.
- **Cloud Callout fill**: the clouds have their own fill, apart from the note box (Style pop-up › Cloud
  fill, or Details › Appearance): color, opacity, a hatch pattern, and Highlight (see-through like a
  highlighter, so the drawing under the cloud stays readable). The note's own fill is labelled Note fill.
- **Line types only on lines**: the water, sewer, gas… line types are offered for Line, Arrow,
  Polyline and Polylength; shapes get the plain styles only.
- **No border**: Rectangle, Ellipse, Polygon, Cloud, Area and Volume can have **No border** (Details ›
  Appearance › Style › None, or the style list's No border), leaving just the fill.
- **Measurement text color**: every measurement (Length, Polylength, Area, Volume, Count, Radius,
  Angle, Grade) can have its text in a different color from its lines: Details › Appearance › Text
  color (Same = the line color), or the Format tab's text color.

- **Windows title bar**: PlanMark's top bar is the window's title bar, as in Bluebeam: PlanMark,
  then File, Edit, View, Document, Batch, Tools, Window, Help, with command search and Minimize /
  Maximize / Close at its right (page navigation is under View › Navigation). The document tabs sit in
  a row above the drawing.
  Drag an empty part to move the window; double-click it to maximize. File › Settings › **Use the
  Windows Title Bar** goes back to the standard title bar and menu bar. Everything that's a setting is
  under File › Settings (Settings…, Ctrl+,; Snap Settings; Markup Columns; Ribbon Toolbar; Side Bars;
  Side Bar Buttons).

- **Tools on the side bars** (as in Bluebeam): drag any tool or command from the toolbar onto the left or right side bar, and a copy of it sits there, below the panel buttons; it
  stays in the toolbar too. Click it to use it. Drag it up or down to reorder, or onto the other bar.
  Right-click it › **Remove from side bar** or **Move to the other side bar**. Right-clicking a tool
  on the toolbar also offers **Add to the left / right side bar**.
- The toolbar starts at the left edge, so Select and Pan stay put when you change tabs. The Tool
  Library's side panel is now called **Library**.

## Updates

- **Mac**: a few seconds after it opens, PlanMark looks in the shared PlanMark folder (found by
  itself in OneDrive or another cloud folder, or chosen once) for a newer PlanMark-x.y.z.dmg and
  offers **Update Now / Later / Skip This Version**. Update Now quits PlanMark (asking about unsaved
  changes), puts the new version in place of the old one and opens it again. PlanMark › **Check for
  Updates…** checks any time, and lets you choose or change the folder.
- **Installing on Windows**: double-click the zip, then PlanMark.exe inside it (no need to Extract
  All): PlanMark finds the zip, unzips it to a temporary folder on the PC and installs from there.
  PlanMark never deletes anything while installing or updating.
- **Windows**: the same, from the folder it was installed from. If that folder has no PlanMark zips
  (unzipped from Downloads, say), it looks through OneDrive for them and keeps that folder. Help ›
  **Check for Updates…** › **Change Folder…** points it at the right folder by hand.

## Snap

- While you draw or measure, points snap to the drawing's linework (ends, corners, intersections,
  midpoints, lines) and to other markups' points. The **snap button** by the zoom controls
  turns it all on or off (⇧⌘F8 just the linework, ⇧⌘F7 just markups); it's highlighted while snap is on. Right-click it to choose PDF linework
  and markups separately (also in Settings). Hold ⌘ (Ctrl on Windows) to place one point freely.

## Page scales and viewports

- **Every page has its own scale**, used for anything measured outside a viewport. Nothing is drawn
  on the sheet for it. Set it from the scale box in the **Scales** panel, the scale readout next to Undo/Redo at the
  bottom (it shows the page's scale, or *No scale*), Tools › Measure › **Page scale…**, or the Measure
  toolbar's **Page scale**. Choose **This page**, **All pages** or a range like `1-5, 8`.
- **Viewports are only for parts of a sheet at another scale** (details, profiles, enlarged
  plans). Draw one with the Viewport tool (⌥⇧S). Inside it, its scale is used instead of the
  page's; nested viewports win.
- **The scale box** at the top of the Scales panel works on the page or on a viewport you pick
  under **For** (selecting a viewport picks it too): change the **Scale** and **Units** right
  there, **Calibrate…** from a known dimension, read the **Scale bar…**, or **More…** for a custom
  scale or separate horizontal and vertical scales. **No scale** removes it. **New viewport** draws
  one; **Show viewports** shows or hides their outlines. Below it, the viewports on the page showing.
- **Page scales** (at the top of the panel) lists the scales by page range (e.g. *Pages 1-8: 1" = 20'*); click one to change
  it, × to remove it.
- A PDF can have pages whose units aren't points (some very big sheets, `/UserUnit`): a scale means
  the same there, and one scale can go on such pages and ordinary ones together.
  - A scale picked or typed on one before PlanMark counted those units measures wrong. It never changes
    by itself: it's marked ⚠ by the page number and in the Scales panel, and **Check Takeoff** lists it
    as *Set this scale again*. Click it: the window says what OK changes (Undo puts it back).
  - One you *calibrated* there most likely measures right, and only its name is off: *Check this
    scale*. Verify Scale checks it on a length you know, and can put the name right.
  - The mark stays when the page is resized or stitched, and when the PDF is saved. Pay estimates,
    estimates, the assembly takeoff, the Excel link and the CSV and summary exports say when measurements at
    such a scale are in them, and exports (and making pay items from an estimate) ask first. That's every
    length, area, volume, dimension and radius or diameter they count. A linked Excel workbook isn't
    written until the scale is put right (see Excel link).
  - A calibrated scale kept in your saved scales from before isn't used on such a page: calibrate it again.
- Older files: a viewport covering the whole page (what *Whole-page scale* used to make, and how
  other PDF apps save a sheet's scale) opens as that page's scale. Smaller viewports stay viewports.
- Saved in the PDF the standard way, as a full-page viewport, so other PDF apps read the page's
  scale too.

## Keyboard shortcuts

PlanMark uses the usual keys of construction PDF apps, so hands trained elsewhere work here. On
Windows ⌘ is Ctrl and ⌥ is Alt. Help › **Keyboard Shortcuts** (⌘/, F1 on Windows) lists them all.

- **Esc** puts the tool down (back to Select), also right after changing a style. While a shape is
  half drawn, the first Esc cancels that shape and the second puts the tool down.
- **Tools** (not while typing in a box): V select, ⇧V pan, ⇧T select text, T text box, Q callout,
  H highlight, U underline, D strikethrough, ⇧R (or ⇧K) redact, ⇧A apply redactions, L line, A arrow,
  ⇧N polyline, ⇧P polygon, ⇧L dimension, R rectangle, E ellipse, C cloud, P pen, ⌥⇧H highlighter pen,
  K cloud callout, ⇧F flag, N note, S stamps, I image, G snapshot, ⇧G snapshot content, O offset,
  ⇧H link, X signature, ⌥⇧T edit PDF text, + / − zoom.
- **Measure:** ⌥⇧L (or M) length, ⌥⇧Q polylength, ⌥⇧A area, ⌥⇧V volume, ⌥⇧C count, ⌥⇧U / ⌥⇧D
  radius / diameter, ⌥⇧G angle, ⌥⇧O crop, ⌥⇧S viewport (scale).
- **View:** ⌘9 fit page, ⌘0 fit width, ⌘8 actual size, ⌘4 single page, ⌘5 continuous, ⌘2 split,
  ⇧⌘2 unsplit, ⌘R rulers, ⌘↩ present, ⌘→ / ⌘← next / previous page, Home / End first / last page,
  ⌥← back, ⌘I split on / off, ⇧⌘F8 snap to the drawing, ⇧⌘F7 snap to markups, F3 / ⇧F3 next /
  previous search result, F7 check spelling.
- **Markups:** ⌘J / ⇧⌘J bring forward / to front, ⌘[ / ⇧⌘[ send backward / to back, ⌥⌘L ⌥⌘E ⌥⌘R
  align left / center / right, ⌥⌘T ⌥⌘M ⌥⌘B align top / middle / bottom, ⇧⌘L lock, ⇧⌘C format
  painter, ⇧⌘V paste in place, ⌥⌘C copy with base point, ⌘G / ⇧⌘G group / ungroup.
- **Pages:** ⇧⌘N add pages, ⇧⌘I insert from a PDF, ⇧⌘X extract, ⇧⌘D delete, ⇧⌘R rotate, ⇧⌥= / ⇧⌥− rotate right / left, ⇧⌘O OCR,
  ⇧⌘M flatten, ⇧⌘U unflatten, ⌘B add bookmark (the pages picked in Pages, else the page showing).
- **Panels** (press again to close): ⌥L markups list, ⌥T pages, ⌥B bookmarks, ⌥P details, ⌥X tool
  library, ⌥Y layers, ⌥U scales, ⌥Q form fields, ⌥N links, ⌥1 search, ⌥2 drawing sets, ⌥4 signatures, ⌥C live session.
- PlanMark's own: ⌘K command search, ⌘L go to page, ⌘D duplicate, ⌥⌘[ / ⌥⌘] previous / next sheet
  in a set, ⇧⌘K compare revisions.

## Crosshair

- While you draw or measure, PlanMark shows its own crosshair. Settings › **Crosshair** picks
  Small (the system's), Crosshair, or **Full screen**: lines right across the view, as in AutoCAD.
- **…** beside it sets the size (how far the lines reach, 2–100% of the view), color (Automatic shows
  on white paper and the dark background alike, or Black, Red, Blue…), thickness, a box at the center
  and its size (4–40 pixels, like AutoCAD's pick box), and whether it also shows with the Select tool. It's part of Setup › Export.

## Draw to scale

Draw things at exact real-world sizes by typing them, at the scale of the viewport you're in
(Bluebeam calls this Sketch to Scale):
- **Lines and shapes drawn point by point** (Line, Arrow, Polyline, Length, Polylength, Area,
  Volume, Polygon, Cloud, Cloud Callout): click the first point, then **start typing a number**. A small
  box opens:
  - **Length:** `40`, `40'`, `12'-6"`, `6 1/2"`, `3.5 m` and so on. A bare number is in the
    scale's units.
  - **Angle** (optional): degrees counter-clockwise from the right, as the sheet is shown (0 is
    right, 90 is up). Leave it blank to go in the mouse's direction.
  - Press **Enter** to place the point, then keep going: type the next length, or click. The
    preview shows where it'll land as you type, and Esc closes the box.
- **Rectangle and Ellipse:** click once (don't drag), type the **width** and **height**, and
  press Enter. The shape is drawn right and down from the click.
- Separate horizontal and vertical (X/Y) scales are respected. With no scale where you start,
  lengths are paper inches.

- **Measurements box** (as in Bluebeam's Sketch to Scale): while drawing any line, shape or
  measurement, a small box rides beside the pointer with the side's live **length and angle** (0° right,
  90° up), or a box's **width and height** while dragging. Typing goes into it; **Enter with nothing
  typed** finishes the line or shape.
- **Ortho: F8** (as in CAD): lines go only across and up/down (90° steps); the box shows whether it's
  on. Shift alone still gives 45° steps.
- **Coordinates**: in the Length box, `@20,-10` (or `20,-10`) puts the next point 20 across and 10 down
  (negative: left / down), in the scale's units.

Example: a 40' × 25' pad with the Area tool is: click, `40` Enter, `25` Tab `90` Enter, `40`
Tab `180` Enter, then double-click to close. It reads 1,000 sq ft.

## Spell check

- Typing in a text box or callout, words not in the dictionary get a red wavy underline. Right-click one
  for fixes, **Add to Dictionary** or **Ignore**. Construction words and plan abbreviations (RFI, CMU,
  TYP, SWPPP, rebar, submittals, sawcut…) are already in it. Notes in capitals are checked too (VERIFIY
  is caught); words with numbers in them (W12x26, #4) and web or file addresses aren't checked.
- **Edit › Check Spelling (F7)** goes through every markup in the PDF, page by page: text, comments and
  your own replies. Ignore, Ignore All, Add to Dictionary, Change and Change All, as in Bluebeam; each
  change is one undo step. Locked markups are left alone.
- The dictionary is PlanMark's own (the same on Mac and Windows). Your added words are kept on your
  computer (Preferences › General › Spelling › Your dictionary). Nothing about spelling is saved in the
  PDF.

## Slip Sheet

- **Page › Slip Sheet…** (or Insert › Slip Sheet) puts new revisions of sheets in place of the old
  ones in the open PDF, as Bluebeam's Slip Sheet does. Add one or more PDFs with the new sheets; each
  new page is matched to an old one by **sheet number** (its page label or the number in the title
  block; A-101 matches A101) or by **page order**. Change any match in the list, or leave a page out;
  new sheets with no match go at the end.
- **Put each new page in front of its old one** (the default: the old page stays behind it, always
  stamped SUPERSEDED, its label marked "(superseded)"), or **replace** the old pages. A later slip
  sheet goes onto the sheet in use, not the old one behind it.
- Several revisions of one sheet at once (Rev 1 and Rev 2 together): the latest goes in front (by
  revision, else the file added last), each earlier one behind it, then the old page, every one of
  them stamped SUPERSEDED.
- The markups on each old sheet (and its scales) are copied onto the new one, lined up with the drawing
  if it moved on the sheet. If the drawing is bigger or smaller there (half size to full size, say), its
  scale changes with it, so your quantities stay the same; PlanMark tells you the new scale to check. On a
  sheet stretched more one way, curved sides become many short straight ones, and known coordinates are left off;
  a profile's known point is left off a sheet that's turned. PlanMark says so, for you to set them again. If the
  new sheet is another size and neither its words nor its lines show where the drawing went, PlanMark asks before
  it copies the markups, as they may land in the wrong place while the quantities still look right. A
  set's **Add drawings** does the same. Markups made in Bluebeam or Foxit come along too. Bookmarks, page labels
  and links that pointed at an old sheet point at its new revision. It's one undo step.
- **Totals count the new sheet only.** An old sheet kept behind it still has its markups, but they're left
  out of the pay estimate, the Estimate, legends that count every page, and the totals of the Markups List,
  the summary report and the Excel link, which say so where some are left out. The report marks their rows
  **Superseded sheet**. Filter the Markups List to the old sheet to see its own totals.
- For a drawing set whose sheets are separate files, use the Sets panel's **Add drawings** instead.

## Search the whole set

- With a set open, the Search panel (⌘F) has **Search in: This PDF / The whole set**. The whole set
  searches the current revision of every sheet; results are listed by sheet number. Click one (or
  Enter / ⇧Enter to step) and that sheet opens with the match highlighted.
- Scanned sheets are searchable once their text has been recognized (Content › Recognize text).

## Whole set as one PDF

- Sets panel **⋯ › Export set as one PDF…** (or right-click several selected sheets › **Export N sheets
  as one PDF…**): the current revision of every sheet, in the panel's order, in one PDF.
- Choose markups **drawn into the sheets** or **left out**, a **bookmark per sheet** (grouped like the
  panel) and **page numbers that are the sheet numbers** (C-1, C-2…).
- **⋯ › Print set…** prints the same thing, with signatures, form fields and other apps' markups drawn
  in (form fields print with markups left out too). **Size** is **Fit to paper**, **Shrink oversized
  only** (sheets that fit inside the paper's margins stay to scale; bigger ones, also those the same
  size as the paper, are made smaller to fit) or **Actual size**, which prints every sheet to scale and
  cuts off what doesn't fit. You pick the paper in the print window that opens next. PlanMark remembers
  the size. Sheets come from their saved files, so save first if a sheet has unsaved changes (the window
  says which).

## Photos on markups

- Select a markup › Details › **Photos › Add photos…** (JPEG, PNG or HEIC; big camera pictures are
  reduced to 2400 px). They're saved inside the PDF with the markup.
- A blue camera badge on the sheet marks markups with photos; click it (or a thumbnail in Details) to
  see the photo big, add a caption, step through them, **Save a copy…** or **Remove** it.
- The Markups List can show a **Photos** column (how many).

## Takeoff assemblies

> **Not in the interface for now** (since 0.6.82): the team doesn't use them, so the Assemblies buttons and the Details › Assembly card are hidden. The code and any assemblies saved in a PDF stay; `SHOW_ASSEMBLIES` in src/main.js brings them back.

Measure once, get the materials and the cost. An **assembly** is a recipe for one kind of
measurement: a stud wall from a length, a slab from an area, fixtures from a count.

- **Measure › Assemblies** makes and edits them. Start from a template (stud wall, concrete slab,
  chain-link fence, paint, light fixtures) or from scratch:
  - **Measures:** Length, Area, Volume or Count (which markups it can go on).
  - **Inputs:** numbers with defaults, like wall Height or stud Spacing. Each markup can change
    them for itself (a taller wall, a thicker slab).
  - **Parts:** each material with a **formula**, a unit, **waste %**, **round up to** (1 for whole
    sheets, 0.5 for half yards of concrete, 16 for 16-ft sticks) and a **unit cost**. A column
    shows what each formula gives for a sample (100 ft, 1,000 sq ft…), and a formula PlanMark can't
    work out turns red with the reason.
  - Formulas use `{Length}`, `{Area}`, `{Perimeter}`, `{Volume}`, `{Depth}` (ft, sq ft, cu ft; m, m², m³
    on a metric drawing), `{Count}` and the inputs by name, with `+ - * / ^`, parentheses, `ceil()`,
    `floor()`, `round()`, `roundup(x, step)`, `min()`, `max()`. Studs at 16" on center:
    `ceil({Length} * 12 / {Spacing}) + 1`.
  - **Import / Export** shares your assemblies as a file (with Riley, say).
- **On a measurement:** select it, and in Details › **Assembly** pick one. Details shows each part's
  quantity (with waste) and the cost, and the inputs to change for this markup.
- **Measure › Assembly takeoff** adds it all up for this PDF or the whole set: each part's
  quantity, with waste, and the **order** quantity rounded up once on the total (not per markup;
  use `ceil()` in a formula for things that round per run, like fence posts), with cost and a
  grand total. **Export CSV**, **Export Excel** or **Export PDF**. **Price in Estimate…** opens the
  Estimate, where an assembly's cost per unit becomes its rate.
- Your assemblies are kept on this computer for every PDF. A PDF saves a copy of the ones its
  markups use, so whoever opens it gets them too. The Markups list has an **Assembly** column.

## Estimates (priced bids)

**Measure › Estimate** turns the takeoff into a bid, for this PDF or the whole set (with a set open
and one of its sheets showing, the estimate is kept with the set; otherwise it's saved in the PDF).

- **+ From the takeoff…** lists what's measured: every assembly, and every subject of each kind
  (e.g. all "Water" lengths, all "Fire hydrant" counts). Tick what to price. Their quantities stay
  live as you measure; pick the unit (LF, SY, CY, AC…) and it converts. An assembly's rate is its
  cost per unit unless you type one.
- **+ Item** for things you type: mobilization, permits, a lump sum (no quantity = 1).
- **Section** groups rows (type a new one, or pick one used before); ↑ ↓ reorder.
- **+ Markup line** under the subtotal: a percent (overhead, profit, tax, each a percent of everything
  above it) or a fixed amount (a bond). Overhead 10% and profit 10% to start.
- Project, client, estimate number, date, prepared by, and notes / exclusions for the quote.
- **Export PDF quote**: your company name, address and logo at the top (**Company & logo…**, kept on
  this computer), the items (or **section totals only**), subtotal, markups, total and notes.
- **Export Excel**: a real workbook with live formulas (amount = quantity × rate, section totals,
  markups and the total), and a **Takeoff** sheet listing the measurements behind each row.
- **Use as pay items…**: won the job? The rows become the contract's pay items (optionally with the
  overhead and profit spread into the unit prices so they add up to the bid), ready for pay estimates.

## Excel link (takeoff workbook, both ways)

- **Measure › Excel link** (or File › Export › Excel Link): **Link to a new workbook…** saves the
  takeoff as an .xlsx that stays tied to this PDF (the PDF must be saved first; desktop app only).
  A **Takeoff** sheet has one row per length, polylength, area, volume and count (ID, page, type,
  subject, label, quantity, unit, perimeter, depth, layer, status, assigned to, comment, and your
  markup columns), and a **Totals** sheet adds them up by subject and unit with live formulas.
  A markup on an old sheet that Slip Sheet kept stays in Takeoff with your notes, but its unit says
  **(superseded)**, so Totals don't count it again. A formula of your own that adds up the whole
  Quantity column still does.
  Excel takes **Pipe** and **PIPE** for the same, so they're one line in Totals. A workbook that already had a
  line for each keeps both, with the second at 0.
- **PlanMark → Excel**: when markups change (drawn, moved, edited, undone), the workbook is written
  again a moment later. Excel can't take outside changes into a workbook it has open, so while it's
  open there PlanMark waits (the chip at the bottom says **Excel: close to update**) and writes it
  once it's closed.
- **A scale to check**: while measurements are at a scale that isn't what it's called (marked ⚠, see
  Page scales), PlanMark leaves the workbook as it is, and the chip says **Excel: check the scale**.
  What you save in Excel still comes in. Put the scale right and the workbook is updated by itself. Or click
  the chip › **Update the workbook anyway**: that's for those quantities as they are now, so PlanMark
  stops again when one of them changes, or when the PDF is opened again.
- **Changed on the way**: an update being made when you edit, undo, unlink or bring another PDF to the front is
  dropped before it's saved, and made again from what's there then (once it's being saved, that one finishes).
- **Excel → PlanMark**: save the workbook in Excel and, within a few seconds, changes to its yellow
  columns (Subject, Label, Depth for volumes, Layer, Status, Assigned to, Comment, your markup
  columns) go onto the markups as one undo step. Quantities always come from the drawing. A hidden
  **PlanMark link** sheet keeps what PlanMark last wrote, so only what you changed is taken.
  Save the PDF to keep them there. If you close it without saving, they stay in the workbook and come in
  again when you open the PDF on that computer, unless you've changed the same thing in PlanMark since. A
  signed or locked PDF can't take them: PlanMark says so, and leaves the workbook as it is.
- Kept as you left them: your own sheets, columns to the right of PlanMark's, formatting, column
  widths and a sort (each markup keeps its row; new ones go at the end; one deleted here stays,
  marked **Deleted in PlanMark**). Deleting a row in Excel doesn't delete the markup.
- Pages copied or combined in another app can carry two markups of the same name (ID) in one PDF. PlanMark gives
  the second one an ID of its own when the PDF opens, so each has its row and both are in Totals.
  (Starting a live session on such a PDF saves it first, and everyone who joins needs this version or later. One started by an older PlanMark can't be joined: PlanMark
  says so, and that the host needs to update and start it again.)
- If PlanMark's columns are moved or renamed in Excel, it stops writing and says so (reading still
  works). **Link to an existing one…** picks up a workbook linked before (another computer, or after
  Unlink). Links are remembered per computer.

## Pay items and pay estimates

- **Review › Pay items**: the contract's bid schedule (Item, Description, Unit, Unit price, Contract
  quantity). Copy the rows in Excel and paste them in; PlanMark finds the columns by their headings.
  With a set open they belong to the set (one schedule for every sheet); otherwise to the PDF.
- Select a takeoff (length, polylength, area, volume or count) › Details › **Pay item**, and the
  month it was **Installed** (defaults to this month). Its quantity converts to the item's unit
  (sq ft → SY, cu ft → CY, m → LF…). A length on an SY item, or items in LS/TON, don't add up.
- **Review › Pay estimate**: per item, quantity and amount **this month** and **to date**, % of the
  contract quantity (over 100% in red), and totals, for this PDF or the whole set. Export CSV, Excel or PDF.
  The exports wait until every sheet's file has been read.
- Markups List columns **Pay item**, **Pay qty** and **Installed**.
- Bluebeam's **Pay Item** column offers the same item numbers. Save a set's PDF without its set open and
  its list stays as it is, plus any item you used. Take every pay item out and the list keeps only the
  items still on markups, the next time each PDF is saved.

## RFIs, submittals and change orders on the sheets

**Review › RFIs & submittals** keeps one list of a project's RFIs, submittals and change orders, each pinned on the
sheets it touches. With a drawing set open the list belongs to the set, for all its sheets. A PDF that isn't in the set
has its own.

- **RFI pin** (Markup tools, or right-click the page): click the spot, then make a new item or pick one that's in the list.
  One item can have pins on many sheets, or none. RFIs are blue, submittals green and change orders orange. A solid pin
  is still open. A white one with a check is closed.
- **An item** has a number, title, status, who has it, dates, notes and a PDF of its own (the PDF stays in its folder,
  and PlanMark remembers where). An RFI or submittal can say which change order it led to. A change order has an amount,
  and can open its Plan change. Double-click a pin to see its item in Details.
  **Open…** there shows the whole item, with every sheet it's on.
- **The list** shows what's still open, closed, overdue or not on a sheet. Click a sheet to go to the pin.
- **Change a status once** and every pin follows in PlanMark. Pins in PDFs that aren't open say the old status in other
  apps until you click **Update pins**. In Bluebeam and Foxit a pin is an ordinary markup whose note has its number,
  title, status, who has it and due date. Notes, amounts and documents stay in the list.
- **A note changed in another app** (a new status line in it, say) doesn't change the list. What was typed becomes the pin's comment, and the list names
  the pin so you can set the status yourself.
- **New revisions:** pins are copied to the same spots with the other markups (Slip Sheet, or a set's Add drawings). You
  can also copy only the pins. Check them on the new sheet.
- **Import log…** brings in the log you keep in Excel (.xlsx with the log on its first sheet, or .csv). Items are matched
  by kind and number, so the same log can come in again. If two items have that number, neither is
  changed unless the title says which, and PlanMark names them. Empty cells change nothing. A date that can't be read is added
  to the item's notes. Before anything goes in, PlanMark names the items whose notes the log replaces, and says which of
  the log's own statuses it counts as closed. One that only partly says so ("Approved, resubmit") counts as open. **Export Excel** and **Export PDF**
  save the list as it's shown, and say so when that's only part of it.
- **As-built closeout** names open items on their sheets. **Export set as one PDF** can add the list as its last pages.
- **Where it's kept:** in the set file, or in the PDF that has no set. If a PDF with its own list is in the set, its items
  follow the set's. A PDF's own list goes along when you send that
  PDF. A Bluebeam set (.bex) can't hold a list.
- **Redacting** a pin with the markups also takes its item's title, names, notes and document out of a PDF's own list. A set's
  list isn't redacted: the Apply window says so.
- The list can't be changed during a live session. Undo works on a PDF's own list, not on a set's.
- It sends nothing to anyone, and doesn't take the place of the agency's official log.

## Plan changes, priced for a change order

**Review › Plan change** compares the quantities before and after a new revision and prices the difference
at the bid prices. It needs pay items, with takeoffs on them (see above).

- **The quantities before are kept by themselves** when a new revision goes in over a sheet with takeoffs on
  it: with **Page › Slip Sheet**, or **Add drawings** in the Sets panel. They don't move afterwards,
  whatever you change or delete on the old sheet. Then bring the takeoffs on the new sheet up to date.
- **New…** makes one from old sheets that are still there behind their new ones (for revisions that went in
  before), or keeps the quantities as they are now, before you change them by hand.
- **A. Contract items:** each item's quantity before, after, the change, and the change × the bid price.
- **B. Work with no bid item:** takeoffs with no pay item show here by themselves. Type your estimate and
  the agreed price for each; work with no agreed price isn't in the total. **Add work** adds a line for
  something that isn't drawn. **Leave out** takes one out of the change.
  It stays in the unit it was measured or priced in, also when a sheet's scale is changed to meters or feet later.
- **C. Check against the bid quantities:** bid quantity + earlier approved changes + this one. Type your
  contract's limit (often 25%) and items past it are pointed out. Whether the price changes is up to the
  contract. Leave Contract quantity in Pay Items as it was bid: approved changes are added here.
- Tick **Approved** once it is: its quantities and prices stay as they are then, and it counts in the next
  ones' check. A change that isn't approved when a still newer revision goes in keeps what it had.
- It also says when more was already installed than the new quantity, and which measurements it couldn't count.
- **Measure the old sheets again…**: after you put right a takeoff or a scale on the old sheet.
- **Export PDF** makes the change order backup: the cost, the check, each sheet before and after with the
  changed work in color, what moved (red and green), and every measurement behind the numbers.
  "Not counted" there means that side couldn't be measured (no scale on that sheet, say).
- Saved in the PDF, or in the set for a set's sheets. In a PDF each edit can be undone. During a live session
  they can be looked at, not changed. Bluebeam and Foxit don't show them. **Export set as one PDF**
  doesn't carry them: they stay with the set.
- Redacting also takes out the names and shapes kept of markups under the redaction, and what was typed as
  the name of that work, also where other takeoffs of the same work are left. The quantities and prices
  stay, and so do titles, reasons and work added by hand: check those yourself. A drawing set is a file of its own, and isn't
  redacted: the Apply window says so when the set's plan changes keep something from those sheets.
- If an item's unit is changed after a change was approved, that change is converted for the check (LF to M,
  SF to SY). When it can't be (LF to EA), the check says so.
- Plan changes that this version can't read are left in the PDF or the set as they are, and none is added. Only a
  redaction takes them out, all of them, and it asks first.

## Issues

- In a markup's **Details › Review**: **Status** (now also **Open** and **In progress**), **Assigned to**
  (names you've used before are suggested) and **Due** date. The Markups List can show **Assigned to**
  and **Due** columns.
- **Review › Issues** lists every markup with a status, an assignee or a due date, for **this PDF** or
  **the whole set** (sheets that aren't open are read from their files). Filter by status (default:
  not done yet), person, overdue only, or search. Overdue dates are red. Click a row to open that
  sheet with the markup selected. **Export CSV** or **Export PDF** saves what's shown.
- **All comments** adds every markup with words on it (text, a comment, replies), not just those
  with a status, an assignee or a due date: the full comment register.
- **Export Excel** saves the comments shown as a workbook: one row each (ID, sheet, subject, comment,
  status, assigned to, due, author, replies so far), with empty **Response**, **Response by** and
  **New status** columns for the reviewer or designer to fill in.
- **Import responses…** reads that workbook (or a CSV of it) back: each response becomes a reply on
  its markup (by the name in Response by) and New status is set (Open, In progress, Accepted,
  Rejected, Cancelled, Completed; Closed, Resolved or Done count as Completed), so the PDF carries
  the conversation. Rows are matched by ID; for a whole set, import into each sheet's PDF (rows for
  other sheets are skipped and counted). Importing twice doesn't add a reply twice.
- **Close-out:** with Status on *Not done yet*, the line under the list says what's still open on
  each sheet (e.g. *open: C-101 (3), C-104 (1)*); Export PDF prints it.

## Northing and easting

- Select a plan's viewport › **Coordinates…**, click a point whose northing and easting you know
  (control point, monument, property corner) and type them in; then a second one, far from the
  first. PlanMark works out the plan's rotation too, and warns if the two points disagree with the
  viewport's scale (often northing/easting typed the wrong way round).
- Pointing inside that viewport shows **N … E …** next to the pointer.
- **N/E label** tool: click a point to drop a callout with its coordinates.
- Markups List columns **Northing** and **Easting**.
- **Review › Export points**: every Count marker and N/E / station label point as a PNEZD point
  file (Point, Northing, Easting, Elevation, Description) for a survey crew or CAD.

## Stations and offsets

- **Alignment** tool (Measure): click along a road's centerline in the direction stations increase,
  double-click to finish, then name it and give its **start station** (10+00). It has to be inside a
  viewport with a scale. Any Polylength can be made an alignment too (Details › Alignment). An alignment is a reference line, not a quantity: it's labeled with its name, and its Details show only its name, start and end stations, direction, Alignment… and **Not an alignment** (no slope, units, pay item or assembly).
- Pointing anywhere on that sheet shows **STA 14+32.50, 18.20' RT** (left/right looking up-station)
  next to the pointer, from the nearest alignment.
- **Station label** tool: click a point to drop a callout with its station and offset.
- The Markups List can show **Station** and **Offset** columns for every markup (sort and filter by
  them), from the middle of each markup.

## Reading profiles

- Give the profile a viewport with **separate horizontal and vertical scales** (e.g. H 1" = 20', V 1" = 2').
- **Grade** tool (Measure): drag along a profile line for its grade, e.g. **+2.35%**, in the
  direction of increasing station; Details also says how much it rises or drops over what length.
- **Profile datum…** (select the viewport): click a point whose station and elevation you know and
  type them in (12+50, 118.50). Then the Grade line labels its ends with station and elevation,
  and the pointer shows **STA / EL** wherever it is over that profile.

## Scale from a scale bar

- In the scale window (new viewport, or **Change scale…**), **Use the scale bar…**, then drag along the
  sheet's graphic scale bar from one numbered mark to another (e.g. 0 to 40). PlanMark reads the two
  numbers and the unit (FEET, M…) and fills in the length; check it and press OK. On scans with no
  text, the Mac app reads the numbers with text recognition. Handy when a sheet was printed or
  scanned at a different size, so its written scale is wrong but its bar is still right.

## Read the scales off every sheet

**Measure › Read scales** reads the scale written on each sheet (the one in the title block, or the one
used most) and sets them all as page scales at once. Each sheet's row shows its paper size, the scale
found (and others on it, such as details, which need viewports), what will be set, and the scale it
has now. A sheet printed **half size** (an 11×17 of a 22×34 or 24×36 set) measures at twice its written
scale: PlanMark marks it when the sheet says so (HALF SIZE, REDUCED, 22X34…), or pick Half size for
any row, or *All 11×17 sheets are half size*. Untick a row to leave that page alone; sheets with no
scale note, "NTS", or no text (scans: run Recognize text first) are left as they are. Check one
dimension with Verify scale afterwards.

## Checking scales and takeoffs

- **Verify scale** (Measure › Verify scale, or Tools › Measure): drag along a dimension line,
  tick to tick (snapping helps).
  - PlanMark reads the dimension written beside it (25'-0", 150.00', 3.50 m, 1500 mm, 120 LF) from
    the page's text, or from OCR text on scans; if it can't find one, or picks the wrong one, type
    it or click one of the others it found.
  - With a scale there, it says what the line measures at that scale and whether it checks out
    (within 1.5%). If not, it says how far off it is and offers the **nearest standard scale** or
    the **exact** (calibrated) one. With no scale yet, it offers to set one for the whole page.
  - Using one changes that viewport's scale, and every measurement in it updates. With separate
    X/Y scales, a mostly horizontal line checks the horizontal scale, a vertical line the vertical one.
  - If the nearest standard scale is the one already set, the line is probably a little short of
    the ticks: zoom in, snap, and try again before changing anything.
- **Check takeoff** (Measure › Check takeoff, Tools › Check Takeoff…): a list of things worth a
  second look. It stays open while you work; click a row to go to that markup (both, for a pair);
  **Check again** refreshes it.
  - **No scale:** a measurement where there's no scale, so it's in paper inches.
  - **Crosses scales:** a measurement that starts in one viewport and runs into another scale (or
    none). All of it is measured at the scale where it starts.
  - **Counted twice?** Areas (or volumes) that overlap by more than 5% of the smaller one, two
    lengths on top of each other, or count markers on the same spot.
  - **No depth / Zero size:** a volume with no depth, or a measurement of 0.
  - **Scale disagrees / Not to scale:** the scale written on the drawing inside a viewport
    (1" = 20', 1/4" = 1'-0", 1:500, NTS) doesn't match the viewport's scale. A sheet with details at
    several scales passes as long as the viewport matches one of them; notes inside a smaller
    viewport count for that one only.

## Redaction (true removal)

Redaction **removes** content from the file; it doesn't just cover it. It works in two steps, like
Drawboard PDF and Bluebeam:

1. **Mark.** Use the **Redact** tool (Markup tab). Drag along text to mark it, snapped to whole
   characters (click to mark a line), or drag a box from empty space to mark an area: text, linework,
   images, anything. A drag that leaves the text it started on marks a box too,
   so what's marked is always where you dragged. ⌥-drag (Alt on Windows) always marks a box. You can
   also select text with the Select Text tool and choose **Redact** from its menu, or find text in **Search**, check the matches you want and press the **Redact** button
   under the results (handy for a name or number that appears on many sheets). Marks show as dashed outlines; nothing has been removed
   yet. Pick the box color in the style bar.
2. **Apply.** The bar at the top shows how many are marked. Use the eye to **preview** them as
   solid boxes, then press **Apply…** (or *Apply this one…* in Details) and confirm. You can put
   optional text on the boxes (e.g. "REDACTED").

What applying does on each page:
- **Text:** every character under an area box is deleted from the page. For text marks, the
  characters whose middle is inside the mark are deleted and the box shrinks to fit them. The
  text on either side stays exactly where it was. Deleted text can't be searched, selected,
  copied or extracted. That includes text no one sees, such as the rest of a sheet inside a pasted snapshot,
  however deep it's nested, text with no size, and text past the edge of the sheet.
- **Linework:** lines and shapes crossing a box are cut at its edges (filled shapes get a hole),
  so no coordinates under the box remain. A line counts as wide as it's drawn. Hatching outside the box
  stays as it was.
- **Shading** (colors that run into each other): shading made of points loses the ones under the box, and
  a plain gradient is cut at the box's edge, along with the colors in its table that only showed there. If a shaded picture can't be cut, PlanMark says so and redacts nothing.
- **Images** (e.g. scanned sheets): the pixels under the box are painted over and the image is
  saved anew.
- **Copies you can't see:** a drawing or picture can be in the PDF more than once, with part of it hidden (as in
  pasted snapshots), be see-through or on a hidden layer, or be listed in the file without showing anywhere. The hidden parts of anything a
  box took something from go too, on the other pages as well, and so do the drawings a redacted PDF
  lists but never shows. That includes the drawings of letters in fonts a PDF draws itself, unless the letter
  still shows somewhere. If the same drawing also shows in full somewhere else, it stays there, and the message
  names the page so you can mark it too. (A picture saved a second time as another kind of image, such as
  a JPEG next to a PNG, isn't known to be the same.)
- **Everything else over a box:** markups, comments and form fields are deleted (PlanMark markups
  only if that option is ticked, and only those a box touches where they're drawn, or inside their fill:
  a long line passing nearby stays). The window says how many before you apply, and the message after
  says how many went, and how many at or around the boxes stayed and may need a look (a note, name or Subject of theirs may
  repeat what you redacted). A count's name shown beside a deleted marker doesn't come up again
  over the box. So are the page thumbnail, other apps' hidden editing data
  (/PieceInfo), and accessibility or alternate text that could repeat what was removed.
- **Words across the edge of a box:** an area box takes every letter it touches, whole. The Apply window
  names the words that would lose letters, so you can cancel and move the edge first.
- **A check both ways:** before anything changes, PlanMark reads the redacted pages again. Every letter
  outside the boxes must be where it was (within a point), the drawing there must look the same, and no text, lines or picture may be left
  under a box. If not, or if a copy is kept somewhere PlanMark can't clean, nothing is
  redacted, the PDF stays as it was, and the message says why.
- **What it doesn't do:** parts of a sheet hidden by a crop stay, because taking the crop off shows them again. The same words
  typed somewhere else, or hidden under a white shape away from the boxes, aren't looked for: use
  **Search** to find and mark them. A redacted page's flattened markups can't be unflattened afterwards.
- **Leftovers:** objects nothing uses any more (the original images, drawings, old copies of
  the page) are swept out of the file.

Two boxes in the Apply window are ticked to start with, each time:
- **Also remove hidden information:** the whole PDF's properties (title, author, subject, keywords and
  other metadata), bookmarks and attached files (those pinned to a page, opened by a link or played in
  the page too), since any of them can repeat what you redacted. Links to an attached file stop working. Untick
  it to keep the bookmarks, and check those three yourself before you send the PDF. It doesn't look for
  the redacted words elsewhere: other pages, page labels, layer names, and markups away from the boxes
  (with their authors) stay, and so do the pay items and estimate saved in the PDF.
- **Save as a new file:** once the redactions are applied, Save As opens with a name such as
  `Plan_Redacted.pdf`, so the original stays as it is. (Not offered while other marks are still to be
  applied, or for a project's drawing.)

You can undo while the file is open. The saved PDF doesn't hold what was removed. If you save over the
original instead of making a new file, the unredacted version is still on your computer in **File ›
Previous Versions** (see **Keeping your work safe**), and OneDrive may keep one in its version history.
Neither is part of the PDF you send. If you save with marks that aren't
applied yet, PlanMark warns you. The marks are saved as standard redaction annotations, so you
can apply them later here or in Acrobat.

## Right-click on the page

Right-click anywhere that isn't a markup (as in Bluebeam):
- **Paste** (at that spot), **Add Note** (a sticky note; its text is in Details, saved as a
  standard PDF note so Acrobat and Bluebeam show it), **Add Bookmark**, **Add Flag Here**, **Next / Previous Flag**
  (see Flags below).
- **Next / Previous Page**, **Select All** (markups on the page), **Select All Text** (then
  highlight, copy…), **Deselect All Text**, **Print…**
- **Look Up “word”** (the Mac's Dictionary) and **Search “word”** for the word right under the
  pointer; greyed out anywhere else.

## Right-click on a markup

**Create Similar** picks up the tool that draws that kind of markup, set to draw more like it: its look,
subject, label, comment, layer and pay item. The tool's own default style doesn't change. **⇧Space** with
the Select tool steps through markups stacked under the pointer, top to bottom.

As in Bluebeam: **Cut, Copy, Paste, Multiply…, Format Painter** (⇧⌘C: click other markups to
give them this look; Esc ends it), **Delete**, **Open Pop-Up Note** (its comment), **Layer ▸**,
**Order ▸** (to front, forward, backward, to back), **Alignment ▸** (with two or more selected:
left, centre, right, top, middle, bottom; distribute with three or more), **Edit Action…** (links),
**Flatten**, **Lock** (⇧⌘L: can't be moved, changed or deleted until unlocked), **Hide** (off the
page; still in the Markups list, where right-click › Show brings it back), **Legend ▸**, **Reply**,
**Set Status ▸**, **Check** (a ✓ in the Markups list), **Add to Library ▸**, **Set as Default Style**
(new markups of that kind get this markup's whole look from now on: line and text colors, widths, line
style, fill, text size, alignment, bold/italic/underline, arrowheads), **Reset Default Style** (back
to the usual look), **Apply to Pages…** (copies at the same spot on other
pages: all, 2-5, 8…), **Properties**. Lock and Hide are saved as the PDF's own flags, so other apps
respect them. (Bluebeam's Capture isn't there.)

## PDF content: select, move, turn, copy, recolor

The **Content** tab works on the drawing itself (not markups):
- **Select content:** drag a box around part of the drawing (or, with **Polygon** on, click its
  outline). Then **drag it** to move it, or use **Edit**: **Turn left / right** (a quarter turn about
  its middle), **Flip across / up/down**, **Copy**, **Cut**, **Delete**, or **Make markups** (its
  linework becomes lines, polylines and polygons, joined where they meet, and its text becomes text
  boxes, to edit with the Modify tab; they're taken out of the drawing). Moving, turning and
  flipping keep it as the PDF's own content, sharp. Esc lets the selection go. All of it undoes.
- **Text / Graphics / Images** filters: what Select content (and Copy, Cut, Delete) takes: e.g. just
  the text, to move a label off a line without moving the line.
- **Text › Edit text**, **Redact › Redact** and **Apply** (moved here from the Home and Markup tabs).
- **Recolor:** makes the drawing on this page, all pages or a range one color (e.g. gray, so markups
  stand out when printed). White stays white; pictures, gradients and patterns keep their colors.
- **Unflatten:** brings flattened markups back as markups.
- **Snapshot (G)** copies an area as it shows. The older content tools (Snapshot content ⇧G, Cut
  content, Erase content) still work from their keys and the command search; Select content plus
  Copy / Cut / Delete does the same from the tab.

Drag a box with each, or switch **Shape**
to **Polygon** and click the corners of any shape (click the first point, or double-click, to
finish). A polygon's edges are exact: the copy is clipped to it, and an erase removes the text and
linework inside it and clips the drawing at its edges.
- **Snapshot (G):** copies the area, markups and all, as they show on screen (Highlight shapes stay
  see-through; markups on hidden layers are left out). Pasted in PlanMark it's the drawing itself, so it
  stays sharp at any size and zoom, hatching and slanted outlines too, and it holds nothing from outside
  the area. Pasted in any other app (Mail, Word, Messages) it's a picture, about 200 dpi.
  - Now and then PlanMark can't be sure it can copy something exactly (an outline that crosses itself, a
    pattern with words in it that only partly shows). It then keeps a picture, says so, and that one blurs
    if it's made much bigger.
  - A letter that the edge of the area runs through is left out. A scan is only as sharp as the scan is.
  - Snapshots kept as a picture by an older version stay that way: take them again to get them sharp.
- **Snapshot content (⇧G):** copies the area's own linework and text (not a picture), so it stays
  sharp at any zoom and prints as vectors.
- **Cut content:** copies the area's content, then removes it from the page; paste it elsewhere to
  move part of a drawing.
- **Erase content:** removes the linework, text and image pixels inside the area for good (the
  same removal as redaction, without the black box). Markups and form fields stay.
- After one snapshot (or Snapshot content / Cut content) the tool goes back to Select, unless Tool
  lock is on, and **a see-through copy follows the pointer: click to place it**. Near where it came
  from it snaps into exactly the same spot, on that sheet or any other, which is handy for carrying
  a detail onto the same place on a revised sheet. Esc leaves it on the clipboard for ⌘V.
- A pasted snapshot (⌘V at the pointer, ⇧⌘V in place) comes in selected, with Select on, as a
  stamp: drag it to move it, drag a corner to resize it (it keeps its proportions), delete it, or
  right-click › **Flatten** to make it part of the page. All of these can be undone.
- Markups and pictures placed by other apps (e.g. an image pasted in Bluebeam) can be flattened
  too: right-click › Flatten, or Flatten in Details.

## Edit PDF text

The **Edit PDF text** tool (X, next to Select) changes the drawing's own text, not a markup.
- **Using it:** hover to see the text, then click it. You type right on the page, over the
  old text, at its size and angle; a small bar above has the font and color. Enter, Apply or
  clicking elsewhere (including on the next line to edit) applies; Esc cancels. An empty box
  deletes the text. Undoable.
- **Picking text:** a click takes the whole paragraph: the lines above and below that share the
  size, alignment (left, centred or right) and line spacing. **⌥-click** takes just one line.
  In a bulleted or numbered list (•, –, 1., a), (iv) …) each item is its own paragraph: a click
  takes that item and its wrapped lines, not the whole list.
  Lines are found even when the PDF wrote them in pieces (kerned titles, CAD text written word by
  word).
- **Paragraphs:** Return starts a new line (⌘Return applies). Lines you add continue at the same
  spacing, deleted lines go, centred and right-aligned lines stay that way, and lines you didn't
  change are left exactly as they were.
  - **Reflow** (on by default for wrapped notes) rewraps the paragraph to its width as you type;
    turn it off to place the line breaks yourself.
- **How it works:** the original text is removed from the page, not covered up. Text after it on the
  same line stays exactly where it was. The new text goes at the same position, size, angle, letter
  and word spacing, and color.
- **Fonts:**
  - By default the new text is drawn in **the PDF's own font**, so it matches the rest of the
    sheet. PDFs often hold only the letters they use (a subset); the bar says which letters you've
    typed aren't in the file's copy. Those come from the installed copy of the font when your Mac
    has it (e.g. Arial), otherwise from the closest standard PDF font (Helvetica, Times or Courier,
    keeping bold and italic).
  - You can also pick any installed .ttf/.otf font, or a standard font, for the whole line. Font
    collections (.ttc) aren't supported yet.
  - Installed fonts work in the Mac and Windows apps; the browser version offers the standard fonts.
- **OCR text:** works on invisible OCR text too, which is handy for fixing recognition mistakes.
  It stays invisible and searchable.
- **Grouped objects:** text inside grouped objects (form XObjects) can be edited too, such as markups
  another app flattened into the drawing, stamps and title-block blocks. PlanMark edits a private copy
  of that object, so the same object on other sheets stays as it was.

## Search & OCR

- **Search** (⌘F, or the Search tab) finds text on every sheet. Matches are highlighted until you click on the
  drawing (they stay listed in the Search tab; ⌘G shows the next one again).
  - Matches are highlighted, and Enter / ⇧Enter (or ⌘G / ⇧⌘G) steps through them. So do ↓ / ↑,
    in the find box or after clicking a match in the list.
  - The find box and the match arrows stay at the top of the panel while the list scrolls.
  - It zooms in on small drawing text.
  - Options: match case, whole words. Any kind of dash matches any other (a non-breaking hyphen in
    "21‑2.02F" is found by typing 21-2.02F), and a word the PDF stores in pieces is still found.
  - The list shows each match in context.
  - **Check the matches, then mark them (as in Bluebeam's Search panel):** every match has a check
    box, all unchecked to begin with, so nothing is marked by accident. Tick the ones you want
    (Shift-click a box to check or clear a run of them; Space ticks the one picked in the list; the
    box above the list checks or clears them all; checked matches get a colored edge in the list
    and an outline on the page). Then press **Highlight**, **Underline**, **Squiggly**,
    **Strikethrough** or **Redact** to mark the checked matches on this PDF's pages. **Count** puts a
    count marker on each one, named after what you searched for; **Link** makes each one a link
    (to a page, a sheet of the set, or a web address). The trash can clears the results. They are standard text markups (Highlight with
    QuadPoints, and so on), so Bluebeam and Foxit show and edit them like their own. A match already
    marked that way isn't marked twice. One Undo takes the whole batch back. The new markups are
    left selected, so the Style bar or Details can change all of them at once.
  - **Markup look** (under the buttons, remembered): the color, opacity (highlights), subject,
    comment and layer the markups made from the matches get, as Bluebeam's search markups can be
    set. Left as "Tool's own", each takes its tool's usual look. A highlight's opacity is saved as
    its Opacity (/CA), where Bluebeam and Foxit keep it. Details shows (and changes) a selected
    highlight's **Opacity**, for one or many at once.
  - **Replace with…:** type the new words and press **Replace**. Checked matches in markups (text
    boxes, callouts, comments, subjects, labels, replies) get the new words, keeping bold or italic
    words as they were. Checked matches in the page text get a **Replace Text** markup (crossed
    out, with the new words), the way Bluebeam and Acrobat propose a change: the PDF's own words
    aren't changed (use Edit Text for that). Locked or hidden markups are left alone.
- **Recognize text (OCR)…** (Search tab, or the Tools menu; ⇧⌘O, Ctrl+Shift+O on Windows) reads
  scanned sheets with your computer's built-in text recognition (macOS and Windows). Nothing is
  uploaded.
  - **Pages:** this page, pages without searchable text, or all pages.
  - **Large sheets** are read in overlapping tiles at 220 dpi, so small dimension text is caught.
    An optional second pass reads vertical text.
  - **Saved as an invisible text layer** in the PDF, so the sheet becomes searchable and selectable
    in Bluebeam, Preview and Acrobat as well. Running OCR again replaces the earlier layer. Undoable.
  - **Lined up with the letters:** each line's height and baseline are measured from the scan's ink
    (the recognizer's own box is loose), so highlights and text selection cover the words. Pages
    OCR'd before 0.4.88 can be run again to line them up.
  - **Mac and Windows apps only.** A web browser can't reach the computer's text recognition, but
    search works everywhere.
- **Sample:** try `samples/scanned-sample.pdf`, an image-only scan of the revised sheet.

## Symbols

The **Symbols** panel (left rail, or View › Panels › Symbols) has PlanMark's own drawings of common
civil symbols, after the usual drafting conventions and the MUTCD's temporary traffic control devices:
- **Traffic control:** cones, drums, tubular markers, vertical panels, Type I/II/III barricades,
  concrete barrier, crash cushion, work area, flagger, STOP/SLOW paddle, arrow board, portable message
  sign, truck-mounted attenuator, temporary signal, light tower, and the common work-zone signs.
- **Survey:** control point, benchmark, monuments and iron pins (found / set), nails, hubs, section and
  property corners, traverse and GNSS points, spot elevations, witness corners, trees and shrubs.
- **Utilities:** sewer and storm manholes, cleanouts, catch basins and curb inlets, water and gas
  valves, hydrants, meters, backflow preventers, PIV / ARV / irrigation valves, poles, light poles, guy
  anchors, pull boxes, transformers, pedestals, vaults and monitoring wells.

Search by name, pick a **Size** (By symbol, Small, Medium, Large, Extra large), click a symbol, then
click the drawing; keep clicking to place more, Esc to stop. ⌘K finds symbols by name too. A placed
symbol is a normal markup: move it, drag a corner to resize (it keeps its shape), and set its color
and line weight in the style bar. It's drawn into its own appearance, so it looks the same in other
PDF apps, and legends count it by name.

**Your own symbols:** draw it (lines, polylines, arcs, shapes, clouds, text), select it, and
right-click › **Add to Symbols ▸** a section (Traffic control, Survey, Utilities) or **New Section…**;
or drag it from the drawing onto a section of the Symbols panel. Several markups become one symbol
that's placed, moved, sized and counted as one (in Bluebeam it's a group). It shows in that section
beside PlanMark's own, ready to click and place. Right-click one of yours to rename it, move it to
another section, move it earlier or later, copy it to the Library, or remove it. They're saved with
your Library, so **Export Setup** carries them to another computer.

## Library & stamps

The **Library** tab (left panel, next to Pages) holds saved tools in sets.
- **Adding tools, as in Bluebeam's Tool Chest:** right-click a markup › **Add to Library ▸** a set
  (or **New Tool Set…**) and it goes straight in, named after its Subject; or **drag a markup from the
  drawing onto a set** in the Library (it stays where it was on the drawing). Several selected
  markups go in as a tool each (or **As One Symbol…**). The **+** on a set's name adds the selected
  markups to it, and **Name It and Choose…** (or **Add to library** in Details) asks for the name, set
  and kind first. There are two kinds:
  - **Click to place** (stamps, text boxes, callouts): click the drawing to drop a copy; keep
    clicking to place more, and press Esc when done.
  - **Drawing tool** (lines, shapes, clouds, measurements): switches to that tool with the saved
    style. Examples: a red dashed revision cloud, a "Concrete slab" volume with its depth, or a
    "Doors" count.
- **Built-in stamps:** Approved, Approved as noted, Reviewed, Revise and resubmit, Rejected, Void,
  Superseded, Not for construction, For information only, Preliminary, As-built.
  - **Dynamic fields** are filled in when placed: {user} (asked once, then remembered), {date},
    {time}, {file}, {page}.
  - **New text stamp…** makes your own.
- **Review stamps** (the Submittal review stamp, or **New review stamp…**): a header, tick boxes for
  the action taken and fields such as Reviewed by, made in the designer with a live preview.
  - Their letters are drawn as outlines from fonts PlanMark carries (Arimo, Tinos, Cousine), so
    Bluebeam, Acrobat and Preview show exactly what PlanMark does, with no font of theirs standing in.
  - A stamp's drawing is saved in the PDF once and shared by every identical stamp (the same stamp
    on page after page), so a set stamped with 500 copies stays small; each stamp is still its own
    markup, and changing one doesn't change the others.
  - The words are kept in the stamp's comment, so comment lists and markup searches find them. Once a
    stamp is **flattened** into the page, though, its words are shapes: they can't be selected,
    copied or found with a text search of the page.
  - If those fonts can't be loaded (a damaged install), review stamps can't be placed and a PDF
    holding one isn't saved, rather than letting another font stand in; reinstall PlanMark.
- **Import stamp…** uses your own **PDF** (stays sharp vector artwork) or **PNG/JPG** (e.g. a
  signature or logo) as a stamp. Drag a corner to resize; proportions stay locked.
  - The artwork is stored in the Library on this computer, and a copy is saved inside every PDF
    that uses it, so stamped files open correctly anywhere.
- **Changing tools:** right-click a tool for **Click to Place a Copy** / **Drawing Tool with This
  Style**, **Update to Match Selected Markup** (style a markup the way you want, then save that look
  over the tool; its name stays), **Duplicate**, **Move to Set ▸**, **Copy to Set ▸**, **Move Up/Down**,
  **Rename…** and **Remove**. Drag a tool to another place in its set or onto another set.
- **Tool sets:** create (+ Set), rename (✎), delete (✕), fold or unfold (click its name), and
  **export** (⇪) a set as a `.planmarktools` file to share with your team, who can bring it in with
  **Import set…**. Right-click a set's name to move it up or down, fold the others, and the rest.
- **Tool sets for Bluebeam Revu:** ⇪ › **For Bluebeam Revu (.btx)** saves a set as a Revu tool set
  (Revu: Tool Chest › Manage Tool Sets › Add › Import). Each tool is the markup PlanMark saves for
  Bluebeam, so it has the same look there; drawing tools go as Revu's *Properties* mode, placed ones
  (stamps, symbols…) as its *Drawing* mode, and a symbol of your own as a Revu group. PlanMark reads
  such a file back exactly.
- **Tool sets from Bluebeam Revu:** **Import set…** also takes Revu tool sets (`.btx`, exported
  from Revu's Tool Chest or taken from its settings folder, `%APPDATA%\Bluebeam Software\Revu\21`
  on Windows; pick several at once). Each becomes a set here with the same tools: shapes, clouds,
  lines and arrows, pens and highlighters, text boxes and callouts, and measurements, each in its
  Revu colors, widths, dashes, line styles, fills, fonts and subject. Revu's **Cloud+** becomes a
  Cloud Callout tool. A tool set to Revu's *Drawing* mode places a copy; the usual *Properties*
  mode draws new markups in its look. A tool Revu places as a group (a shape and its text box)
  comes in as one symbol, and Revu's numbered tools (sequences) keep their numbering (see
  **Numbered tools** below). Not brought in yet (listed when you import): stamps and
  pictures in a tool set (import a stamp's PDF under Stamps instead), and a tool's web link. Revu's hatch sets (`.bhx`)
  come in through the Hatch patterns window (see Fill pattern above).
  Double-click a tool to rename it; hover and click ✕ to remove it.
- **Numbered tools (like Revu's sequences):** a tool whose copies count up as you place them:
  1, 2, 3…, A1, A2…, A, B, C… or I, II, III…. Draw a shape (or a shape and a text box), right-click
  it › **Add to Library ▸ As a Numbered Tool (1, 2, 3…)…**, and choose the style, a prefix and suffix
  (A-, -B), the number to start at, how much it goes up by, and whether it starts again on each page.
  A plain shape gets a text box in its middle for the number. Click the tool, then click on the
  drawing: each click places the next number (its tile shows which). Revu's own numbered tools come
  in from a `.btx` the same way. A numbered tool exported to Revu (`.btx`) numbers there too, by
  its start and step; letters and Roman numerals go to Revu as numbers (1, 2, 3).
  - Each one placed is the shape and a text box holding its number, saved as a Bluebeam group, so
    Bluebeam and Foxit show and edit the number like any text box.
  - Delete one and the ones after it close up (untick **When one is deleted, number the rest
    again** to keep the gaps). Details › **Number** changes one's number. Right-click one for
    **Select Sequence**, **Renumber Sequence** (back in order, no gaps) and **Continue Numbering**.
  - Right-click a tool › **Numbering ▸** to change its settings, **Start Numbering Again** (the
    next one is the start number again), **Stop Numbering**, or to number a tool that wasn't.
  - A number typed over in Bluebeam or Foxit is read back as that markup's number.
- **Batch stamp…** puts a stamp on many pages at once:
  - **Placement:** pick the stamp, its position (nine-point grid, e.g. bottom-right), the margin
    in inches, and the size.
  - **Angle and opacity:** level, 45° up or down, 90° (reads upward), any other angle, or
    **corner to corner, across the page** (fills the sheet on its diagonal); opacity makes it see-through.
  - **Pages:** all, the current page, or a range like 1-3, 7.
  - **Files:** this file, or **all open tabs**. To stamp a stack of drawings, open them all
    (multi-select in Open) and batch stamp them together.
  - **Options:** flatten the stamps into the pages, and save each file when done.
- **Turning a placed stamp:** select it; the details panel has **Angle** (type degrees, or 0°, 45°,
  90°, −45°) and **Opacity**. It turns about its centre and keeps its size; imported (picture) stamps turn too.
- **Sample:** try `samples/example-stamp.pdf` as an imported stamp.

## Drawing sets & revisions

A drawing set is a sheet index for a project, across any number of PDFs, with the revision history
of every sheet. It's saved as a small `Name.planmarkset` file next to your drawings. File paths are
stored relative to it, so the project folder can be moved or shared.
Double-clicking a `.planmarkset` or `.bex` set file in Finder or Explorer opens it in PlanMark's Sets
panel. (If another program already opens `.bex` files, PlanMark doesn't take them over; use
right-click › Open With › PlanMark, or make PlanMark the default in Get Info › Open with › Change All.)

- **Sets** tab (left panel): **New set…** names the set, saves the set file, and asks for the PDFs.
  **Open set…** reopens one. Quitting PlanMark closes the set; next time it's under **Recent sets**
  in the Sets panel.
- While a set sheet is open, the page arrows at the bottom, ← / →, and Page Up / Page Down step to the
  previous or next sheet in the set (in the order the panel shows), switching files as needed.
- **Past revisions:** a sheet with superseded revisions shows a **+N old** badge in the Sets panel
  (list or thumbnails). Click it, or right-click the sheet › **Revisions**, to open any revision.
  While a superseded revision is open, a bar over the drawing says so, with **Open current** and
  **Compare** (overlays it on the current revision).
- **⋯ › Stamp old revisions “SUPERSEDED”…** stamps every old revision in the set that isn't stamped
  yet, such as those in a set made in Bluebeam. Current sheets aren't touched.
- **⋯ › As-built closeout…** stamps the set as-built and lists what each sheet still needs:
  - Type the **contract number**, **resident engineer** and **acceptance date** once. They're kept in the set.
  - Mark each sheet **Has field changes** or **No changes**. **Fill in changes from markups** suggests one
    for each sheet not marked yet; look them over. A new revision has to be marked again.
  - **Stamp** puts an as-built stamp with those details on the current revision of every sheet, saved in
    its PDF. It goes in the nearest clear spot to the corner you pick. If a sheet has no clear spot,
    PlanMark says which, so you can move the stamp. Stamping again brings old stamps up to date where
    they are. **Remove stamps…** takes them off.
  - **What it needs** shows sheets with no stamp, different contract details, open issues, open RFIs, submittals and change orders, no answer about
    changes, or a new revision added after the old one was stamped. Click a sheet number to open it.
  - **Save list as PDF…** saves the list. **Combine into one PDF…** makes the record set, with the
    stamps and markups drawn into the sheets.
  - PlanMark can't tell if the field changes were drawn correctly, and agencies differ in what they want
    on an as-built: check yours. A signed sheet keeps its signature, but PDF apps then show that
    something was added after signing. One that's certified or locked against markups is left alone.
  - If a PDF or the set changes while the window is open, PlanMark leaves it alone and asks you to look again.
- **Arranging the list** (saved in the set):
  - **Group:** by **Category** (your own: Layout, Electrical, Details…), by **Discipline** (the
    sheet number's letters), or **None**. Click a group's heading to fold it.
  - **Sort:** by sheet **Number**, **Title**, or **Your order**. Drag a sheet up or down to put it
    where you want (Sort switches to Your order); drag it onto a category heading to move it there.
  - **Right-click a sheet:** Open, Edit number & title…, Move to category (or a New category…),
    Remove from set… (only the list changes; the PDFs stay where they are).
  - **Discipline order** (⋯ › Discipline order…, or right-click a heading when grouped by
    Discipline › Move to top / up / down / to bottom): say which sheets come first, e.g.
    "C, L, PD, E" puts C sheets first and E sheets last. Disciplines you leave out follow in the
    usual order (G, T, …). It's used when sorting by Number or Title and for the Discipline groups.
  - **Right-click a category heading:** Rename, Move up / down, New category…, Delete (its sheets
    become Uncategorized).
- **View** (button beside Sort; saved in the set):
  - **List** or **Thumbnails** (small, medium or large pictures of each sheet, drawn as they scroll
    into view).
  - **Show:** any mix of sheet number, sheet title, revision and file name (with the page).
  - **Preview when pointing** (list view): rest the pointer on a sheet to see it.
- **Several sheets at once:** ⌘-click to pick sheets, Shift-click to pick a run. Right-click them
  for **Open N sheets** (each in its own tab), Move to category, or Remove from set. A plain click
  opens one sheet as usual; right-click › Open in a new tab keeps the current one open.
- **Switching sheets:** clicking a sheet opens it in the tab you're on, if that tab is showing
  another sheet of the set with nothing unsaved, so flipping through a set doesn't pile up tabs. A
  sheet with unsaved changes keeps its tab, and the next one opens in a new tab. To open every
  sheet in its own tab instead, use **⋯ › Open each sheet in its own tab**.
- **Bluebeam sets (.bex):** **Open set…** also opens a Bluebeam set file. PlanMark reads its sheets,
  numbers, titles, revisions and categories (Layout, Electrical…, shown as the list's groups, in
  Bluebeam's order) and its title-block regions, and saves it as a PlanMark set next to it
  ("Name.planmarkset"). The Bluebeam file isn't changed. Opening the .bex again offers to open
  that PlanMark set (keeping changes made in PlanMark) or read the Bluebeam set again.
- **Saving as a .bex:** Sets panel **⋯ › Save a copy as a .bex set file…** writes the set for Bluebeam
  Revu: every sheet revision with its number, title and revision, the categories, and the title-block
  regions. PDF paths are relative to the .bex file, so save it in (or near) the project folder. The
  PlanMark set isn't changed. Markups stay in the PDFs, as always.
- **Add drawings…** reads the sheet number, title and revision off every page:
  - from the title block regions, if you've drawn them;
  - otherwise from the PDF's bookmarks;
  - otherwise from the most title-block-like sheet number on the page (e.g. "C-101" near the
    bottom right or after "SHEET").
  - A one-page PDF with no title found gets the words after the sheet number in its file name
    ("05 L-1 LAYOUT STA 7+26 to STA 16+00.pdf" → L-1, "LAYOUT STA 7+26 to STA 16+00").
  - In the table, **Tab** goes number → title → rev → the next row (the tick box and "Adds to"
    are a click away).
  - Each page is matched to an existing sheet by number (a new revision) or becomes a new sheet.
    You can fix numbers, re-pair, or untick pages in the table before adding.
  - **Several revisions of one sheet at once** go in as one sheet, the latest on top and every older
    one stamped, also in a new set. PlanMark tells them apart by their revisions. If it can't read
    those, it says the number is listed twice: type the revisions, or choose **Same sheet as…** under
    "Adds to".
  - **An older revision added later** (Rev 1 when the set has Rev 2) goes behind the current sheet,
    stamped. The current sheet stays current. The line under the table says so before you add it.
    A lettered revision added to a numbered one (A after 0), or the reverse, counts as the newer one,
    and the line says that too. Added together, letters count as earlier than numbers.
  - **Where a new revision goes** (remembered):
    - **its own file** (the set points to the new PDF); or
    - **in front of the old sheet, in the same PDF**, like slip-sheeting: the new page is put
      just before the old one, which stays behind it (stamped). Each sheet's PDF then holds the
      current revision on top and every older one after it (see `docs/slip-sheet-example.png`).
      The new file you added is left as it is. Signed PDFs can't take extra pages, so add those as
      their own files.
  - Options for revisions:
    - **carry markups (and scales) forward** to the same spot on the new sheet, tagged with the
      revision they came from;
      - **line them up with the drawing if it moved** (on by default): if the architect's new
        sheet has the drawing in a different spot (or plotted a little bigger or smaller),
        PlanMark finds how far it moved and the markups move with it, so they stay on the doors,
        rooms and details they were on. It matches the words both revisions share (room names,
        notes, dimensions); on scans with no text it matches the linework. A sheet that didn't
        move is left alone, and if PlanMark can't tell, markups go to the same spot on the page
        as before;
    - **stamp the old sheet SUPERSEDED**: big red outlined letters in a frame, corner to corner across the whole sheet (bottom left to top right), see-through so the drawing still reads.
    - **make a revision report** (on by default): a PDF saved next to the set, "<Set> Revision
      Report <date>.pdf", that opens when it's done. Page 1 lists every sheet added: old and new
      revision, how many areas changed, how many markups came along, whether the drawing moved
      (and by how much), and the **markups to check**, the carried markups that sit on or next to
      a change. Then a page for each revised sheet with the two revisions overlaid (red: removed,
      green: added, black: unchanged), each changed area boxed in red and numbered, and the
      markups to check boxed in blue. Measurements on a change may need their quantities redone.
    - Your files stay where they are; nothing is moved or renamed.
  - **File names count:** a sheet number that's in both the file name and the drawing wins
    ("C-101 Grading Rev B.pdf"), a revision in the file name (Rev B, R2) is used, and a one-page
    PDF with no readable number takes it from its name. A reissued file with the same name as one in
    the set (same page) is matched to that sheet even without a sheet number.
- The sheet list is grouped by discipline (G, C, L, S, A, M, P, E…). Click a sheet to open its
  current revision. ‹ › (or ⌥⌘[ / ⌥⌘]) step through the set. Double-click a sheet to rename it.
- **▸** shows a sheet's history. Click a revision to open it, or **⇄** to open Compare
  (overlay or side by side) between it and the current/previous revision.
- **Title block…**: on any sheet, drag boxes around the sheet number, then the title, then the
  revision (Enter skips one). PlanMark then reads every sheet from those spots, and offers to
  re-read the existing sheets. Regions are measured on the unrotated page, so they work across
  sheets with different rotation.
- Markups are carried by position on the unrotated page, so they stay on the drawing even if a
  reissue changes the page size, crop or rotation, and lined up as above if the drawing itself moved.
  If the title block stays put while the drawing moves, the report shows the title block as a
  change too. Compare's **Align** is still there for lining up two revisions by hand.
- Files that are open with unsaved changes aren't touched: PlanMark asks you to save them first.
  Open files it updates are reloaded.

## Flatten / unflatten

- **Right-click a markup › Flatten** flattens just that markup (or the whole selection, if it's
  part of one). It can be unflattened later.

**Flatten…** (Markups tab, or File > Flatten Markups… in the Mac app) draws markups into the page
itself, so they can't be moved or edited and look identical in every PDF viewer.
- **Choose what to flatten:**
  - the selected markup
  - the markups shown in the Markups list (using its filter)
  - this page
  - the whole document
- **Allow unflattening later** (on by default): PlanMark keeps a copy of each flattened markup inside
  the PDF, so **Unflatten…** can turn it back into an editable markup even after saving and reopening.
  Turn this option off to make flattening permanent.
- **Undo:** flatten and unflatten can both be undone.
- **Limit:** PlanMark can only unflatten markups that PlanMark flattened. It can't unflatten markups
  flattened in other apps.

## Compare revisions

Open the **current** drawing, then use the **Compare** tab (or File > Compare with Previous
Revision… in the Mac app) to pick the **previous** revision.

- **Overlay colors:** red is only in the previous revision (removed), green is only in the current
  one (added), and black is unchanged. You can also view either revision alone and set the opacity.
- **Align…:** if the sheets don't line up, click two reference points on the current drawing,
  then the same two points on the previous one. Snapping makes this exact, and it also handles
  re-plotted sheets that are shifted, rotated or rescaled.
- **Find changes:** detects every changed area on the page and lists them. Click one to jump to it.
- **Cloud all changes:** adds a revision cloud around each change (undoable).
- **Pages:** the comparison follows the page you're on. Pick which page of the previous file it
  matches if the page numbers differ.

## Panels

- **Pages (left):** thumbnails. Click to jump to a page, drag to reorder. (Thumbnails draw after
  the sheet on screen, one at a time, so a heavy drawing shows its sheet first.) **Drag PDF files from
  Finder onto the thumbnails** to insert their pages exactly where you drop them (PNG, JPEG and
  TIFF images work too: each image, or each page of a TIFF, becomes a page).
  Hover a thumbnail to rotate or delete it. Use **+ Page** for blank pages and **+ PDF** to
  insert another file; both ask where: after or before the current page, at the start, or at the
  end (+ PDF remembers your last choice). **+ PDF** (or Page › Insert Pages from PDF…, ⇧⌘I) can
  also take **a PDF that's already open** in another tab: its pages come in with their markups, as
  they are in that tab now (unsaved changes included). Under **Which pages**, type e.g. `1-3, 7` to
  insert only those pages, in that order (each keeps its markups). Page changes can be undone.
  - **Select several pages:** Shift-click a run, ⌘-click to add or remove one. Rotate, delete
    and drag then act on all of them.
  - **Right-click a thumbnail:** Copy, Paste After This, Duplicate, Export as PDF…, Rotate,
    Delete, Print…, Save As…, Select All Pages. Copied pages keep their markups (still
    editable) and paste into any open tab; in the Mac app they also go on the clipboard as a
    PDF, for Bluebeam, Preview or Finder. ⌘C / ⌘V / ⌘D do the same after clicking a thumbnail.
- **Properties:** details of the selection, such as a measurement's value, perimeter and which scale it used.
- **Markups:** every markup, with filters by type, page, status, author and text (the search also
  covers comments and replies), status tags and comment counts, and **Export CSV** for Excel
  (includes status, author, dates, comments and replies).
  - **Totals by** Type, Subject, Page, Layer, Status, Author, Color or any custom column, **then**
    optionally by a second one (e.g. Subject, then Page: each item's total, with its share on every
    sheet). Each group shows how many markups it has and its lengths, areas, volumes and counts
    added up per unit, with an **All** line at the bottom. The totals follow the filters above.
- **Scales:** the **page scales** by page range, the scale box, and the viewports on the page
  showing, by name and scale (see **Page scales and viewports**). Click a viewport to select it.
  Here you can also:
  - **copy a viewport to other pages** (e.g. "all" or "2-5"), for drawing sets with the same sheet layout,
  - review **saved scales**: custom and calibrated scales are remembered and appear in the scale picker.

## Tabs

Every open PDF gets its own tab above the drawing.
- **Opening:** Open (you can select several PDFs at once), drag and drop, and Finder's
  Open With all open each file in a new tab. If a file is already open, PlanMark switches to its tab.
- **Each tab keeps its own** markups, undo history, zoom, page, scroll position, search and
  comparison. Switching is instant because pages stay drawn.
- **Unsaved changes:** a ● marks a tab with unsaved changes. Closing it asks first. Quitting asks
  once, and **Save** saves every edited tab.
- **Shortcuts:**
  - **Close a tab:** ×, middle-click, or ⌘W (in the Mac app).
  - **Reopen Closed Tab** (⇧⌘T, Ctrl+Shift+T on Windows; File menu, or right-click a tab): the last
    tab you closed in this window opens again; again for the one before (up to 20). It opens the
    file as last saved: changes you chose not to save when closing it aren't brought back. It
    opens on the page and zoom you left if Preferences › General › When a file opens says "Where I
    left it" (the usual). In the app only (it opens the file again from its folder).
  - **Show in Finder** (Show in File Explorer on Windows; File menu, or right-click a tab): the PDF's
    file, selected in its folder. Right-click a tab for **Copy File Path** too.
  - **Switch tabs:** ⌃Tab / ⌃⇧Tab (Window menu in the Mac app).
  - **+** opens another PDF.
- **Reorder tabs:** drag a tab left or right.
- **Move a tab to its own window** (Mac app): drag the tab down off the tab bar, into the page or
  out of the window, and let go. That document opens in a new PlanMark window where you let go, and
  leaves the old one. Unsaved changes go with it (still marked unsaved, and Save still saves over the
  original file); its undo history starts fresh.
  A tab stays where it is until the other window has opened it, so its unsaved changes aren't lost if
  you cancel its password there.
- **Bring a tab back** (or move it to any other PlanMark window): drag it out of its window and let
  go over the other window. This works for a window's only tab too. The label next to the pointer says "move it to that window". If it was
  the window's last tab, that window closes. When windows sit on top of each other, use
  **Window > Merge All Windows** instead: every tab goes into the window in front.
- **Several windows:** each window has its own tabs. Closing a window with unsaved changes asks
  about that window only; closing the last window quits PlanMark, which asks about everything
  unsaved. Window menu lists them all.

## Side by side

**Split** in the top bar (⌘\\, or View > Split View in the Mac app) shows two documents at once.
- **Buttons in the bottom bar**, left of Single page / Continuous: one view, side by side, one above
  the other, and Sync. Split in the top bar and the keys use whichever way was used last, which is
  remembered. (In a narrow window these step out of the way; Split stays in the top bar.)
- **Each side has its own tabs.** Click a tab in a side's row to switch documents on that side;
  ⌃Tab / ⌃⇧Tab cycle through the active side's tabs. **+** in a row opens a PDF on that side.
  Click a side to work in it: the accented tab marks the active side, and the toolbar, sidebar and
  thumbnails follow it.
- **Moving a tab to the other side:** drag it onto the other side's tab row (or onto its pages), or
  right-click it › Move to right / left side (bottom / top when one is above the other). Dropping it between tabs puts it there.
- **Sync on / off:** the **Sync** button at the right end of the left tab row (or View › Sync Split
  View, which shows a check mark while Sync is on). When it's on, zooming, panning and changing sheets on one side does the same on the other,
  which is handy for flipping between two revisions of a sheet. Turn it off to move each side on its
  own. The setting is remembered.
  - Both sides show the same sheet and the same spot on it, also when the sheets are of different sizes
    or one is turned. A half-size set beside the full-size one shows the same part of the drawing.
  - Both sides have one zoom, so Fit page and Fit width pick one that fits the sheets on both sides.
  - A sheet the other PDF doesn't have leaves that side where it is.
- **Changing the split while you draw:** a shape or measurement you've started, and a Modify command,
  carry on when you split, unsplit or switch between side by side and top and bottom.
- **What you select stays with its PDF:** switching to another tab or side never carries a selection over.
- Turning split view off puts every tab back in the one row at the top. Turning it on again puts
  them back on the sides they were on.
- **One document per pane:** each pane shows a different document. To lay two versions of a sheet
  on top of each other, use Compare.

## Present (full screen)

**Present** (the screen icon at the top right, ⌘↩, or View > Present) shows the document full
screen on black, one page at a time, fitted to the screen. It's for showing a PDF'd slide deck or a
plan set in a meeting. View > **Present from First Page** (⇧⌘↩) starts at page 1; otherwise it
starts on the page you're on.
- **Turning pages:** → ↓ Space Return Page Down, or a click, for the next page; ← ↑ ⇧Space Page Up,
  or a right-click, for the previous one. A trackpad swipe or the mouse wheel also works, one page
  per swipe. Home and End go to the first and last page.
- **Jumping:** type a page number (or page label) and press Return.
- **Blank screen:** B turns the screen black, W white; press it again (or click) to come back.
- **The bar** at the bottom (‹ page / total › Exit) and the pointer fade away after two seconds
  without moving the mouse.
- **Markups** show as they do on the page, with nothing selected, and can't be changed while
  presenting. Hidden layers stay hidden. Form fields show their last saved values.
- **Esc** (or ⌘.) stops presenting and leaves you on the page you stopped at.

## Digital signatures

Sign PDFs with a digital ID, and check the signatures in PDFs you receive, in the Mac and Windows
apps. They're standard PDF signatures (the kind Acrobat, Bluebeam and Foxit make and check).
- **Signing:** Forms › the signature tool, File › Sign…, or **Sign…** in the Signatures panel. Drag
  (or click) where the signature goes, pick your digital ID, and add a reason and location if you
  like. The box shows your name, the date and the reason, and can include an image (your PE seal or
  a scan of your handwritten signature; it's remembered for that ID). An empty signature field
  already in the PDF can be signed with **Sign here…** in the panel.
- **Handwritten and locked fields:** a signature field that already has a signature written into
  the page (Acrobat's Fill & Sign, a pasted or scanned signature) shows as **Signed by hand**, and one
  that's read-only or locked shows as **Locked**. Neither offers "Sign here". A handwritten signature
  isn't a digital one, so it can't be checked. On the page, these boxes get a small flag in the
  corner: orange **Not digitally signed**, or grey **Signature locked**. Click the flag for details.
- **Seal & sign many files at once:** draw the signature box as usual, then in the Sign window:
  - **Sign:** This PDF only, **All open PDFs**, or **Every sheet in the set** (the current revision
    of each sheet). The box goes in the same spot on every sheet.
  - **Seal** (optional): any stamp in your Library (import your PE seal as a stamp), 1½–2½ in
    tall, just left of the signature box, on the signed page or on every page. It's stamped into
    the page before signing, so it's covered by the signature.
  - PlanMark names the files (and the set) before it starts. They're the ones the Sign window offered, with
    the set's pay items as they were then, even if you open another PDF or set meanwhile.
  - Each file is sealed, signed, checked and saved in turn. Files that are already locked, or
    password-protected without allowing markups, are skipped, and the summary lists them.
- **Signing saves the file.** PlanMark checks the new signature before writing anything.
  The PDF you started on is the one that's signed or time stamped: the tabs stay put until it's saved.
  Editing waits too. If a change still comes in from a live session or an AI app, nothing is signed, and
  PlanMark says so. Changes that aren't in the signed PDF, also ones recovered after a crash, are saved
  as another file, never over it.
  If a coworker saved the file while you were signing, PlanMark asks before replacing their version.
- **Time stamp** (in the Sign window): a time stamp server (DigiCert to begin with; GlobalSign,
  Sectigo, SSL.com, or **Other server…** for your company's or certificate authority's address)
  confirms when you signed, instead of trusting your computer's clock, and keeps the signature
  checkable after your ID expires. Needs an internet connection; if the server can't be reached,
  PlanMark asks before signing without one. Acrobat, Bluebeam and Foxit show the time as coming from
  a time stamp. **None** signs with your computer's clock, as before.
- **Format** (in the Sign window): **PAdES** (to begin with; the European standard Acrobat makes
  by default, checked by Bluebeam, Foxit and Open PDF Studio: the signature names the exact
  certificate, and its time is the time stamp or the signature's date) or **PKCS #7** (the older
  kind, for older PDF apps).
- **Contact** (optional): a phone number or email, shown with the signature in other PDF apps.
- **Invisible**: *Don't show the signature on the page* signs without a box on the page (the box you
  drew isn't used); the Signatures panel still lists it, as do Acrobat, Bluebeam and Foxit.
- **Document time stamp** (**Time stamp…** in the Signatures panel): a time stamp server's
  signature over the whole PDF as it is now, with no digital ID needed (as Acrobat's *Add Timestamp*
  and PDF Studio's *Timestamp*). It isn't shown on the page; the panel lists it with the signatures.
- **After signing** (in the Sign window), the standard choices, as in Acrobat and Revu:
  - *Leave it editable*: others can keep marking up and signing; each change is added after your signature.
  - *Lock the document*: no changes after this signature.
  - *Certify* (first signature only): *no changes allowed*, *allow form fill-in and signing*, or
    *allow form fill-in, signing and markups*.
- **Locked and certified files** (made in PlanMark or elsewhere) are respected: changes the signature
  doesn't allow can't be saved into the file (Save As makes a separate copy), page and content edits
  are refused, and new signatures go only into existing empty signature fields. Filling in the form and
  saving, or signing, leaves every markup and legend exactly as it was. Where a certification allows only
  that, changed pay items, pay estimates, columns, bookmarks, page labels, stitched views and layers aren't
  saved into the file either: PlanMark says so, and Save As makes a copy (never over the signed PDF itself). How the Markups List is sorted and
  which layers show just isn't kept in it. Changes recovered after a crash, or moved to another window with their
  tab, are treated the same way. The Signatures panel shows what each signature allows.
  A PDF with a signature PlanMark can't read is never saved over either.
- **Digital IDs** live in your Mac's Keychain or the Windows certificate store (Personal), so an
  ID you already use in Acrobat or Bluebeam on that computer shows up too.
  **New digital ID…** makes a self-signed one (name, email, company). **Add an ID file…** imports a
  .p12/.pfx, for example one bought from a certificate authority such as IdenTrust or GlobalSign
  (signatures from those are recognized as verified by others). PlanMark asks you to confirm each
  signature (and macOS may also ask to allow PlanMark to use the ID).
- **Checking:** opening a signed PDF shows the **Signatures** panel (right side). Each signature is:
  - ✓ **valid**: unchanged since it was signed, and the signer's ID is trusted by this computer;
  - ! **valid, identity not verified**: unchanged, but the ID is self-signed or from an authority
    this computer doesn't trust (what everyone sees for self-signed IDs, in Acrobat and Bluebeam too);
  - ✕ **not valid**: the signed content was changed.

  A signature with a time stamp says when it was signed according to the time stamp ("time stamp
  from DigiCert"), and one without says the time came from the signer's computer clock. A time
  stamp that doesn't check out is flagged. Document time stamps are checked the same way: the PDF is
  unchanged since then, and the time stamp authority is (or isn't) trusted by this computer.
- **Changes after signing:** a signed file is never rewritten. Markups and other changes you save
  later (and more signatures) are added to the end of the file, so earlier signatures stay valid.
  The panel then says changes were made after the signature, and **Open signed version** shows
  exactly what was signed. Drawing sets that stamp or carry markups into a signed sheet do the same.
- **Markups saved after signing** change only the page's list of markups, not its content, so
  Acrobat, Bluebeam and Foxit see a markup added rather than the page being changed (which a
  certification allowing markups would count as breaking it). A page's scale stays as it was unless
  you change it: Bluebeam calls the signature invalid when a scale is written after it.
- **Password-protected PDFs** can be signed and time stamped, and markups saved after a signature,
  as in Acrobat: what's added is encrypted with the file's own passwords, so it stays protected.
  If its password doesn't allow markups, saving its form or changed pages leaves every markup as it was, signed
  or not.
- **Not yet:** long-term validation (LTV: storing the certificate checks in the file), and signing with a
  smart card on the Mac.

## Reduce file size

**Insert › Batch folder** does jobs to every PDF in a folder (and its subfolders, if you like), in
this order: **header & footer** (your last Insert › Header/footer settings), **Bates numbers**
(one running number carried on from file to file, in the order the files are listed; see below), a **watermark** (big
see-through letters corner to corner, e.g. PRELIMINARY - NOT FOR CONSTRUCTION; its color and
strength, outlined or solid), **flatten markups**, **recognize text (OCR)** on pages that have none,
and **reduce file size**. Untick any file you want to leave out. The results are saved as copies in
a folder inside it (PlanMark output), keeping the subfolders, or over the originals, each keeping a
backup. Files that can't be done (with a password, say) are skipped and listed at the end. A
watermark added again replaces the old one.

**Insert › Reduce size** (or File › Reduce File Size… in the menu bar) makes a PDF smaller:

- **Images** bigger than they need to be (aerials, photos, scans) are scaled down to the chosen
  resolution at the size they're shown on the sheet (300, 200, 150 or 100 dpi, or left alone) and
  saved as JPEG at High, Medium or Low quality. Linework and text aren't touched.
- **Black-and-white scans** (a check box, unticked every time, because it's lossy): a gray or color
  scan of black lines on white paper becomes a crisp 1-bit image at its own resolution, stored with
  fax (CCITT Group 4) compression, the way Bluebeam and Acrobat store scans. It's usually a tenth of
  the size or less, but anything faint (a light gray line, a pale mark right beside black ink) can
  drop out, so look the result over. PlanMark skips scans that are clearly in color or gray (any
  colored pixels at all, gray linework or shading away from the black ink, dark or yellowed paper).
  Batch folder never does this step. 1-bit images already in the file are always recompressed the
  same way, with exactly the same pixels.
- Images that are also used somewhere else, like inside a stamp or markup, aren't made coarser.
- Parts saved without compression are compressed, repeated fonts and images are kept once, and
  unused leftovers and page thumbnails are removed. Markups, layers, measurements, bookmarks and
  form fields stay as they are, so Bluebeam and Foxit read them as before.
- **Result:** *Open it here to check, then Save* puts the result in the tab with a before → after
  size. Look it over, then Save (or Save As to keep the original); Undo puts it back. *Save a smaller
  copy* writes "<name> (reduced).pdf" with your markups in it, and leaves the open file as it is.
  A digitally signed or certified PDF isn't reduced (it would break the signature); Batch folder
  skips those too and lists them at the end.
- Example: a 16.9 MB layout sheet with an aerial came out at 1.7 MB at 150 dpi.

## Save As: other file types

**Save As** (⇧⌘S, or the button in the top bar) asks which format to save in:
- **PDF, markups stay editable:** the normal Save As. The tab then works on the new file.
- **PDF, markups flattened:** a copy with the markups drawn into the pages, so they can't be moved
  or edited. Handy for sending to an owner or contractor.
- **PDF, drawing only:** a copy without any PlanMark markups.
- These two copies hold what the pages show. Left out: PlanMark's own lists for the PDF (pay items,
  estimate, RFIs & submittals, plan changes, columns, stitching), photos attached to markups, and the
  copies that let flattened markups be unflattened. A PDF made with **Print…** leaves them out too.
- **PDF/A archive copy:** a PDF/A-2b copy for records and agency archives. Markups (other apps'
  too) and filled-in forms are drawn into the pages; fonts the PDF only names (Helvetica, Arial,
  Times, Courier) are put inside it as their open look-alikes (Arimo, Tinos, Cousine, same letter
  widths), each about 200 KB; an sRGB color profile, the title, author and dates, and the PDF/A mark
  are added. Sheet links stay. Passwords, attachments, scripts and pop-up notes don't (PDF/A doesn't
  allow them). If something can't be fixed (a symbol font that isn't in the PDF, for example),
  PlanMark says so after saving. Foxit opens PDF/A files read-only at first ("Enable Editing").
- **PNG or JPEG images**, one per page, at 72, 150, 200 or 300 dpi, with or without markups. PNG is
  sharp for linework; JPEG is smaller for email. Several pages ask for a folder and are named
  "*file* - *sheet number*.png" (existing files are never overwritten).
- **TIFF** (Mac app): all pages in one multi-page file.
- **CSV markups list** for Excel, or the **markup summary report**.

All copies except the editable PDF leave the open document as it is. Pages can be all, the current
page or a range, and hidden layers stay hidden. Images record their dpi, so reopening one in
PlanMark brings the sheet back at its real size. Copies of a password-protected PDF keep its
password (except PDF/A copies), and need the file to allow printing.

## Opening images (PNG, JPEG, TIFF)

Open, drag and drop, and Finder's Open With (Windows: Open with) also take **PNG, JPEG and TIFF**
files (a scanned plan, a site photo, a screenshot). Each image opens as a new PDF, so every tool works
on it: markups, measurements, stamps, OCR, adding pages.
- **TIFF scans:** a multi-page TIFF opens as a PDF with a page for each (thumbnails and reduced
  copies left out). Black-and-white fax-compressed scans (Group 3 and Group 4, what most plan
  scanners make) go into the PDF as they are, so a big sheet stays small and sharp; JPEG-compressed
  ones stay JPEG. LZW, Deflate, PackBits and uncompressed TIFFs (black and white, gray, colour, palette,
  CMYK, 8 or 16 bits, strips or tiles) are converted without loss; a transparent background comes in
  white. A TIFF's orientation tag is applied (turned or mirrored).
- **TIFF size:** a TIFF's page size always comes from the resolution it states (inches or
  centimetres, across and down, even a low or unequal one), since a scanner sets it. One with none
  opens fitted to 11 inches, its pixels' shape kept. (A page larger than 200 inches, the PDF limit, is
  made smaller to fit, shape kept.)
- **Damaged or unusual TIFFs:** one whose picture is missing, cut short or doesn't decode fully
  isn't opened (rather than open with part of the drawing blank), and says so. A kind PlanMark
  doesn't read (BigTIFF, old-style JPEG, JBIG, signed or floating-point samples) says so too; on the
  Mac, a one-page TIFF of that kind gets a try with the system's own image reader, at its stated size.
  A multi-page one doesn't (that reader shows only the first page). To keep memory safe, a TIFF
  whose strips or tiles would need more than 768 MB each to read (one strip holding a whole huge colour
  scan), or that would make a PDF over about 1.5 GB with the file, is refused, and no other reader is
  tried.
- **Page size:** a scan keeps its real paper size from the resolution saved in the image (a 200 dpi
  scan of an 11×17 sheet opens as 11×17), so you can set its scale as usual. Photos and
  screenshots don't store a real size and open fitted to 11 inches.
- **Phone photos** come in upright (the camera's rotation is applied).
- **Saving:** the image itself isn't changed. Save asks where to keep the new PDF, starting in the
  image's folder, with the same name ending in .pdf.

## Starting from a blank PDF

**New Blank PDF…** (⌘N in the Mac app, File menu, Insert › New PDF, or the button on the start
screen) makes a new PDF without opening a file.
- **Sizes:** Letter, Legal, Tabloid (11×17), ARCH C/D/E, ANSI D, A4, A3 or A1, or a **custom size**
  in inches, feet, mm or cm, up to 200 × 200 in (the PDF maximum, the same as Bluebeam's).
- **Orientation:** portrait or landscape.
- **Pages:** any number.
- It opens in its own tab as "Untitled", ready to mark up, measure, stamp or add pages to; Save
  asks where to keep it.

## Page sizes: add, resize, crop

- **Add pages** (**+ Page** in the Pages panel, Insert › Add pages, or File › Add Pages…):
  - choose how many pages and where they go (after or before this page, or at the end);
  - the size can be the same as this page, a standard size, or custom up to 200 × 200 in.
- **Page size** (Insert › Page size, or File › Page Size…): resize this page, all pages or a range.
  The size is the one on paper, also for a PDF whose units aren't points.
  - **Scale the drawing to fit:** the drawing, its markups and any links/annotations grow or
    shrink to fill the new sheet, centred.
    - Viewport scales follow, so measurements stay correct, and so do a profile's stations and
      elevations and a viewport's coordinates.
    - The viewport labels show the new printed scale, e.g. 1/4" = 1' becomes 1" = 6'-6 9/16"
      on a sheet scaled down to Tabloid.
  - **Keep the drawing's size:** the sheet grows (adding margin) or shrinks (cropping) around
    the drawing, pinned where you choose (centre, a corner or an edge). Scales don't change.
- **Crop** (Insert › Crop tool): drag a box around the part to keep, then crop this page, all
  pages or a range. **Uncrop** brings the rest back. Nothing is deleted.
  - **Crop presets:** tick **Save as a preset** (and name it, e.g. "Title block off") when you
    crop. **Insert › Crop preset** (or Page › Crop with a Preset…) then crops this page, all
    pages or a range the same way, in any file. A preset trims the same distance from each edge of
    the sheet, so it fits sheets of other sizes too (a sheet too small for it is left alone).
    Rename and delete presets there. Scales and measurements don't change.
- **Stitching** (the Stitch panel on the right side bar; Insert › Stitch sheets, or right-click page
  thumbnails, opens it): puts a drawing that's split across match lines (a long road on C-101, C-102,
  C-103…) back together. You draw on the sheets themselves, with snapping, and it's saved with the PDF.
  - **Region:** drag a rectangle around a sheet's drawing (leave the title block out), or click its
    corners and double-click. A sheet can have several (a road's top strip and bottom strip on one
    sheet). Outside the regions is greyed. A sheet with no region uses its biggest viewport, else the
    whole sheet (it says so: the title block would come too).
  - **Match line:** click one end of the sheet's match line, then the other (snaps to the drawing).
    Then the same on the sheet it joins: with only one line waiting, they pair up by themselves.
    Lines are named ML-1, ML-2… (type a station, 12+00, instead); **Match by name** pairs lines with
    the same name on two sheets, or pick the partner in the list (Match to…). Green: matched; red:
    waiting; amber: check it (too short, outside its region…). **⇄** keeps the other side of a line.
    Drag a line's ends to move them. **Find this sheet's match lines** reads its “MATCH LINE” labels
    and puts the lines in for you (named by station, so two sheets at the same station pair up).
  - Two regions on one sheet can be joined to each other (the top strip's end to the bottom strip's
    start), and any number of sheets chain on. Sheets at different scales are resized to fit (lines
    within 3% of the same length are only turned and moved, so a click a little off doesn't stretch
    anything). **Nudge** (the selected pair) moves the second sheet along the line or apart / closer,
    in 1, 5 or 20 pt steps; Reset puts it back.
  - **Stitched view:** the chain joined up, over the drawing: each region cut at its match lines, with
    its markups. Scroll to zoom, drag to move around; drag a sheet to slide it along its match line
    (⇧: any way), arrow keys nudge (⇧ ×10). **Measure** clicks two points, across the joins too. Esc
    closes it.
  - **Stitch to new page:** one new page of the chain, after the last page: each sheet's own drawing
    (sharp, searchable text), cut at the match lines. Markups on the kept parts come along (With
    markups), and the first sheet's page scale. Past 200 in on a side it's shrunk to fit, the scale
    adjusted to match. Undo removes the page.
    - If the sheets' scales don't agree where they join (more than 3% apart), it says which and asks:
      stitched anyway, the new page has no scale until you set one.
      A sheet's own viewports come along as far as its kept part goes. If a measurement would still read
      differently on the new page, or lose its scale, PlanMark asks first.
  - Undo takes back each step. Adapted from redcolumn (Apache License 2.0; see src/stitchplan.js and
    src/matchline.js).
- **Bates numbers** (Page › Bates Numbering…, or Insert › Bates numbers): one running number on
  every page, like Bluebeam's and Acrobat's, e.g. `ABC000001`, `ABC000002`… Set a prefix, the start
  number, how many digits (zeros in front) and a suffix, and the spot it goes in. It's the `{bates}`
  fill-in of Header & footer, so it uses the same font, size, color and margins, and can sit beside
  other text. After a file is done, **Continue from the last file** starts the next file where this
  one ended. For a whole set at once use **Insert › Batch folder** with **Bates numbers** ticked: the
  files are done in natural order (A-2 before A-10, a folder's files before its subfolders), the
  numbering runs on from each file to the next (files that are skipped don't use numbers up), and
  a list of each file's first and last number is saved with the copies as `Bates numbers.csv`.
- **Header & footer** (Insert › Header/footer): text at the left, center and right of the top and
  bottom of every page (or this page, or a range). Fill-ins: `{page}`, `{pages}`, `{sheet}` (the
  page label, e.g. C-101), `{date}`, `{file}`, `{user}` and `{bates}`, for example `Sheet {sheet}`. You can also
  set the font, size, color, margins and first page number. The font can be any font installed on
  the computer (including ones that come in font collections, like Helvetica Neue and Avenir Next),
  embedded with just the letters used, or one of the four standard PDF fonts. It's written into the page, so it
  prints and shows in any viewer, placed correctly on rotated sheets. Applying again replaces
  PlanMark's earlier header and footer; **Remove from these pages** takes them off. Your settings
  are remembered.
- All of these can be undone.

## Mac menu bar

- **File:** New, Open, **Open Recent** (the files you've opened or saved lately, newest first;
  the start screen lists them too), Save, Save As, Previous Versions, Print; **Drawing Sets** (new, open, add
  drawings, batch link) and **Export** (markups to CSV, summary report, markup columns); Close Tab.
- **Edit:** Undo/Redo, Cut/Copy/Paste, Copy with Base Point, Paste in Place, Duplicate, Multiply, Select All, **Arrange**
  (front/back), **Align** (two or more markups), Find, and Command Search (⌘K).
- **View:** (on/off items show a check mark when on) zoom and fit, Single Page / Continuous, Split View, **Present (⌘↩)**, Fade Drawing, Thin Lines, Rulers, Markups Table, and
  **Panels** (open any side panel), Full Screen.
- **Go:** Previous/Next Page, **Go to Page… (⌘L)**, Back, Previous/Next Sheet in a set.
- **Document:** add, insert and resize pages, Uncrop, Page Labels, Auto-link, Headers & Footers,
  OCR, Compare, Flatten/Unflatten, Sign, Signatures.
- **Tools:** every tool, by category, with its key shown at the right (the keys work as always;
  typing in a box isn't affected), plus Check Takeoff, Snap, Place a Legend,
  Batch Stamp and the Library.
- **Help:** **Keyboard Shortcuts (⌘/)** lists every shortcut; Command Search.

## Layout

The interface follows Drawboard PDF: the drawing gets the space, and everything else sits around it.

- **Top bar:** Open, Save and Save As, the document tabs, then **Search commands** (⌘K) and Split at the top right
  (side by side).
- **Command search (⌘K, or Edit › Command Search…):** type any tool, command, panel, Library
  tool or setting by name and press Return. ↑↓ choose, Esc closes. Type a page number or a sheet
  number (C-101) to go there. With nothing typed it lists what you used recently.
- **Ribbon** (the toolbar, across the top of the window): tabs of captioned groups, with large
  buttons for the main tools and small ones stacked beside them, and the style options (color,
  line, fill, text) as the **Style** group at the right end.
  - **Large or small:** every group follows one rule. Small buttons stack in full columns of three,
    and the one or two left over are large: three buttons are one column, four are one large button
    and a column, five are two large ones and a column.
  - **Markup** has the text tools, text markups, lines and shapes together (in the Standard and
    Compact toolbars, lines and shapes are their own **Shapes** tab).
  - **Home:** Clipboard (Paste, Cut, Copy, Copy with base point, Paste in place), History (Undo, Redo), Select (Select,
    Pan, Edit text, Select text, Select all, Tool lock), **Quick tools** (Highlight, Text box,
    Callout, Cloud callout, Cloud, Rectangle, Arrow, Length, Area, Count, Snapshot, Flag) and Edit
    (Delete, Duplicate, Format painter). Picking a quick tool keeps you on Home.
  - **Measure, Insert, Content, Forms, Review, Stamps:** each tab's tools and
    commands, grouped (Measure: Scale, Measure, Civil, Show, Snapping; Review: Lists, Reports,
    Export, Pay, Finish…).
  - **View:** zoom and fit, single page / continuous, split view and sync, rulers, viewports, fade
    drawing, thin lines, Present.
  - **Format** shows while markups are selected, and comes forward when you click a markup with
    Select (it steps back to where you were once nothing is selected): Clipboard, **Arrange**
    (bring to front, forward, backward, send to back), **Align** (left, center, right, top, middle,
    bottom, space across / down), Markup (lock, hide, flatten, format painter, add to the Tool
    Library, set as default), Properties, and the Style group.
  - Prefer the older toolbar? Settings › **Toolbar**: Ribbon, Standard (one row of tools under the
    tabs) or Compact (tabs and tools on one row). View › **Ribbon Toolbar** switches it on and off
    (check mark while it's on).
- **Standard toolbar** (Settings › Toolbar › Standard; top of the canvas): a row of categories, **Markup**, **Shapes**, **Measure**,
  **Insert**, **Review** and **Stamps**, then that category's tools with the color, line and
  text controls inline. Select and Edit text are always at the left.
  - **Tool labels** (on by default; Settings › Tool labels): each tool shows its name under the
    icon, and the tools sit in captioned groups (Navigate, Markup, Measure, Options…). Turn it off,
    or use the compact toolbar, for icons only.
  - Keyboard shortcuts still work from any category; the toolbar jumps to the tool's category.
  - **Measure** also has Snap and Show viewports toggles.
  - **Insert:** stamps (Library), import a stamp, blank page, pages from a PDF, OCR.
  - **Review:** markups list, compare, batch stamp, flatten, export CSV.
  - **Stamps:** every stamp in your Library, grouped by set, one click away, plus New text stamp, Import stamp and Batch stamp. Other saved tools stay in the Library side panel.
- **Arrange the panels:** drag a rail button up or down to reorder, or onto the other side's rail to
  move that panel there (or right-click it › Move to the other side). PlanMark remembers the layout;
  right-click › Reset panel layout puts everything back.
- **Side rails:** the icons at the far left (Pages, Tools, Sets) and far right (Details, Markups,
  Scales, Compare, Search) open their panels. Click the open one again to hide the panel and give
  the drawing more room, or click the panel's inner edge (next to the drawing) to close it whichever
  panel is showing; PlanMark remembers which are open.
- **Fold the toolbar away:** click the category tab that's already showing (e.g. **Markup**), or
  the small ⌃ at the right of the tabs. Only the tabs stay, giving the drawing more room; click any
  tab (or ⌄) to bring it back. Keyboard shortcuts keep working while it's folded. Remembered.
- **Panel width:** drag that same inner edge left or right to make the side panels wider or
  narrower. PlanMark remembers the width; double-click the edge for the usual width again.
  When a panel is too narrow for all the buttons along its top (Pages, Bookmarks, Layers), the
  ones that don't fit move into a **⋯** button at the end, and come back as it widens.
- **Typing in a pop-up box** (a bookmark title, say): ⌘A, ⌘C, ⌘X, ⌘V and ⌘Z work on the text in the
  box, not on the drawing.
- **Undo / Redo** sit in the top bar, beside Open, Save, Print and New.
- **The bar along the bottom of the drawing:** the page's scale on the left (click it to change it;
  inside a viewport, the viewport's scale shows beside it), the page arrows and number in the
  middle, and the split view buttons, Single page / Continuous, zoom, Fit page, Fit width, Rulers and Snap on the right.
  In a narrow window the less-used buttons step out of the way.
- **Tool instructions and messages** show in a small note over the bottom-left corner of the
  drawing, only when there is something to say: what to click next while a tool is active, or a
  short message ("Copied to 3 pages") that fades after a few seconds.
- **Details opens by itself:** while the Details side is folded away, selecting a markup opens
  Details over the drawing (the drawing doesn't move), and clicking away closes it again. Click
  the **Details** button to keep it open beside the drawing; click it again to fold it away.
- **Setup › Export… / Import…** (in Settings): your whole setup in one `.planmarksetup` file, for
  another computer or a coworker: default styles, the Library (with its stamps), line types,
  assemblies, saved scales, crop presets, header & footer, snapping and the look. Not your name,
  signatures or recent files. Importing adds the file's tool sets, line types, assemblies, scales
  and presets to yours (one with the same name is replaced) and takes its other settings. It works
  between the Mac and Windows apps.
- **Settings** (gear, bottom of the left rail): show viewports, snap, drag-to-select, the
  **toolbar** (Ribbon, Standard or Compact), **tool labels** (Standard toolbar), and the look:
  - **Style:** Modern (white, rounded, airy) or Classic (gray, flat and square toolbars, like most
    Windows programs; buttons light up blue on hover). Windows starts in Classic, the Mac in Modern.
  - **Theme:** Light, Dark or Match system. Drawings stay white on paper in dark mode. In the Mac
    app the window's title bar follows the theme too.
  - **Accent color:** Blue, Teal, Green, Red, Orange, Purple or Graphite (in light and dark).
  - **Buttons:** rounded or square corners.
  - **Look:** Polished (the default) or Plain. Polished: two-tone button artwork (a soft fill inside
    each symbol, icons in their usual color; the tool in use keeps its soft accent tint), ribbon group
    names centered above each group, and Details in cards with an **Appearance** card (color swatches, line width and fill
    opacity sliders, Solid / Dashed / Dotted and None / Fill buttons). Plain: one-color outline
    buttons and the earlier Details.
  - **Page background:** dark slate (the default, so the sheet stands out) or light gray.

## Viewing

- **Fast page drawing (Mac app):** the drawing itself is drawn by macOS's own PDF engine, several
  sheets at once, so big CAD sheets appear almost straight away (a large record set's first sheet
  shows about 0.4 s after opening). Markups, measurements and forms are PlanMark's own, on top as
  before. PlanMark's built-in engine takes over when **Thin lines** is on or a drawing layer is shown
  or hidden differently from how the PDF has it, and if macOS can't draw a page. **View › Draw Pages
  with macOS** switches it off to compare. Each open is timed in
  `~/Library/Application Support/PlanMark/open-times.log`.

- **Rendering benchmark** (⌘K › Rendering benchmark, or **Run Benchmark** in ⌘K › Drawing report):
  times how this computer draws the page on screen. It draws the whole sheet at about 1, 4 and 12
  megapixels with each engine there is (PlanMark's own, and macOS's or Windows' fast one, which is
  timed on its own: if it fails, that's reported, not PlanMark's drawing in its place), a part at
  400% as a deep zoom draws it, a refresh of the screen after a change, and a two-second scroll (when
  the sheet doesn't fit in the window). The document is already open, so the timings are warm: a
  first measured drawing and a repeat. Any step over 20 seconds stops there; Cancel stops the lot at
  once (Esc too), and nothing from a cancelled run is kept. While it runs the document can't be
  closed or changed: keys and menu commands are refused, and AI app requests and files opening wait
  for it. The other side of a split view doesn't follow, and the view goes back where it was. A fast
  engine that's switched on but fails to start is reported as a failure, not left out. The
  results go at the top of that document's drawing report, to copy into a message about a slow sheet.
  For development, `node tools/render-bench.js file.pdf --json base.json` runs the same in headless
  Chromium (PDF.js only) with the dev server, and `--baseline base.json` compares with a run kept
  before of the same file, page and settings: anything more than 25% slower, or a step that worked
  then and fails or times out now, makes the exit code 1; a baseline taken another way is refused.

- **Fade** and **Thin lines** (Measure › Options, or View menu) quiet a heavy drawing so markups
  stand out: Fade lightens the sheet, Thin lines draws every line of it one pixel wide. Only the
  screen changes, not the PDF, printing or Present. Each is remembered.
- **Markups only** (View tab, or View › Markups Only) hides the drawing on screen so you can check
  your markups on their own. Click again to bring it back; it's never remembered, so PlanMark always
  opens with the drawing showing.

- **Single page / Continuous** (bottom center): Single page shows one sheet at a time, like Bluebeam.
  Zoom and pan stay on that sheet, and flipping sheets keeps the same zoom and position, which is
  handy for checking the same spot across a set. Continuous stacks every page.
  Each tab keeps its own choice; new tabs start with the one you picked last.
- **Reopening a file** brings back where you left off: zoom, page, scroll position and Single page /
  Continuous. A file you haven't opened before starts fitted to the window.
- **Changing sheets:** ‹ › or type a page number. Page Up / Page Down for next and previous,
  Home / End for the first and last sheet, or click a thumbnail.
- **Scrolling and zooming:**
  - **Continuous:** scrolling moves up and down through the pages; **⌘ + scroll** zooms.
  - **Single page:** scrolling zooms toward the pointer; pages only turn with the ‹ › buttons, the
    page box, Page Up / Page Down or a thumbnail. Shift or ⌥ + scroll pans.
  - A trackpad pinch always zooms.
  - A mouse's **side wheel** (thumb or tilt wheel), or a sideways trackpad swipe, scrolls left and
    right in either view; in Present it turns pages.
- **Fit page** (⌘9) shows the whole sheet; **Fit width** (⌘0) fills the window width; **Actual size** (⌘8) is 100%.
  Either one stays on (its button stays highlighted) and keeps the sheet fitted when the space
  changes: opening or closing panels, resizing the window, turning split view on or off. Zooming
  any other way turns it off. It's remembered when you reopen the file.
- **Rulers** (View › Rulers, ⌘R, or the ruler button by the zoom controls): rulers along the top
  and left of the page view. Zero is the top-left corner of the sheet under the pointer.
  - They read in the drawing's scale where one is set (the viewport under the pointer), e.g. feet
    on a 1" = 20' sheet; elsewhere in paper inches. The corner shows the unit (hover it for the
    scale).
  - A line on each ruler follows the pointer. The setting is remembered.
- **Pan:** drag empty space with the Select tool, or hold Space and drag.
- **Sharp at any zoom:** a big sheet zoomed in is too large to draw in one go at screen
  resolution, so PlanMark also redraws the part you're looking at, sharp, after you stop
  scrolling. Flattened markups look as crisp as they did before flattening.

Shortcuts: ⌘Z / ⇧⌘Z undo and redo, ⌘S saves, ⌘O opens, ⌘+ / ⌘− zoom.

## Printing

- **Print…** (⌘P, or the printer button in the top bar) first asks:
  - **Pages:** all, the current sheet, or a range like `1-3, 5`.
  - **Markups:** printed with markups, or the drawing only.
  - **Size:**
    - **Fit to paper** scales each sheet to the paper;
    - **Actual size (100%)** prints to scale, e.g. on a large-format plotter;
    - **Shrink oversized sheets only** leaves smaller sheets alone.
  - It shows the sheet's size, so you know whether it fits the paper. PDFs that measure in units of their
    own (some very big sheets do) print at their real size too.
  - **Send to:** the printer, a **new PDF file**, or an **existing PDF**: add the printed pages
    to its **end**, to its **start**, or **replace** its pages. Sheets keep their full size. The
    existing PDF keeps its bookmarks and markups; if it names its sheets, those names stay and
    the added pages are numbered by position. Layers that are off stay off, also when the PDF has
    a layer with the same name. A backup is kept first (Previous Versions). A PDF
    that's open in a tab must be closed first. Pages aren't added to a **digitally signed** PDF,
    as that would break its signature; replacing its pages asks first, since the signature goes. Needs the app (Mac or Windows).
- With the printer, the Mac's own print window picks the printer, paper size, copies and orientation, with a
  preview. Sheets are rotated and centred to suit the paper.
- What prints matches the screen:
  - markups are drawn in, including filled-in form fields;
  - hidden layers (drawing and markup) don't print;
  - links and viewport outlines don't print.
- In the browser version, the print copy opens in a new tab to print from there.

## Selecting several markups, copy & paste

- **Select several:**
  - **Shift-click** (or ⌘-click) adds or removes a markup.
  - **Drag on empty space** with Select draws a selection window, as in Bluebeam: **left to
    right** (solid blue) takes the markups entirely inside; **right to left** (dashed green) takes
    any it touches. Shift-drag adds to the selection.
  - **⌘A** selects every markup on the page.
  - Pan with the **Pan** tool (⇧V, the hand next to Select), Space-drag, the trackpad or the
    middle button.
- **Tool lock** (the padlock next to Edit Text, or double-click any tool): the tool keeps drawing,
  so text boxes, callouts and Cloud Callout follow one after another like the other tools; Esc goes
  back to Select. (Unlocked, a text box gives way to Select once placed: a click away finishes the
  text, and the box can be picked, moved or deleted. Locked, a click away finishes the text and the
  next click makes another box.)
- **Nudge with the arrow keys:** with one markup or several selected, the arrow keys move them a
  little at a time (Shift-arrow moves ten times as far), as in Bluebeam. A run of nudges is one undo
  step. With nothing selected, ← → still turn the page.
- **With several selected:**
  - drag any of them to move them all;
  - the style bar changes all of them (each takes the styles it has);
  - Details sets their status or layer at once;
  - Delete removes them.
- **Copy & paste:**
  - **⌘C / ⌘X / ⌘V** copy, cut and paste markups, between pages and between open documents.
  - ⌘V pastes centred on the pointer.
  - **⇧⌘V (Paste in Place)** keeps the exact position, handy for the same spot on another sheet.
    Works for snapshots too.
  - **Copy with Base Point (⌥⌘C, Edit menu, right-click, Home and Modify tabs)**, as AutoCAD's
    COPYBASE: select markups, choose it, and click a point (snaps work: a corner, an end, a crossing).
    ⌘V then has the copy follow the pointer by that point, and a click (snaps work) puts it there: on
    any page, in another open PDF, or in another PlanMark window. Type a number while pasting to paste
    at a scale (about the base point). It comes in the same size on the sheet; when the two sheets'
    scales differ, the hint says so and **S** switches to the same real-world size. That uses the scale
    the copied markups measure at (their viewport, not the base point's) and the one they'd land in,
    across and up separately (a profile's vertical scale too), so lengths, areas, volumes and grades
    keep their values. It isn't offered where either has no scale, when the copied markups are at
    different scales, or when it would land across areas of different scales; curved or turned markups
    can't be stretched one way only, so then too. On a sheet turned
    differently it turns with it, so it looks the same on screen. Esc cancels. ⇧⌘V still pastes in
    place.
  - In text fields, Copy/Paste work on the text as usual.
  - **Pictures and PDFs from other apps** (Bluebeam, Preview, a screenshot, Word…) paste too, as a
    stamp at the pointer at their own size; a PDF on the clipboard pastes as sharp vector content.
    Whichever was copied last, PlanMark's own copy or the other app's, is what ⌘V pastes.
- **⌘D Duplicate** makes an offset copy.
- **Multiply…** (Edit menu, right-click, or Details) makes a grid of copies: rows × columns at a
  spacing given in real units at the viewport's scale (e.g. 10'), or in inches on the sheet.
- Copies get new authors and dates; the comment comes along, but status history and replies
  don't.

## Takeoff zones

Split a takeoff by area, phase or station range:

- Draw a **Rectangle, Ellipse, Polygon, Cloud or Area** around the part of the sheet, and in
  Details type a name in **Takeoff zone** (e.g. "Phase 1", "Sta 10+00 to 20+00"). The shape is now a
  zone; clear the name to make it a plain shape again.
- Every other markup on that page whose middle is inside the zone belongs to it (a count goes with
  the zone holding most of its markers; with zones inside zones, the smallest wins).
- The **Markups List** gets a **Zone** column (once the PDF has zones). Click its heading to group
  by zone, with each zone's subtotals (length, area, count…). The **Summary report** can group by
  Zone too, and CSV exports include it.
- Zones are ordinary markups: they show, print and save like any other shape.

## Custom columns & summary report

- **Columns…** (Review, the Markups table, or File › Export): add your own columns to every markup,
  like Bluebeam's custom columns.
  - **Types:** Text, Number, Date, Yes/No, Choice list, and Formula.
  - **Formulas** use other columns in braces, e.g. `{Measurement} * {Unit cost}` (also
    `{Count}`, `{Page}`).
  - Column definitions are saved in the PDF and remembered for your next documents. Each
    markup's values are saved with it.
- **Markups List** (the **Markups** button in the right rail, Review › Markups List, or ⌥L): every
  markup in a table along the bottom of the window, like Bluebeam's.
  - **Its top edge:** drag it up or down to make the list taller or shorter; click it to close the
    list (the Markups button opens it again).
  - Columns: ✓ (Checked), Subject, Page, Label, Comments, Author, Date, Status, Color, Layer,
    Length, Area, Count, plus Measurement, Volume, Locked and your custom columns. **Right-click
    a heading** to show or hide columns; **drag a heading** to move it; **drag its edge** to
    resize it; **click it** to sort. The layout is remembered.
  - **Search**, **⏷ Filter** (a drop-down under each heading, Excel-style; click Filter again to
    clear).
  - **Sort by** (Subject, Color, Page, Layer, Status, Author, Date, Length, Area…) with ▲/▼, or click
    a heading (again for Z to A). **then** (or **Shift-click** a second heading) sorts within it, e.g.
    Subject, then Page.
  - **Sorting groups:** sorted by a column that names a kind of thing (Subject, Page, Layer, Status,
    Author, Color, a text or choice column), the list is grouped by it, and the second sort groups
    within. Each group's heading shows its count, and its totals in their own columns right above
    the numbers they add up; click a heading to fold it. Sorting by a number column (Area, Length…)
    just sorts. Untick **Groups** for a plain sorted list.
  - **Totals** at the top of the list: total length, area, volume and count of the markups shown
    (after search and filters), or of the selected ones when several are selected. There's also a
    totals row under the columns.
  - Tick ✓, change Status, and edit custom values right in the cells.
  - Click a row to go to that markup (Shift / ⌘-click selects several); right-click a row for
    the markup menu; ▸ shows a markup's replies under it. Totals are at the bottom.
- **Markup legend** (Measure › Legend): click to place a table of the markups. Each kind of
  markup (its **Subject** and look) gets a row with a sample drawn the way it appears, its
  description, a count and the total length, area or volume, plus a totals row. It updates as
  you add, change or delete markups, and saves into the PDF as drawn, so other viewers show it.
  - **Subject:** set it in any markup's Details (select several, e.g. with ⌘-click in the Markups
    List, to give them all the same one); markups drawn with a Library tool get the
    tool's name. Legends, the Markups list and CSV export group by it (Bluebeam does too).
  - **Rows from:** all markups, a Library set (▦ on the set, or right-click › Legend ›
    Legend of "set"; one row per tool, zero until used), or the selected markups' kinds
    (right-click › Legend › Legend of Selected Markups…).
  - **Count by** (a tally): instead of Subject and look, count markups by kind, Subject, status,
    author, layer, color or text (e.g. how many APPROVED vs REVISE stamps, or clouds Open vs
    Accepted): place a Legend, then pick Count by in its Details.
  - **Counts markups on** this page, every page or chosen pages; filter by layer; sort as
    drawn, A to Z or most first.
  - **Columns:** Symbol, Description, Count, Quantity and any Markups List column (numbers add
    up; other values show, or "Varies"). Tick to show, arrows to reorder.
  - **Rows:** untick to hide, type to rename; hide rows with none; totals on or off.
  - **Style:** text size and color, border, background (or see-through), title size and
    position, title and heading bands, grid lines, row shading and spacing.
  - **Copy as table** (in its Details, or right-click › Copy as Table): the legend goes on the
    clipboard as a table for Excel or Numbers, without the symbols. Each quantity is split into a
    number column and a unit column (36.59 | sf), so the numbers work in formulas.
  - Save a legend to the Library to place the same one again.
- **Summary report** (Review › Summary, ⇧⌘R):
  - **PDF** or **CSV**;
  - the shown or all markups, with the columns you pick;
  - grouped by page, type, status, layer, author or any custom column;
  - **subtotals and a grand total**;
  - optionally a **snapshot of each markup** with its surroundings, which suits punch lists.
- Markups CSV export also includes the custom columns.

## Forms

- **Fill in** any PDF form: text fields, check boxes, radio buttons and dropdowns become live fields
  on the page. Tab moves between them. Values are saved into the PDF's own form fields, so any
  PDF app shows them.
  - The field's own text size and alignment are used. Read-only fields show as part of the page.
  - **Signature fields** show as a yellow **Click to sign** box until they're signed; clicking it
    opens the sign dialog (see Digital signatures).
- **Make forms** with the **Forms** toolbar: Text field, Check box, Radio button (same name = one
  group) and Dropdown. Drag or click to place a field.
- **Edit fields** (the switch in the Forms toolbar) lets you change any field, the PDF's own
  included; turn it off to fill the form in.
  - Click a field to select it; drag to move it, drag a handle to resize, arrow keys to nudge
    (Shift: 10 pt), Delete to remove it.
  - In Details: name, tooltip, **font** (the standard PDF fonts, or any font installed on your
    Mac), **size** (or **Auto**, which fits the text to the box), text color, alignment, border
    and fill, several lines, max characters, read-only, required, and a dropdown's choices.
  - Changes go into the PDF's own field, in the standard places every PDF app reads, with a
    fresh look drawn, so Acrobat, Bluebeam and Preview show them too. The rest of the field
    (scripts that format or add up values, tab order) is left as it was.
  - An installed font is embedded whole (people may type any letter later), which adds to the
    file size; the standard fonts add nothing.
  - Fields made or changed in other apps (e.g. Bluebeam) show here with their font, size, color,
    alignment, border and fill; **Auto** size fits the text to the box as you type, as Acrobat and
    Bluebeam do.
- **Unlock all fields** turns read-only off on every field, signature boxes included, so a form
  someone "closed" by making it read-only (Acrobat's Fill & Sign can do this) can be filled in
  and signed again. Fields that are already digitally signed are left alone. If the form was
  signed by hand, PlanMark reminds you to fill in only the blank parts, because changes to the
  signer's answers won't show. A flattened form has no fields left to unlock.
- **Clear form**, **Export data** (CSV of field names and values) and **Flatten form** (burns the
  values into the page; can be undone) are in the Forms toolbar.
- **Fields panel** (right rail): every form field by page, with its type, like Bluebeam's Forms
  panel. Click one to go to it and type in it (with Edit fields on, to select it for editing).
  The buttons at the top add each kind of field and switch Edit fields on and off.
- **Links panel** (right rail): every link by page, the PDF's own and PlanMark's, showing the
  text it's on and where it goes. Click one to see it on the page; **Go** follows it.
- Try it with `samples/form-test.pdf`.

## Text markup: select, highlight, underline, strike through, replace

- **Select text** (Markup): press on a word and drag, and the selection runs through the text in reading
  order, across lines, like in any app (or click a line of text). Starting the drag on empty paper,
  or holding ⌥, draws a box instead, which also works on scans. A small menu offers
  **Highlight**, **Underline**, **Strike**, **Replace…** and **Copy**. The marks snap to whole
  characters. **Copying a schedule or table:** drag a box over it (or select through it); rows come
  out as lines and wide gaps as tabs, so it pastes into Excel cells.
- **Highlight**, **Underline**, **Strikethrough** and **Replace text** are also tools of their
  own, for marking up one passage after another.
- **Replace text** strikes through the old wording and adds a caret.
  - The new wording sits in a note that pops up when you point at or select the markup, like
    Bluebeam's hidden callout. Tick "Always show the note" in Details to keep it visible.
  - It's saved as the standard "replace text" comment, so Acrobat and Bluebeam show the
    replacement in its pop-up note.
- Underlines and strikethroughs are saved as standard PDF Underline and StrikeOut markups.

## Flags

- **Flag** (Markup toolbar): click anywhere on the sheet to stick a flag there, drawn like a paper
  sticky page flag: a colored tab whose pointed end marks the spot, with a see-through sticky end.
  The first words of its note are written on the tab, and the tab widens to fit them. Double-click the tool to drop several in a row. Or right-click the page › **Add Flag
  Here**.
- **Details** shows its note ("Why", optional) and color, with **‹ Previous flag** / **Next flag ›**.
  Right-click the page › **Next / Previous Flag** steps through every flag in the file, page by page.
  Double-click a flag (or any markup) to open its Details; type the note and press Return to finish
  (Shift+Return for a new line). Selecting a markup with one click doesn't open Details; Escape
  deselects and closes them.
- Drag a flag to move it; drag the round handle above a selected flag to turn it (Shift: 15° steps).
- Flagged pages show a flag on their thumbnail; flags are listed in the Markups list (sort by Type to
  group them).
- Saved in the PDF with their note, so Acrobat, Bluebeam and Preview show them too. Move, recolor,
  delete, lock and hide like any markup.

## Bookmarks, page labels & sheet links

- **Bookmarks** (Marks, left rail): the PDF's bookmarks as a tree. Click one to go there.
  - **+ Add** (or **⌘B**, Ctrl+B on Windows, from anywhere; also Page › Add Bookmark…) bookmarks
    this page, named from its sheet number and title.
  - **+ Child** bookmarks this page *inside* the selected bookmark, one tier down (like a folder).
  - **From sheets** makes one bookmark per sheet. If the set has more than one discipline (C-…,
    S-…, E-…), it offers to group them under a parent bookmark per discipline (Civil, Structural,
    Electrical…).
  - **Tiers (children):** drag a bookmark onto the middle of another to put it inside; drop on the
    top or bottom edge of a row to put it before or after. A blue outline / line shows where it lands.
    Faint lines at the left show each tier. Tiers save into the PDF, so other PDF apps show them too.
  - **Right-click** a bookmark: Add Bookmark Below, Add Child Bookmark, Make Child of Bookmark
    Above, Move Out a Level, Move Up / Down, Expand All / Collapse All, Rename, Delete.
  - **Keys** (click a bookmark first): Tab makes it a child of the one above, Shift-Tab moves it
    out a level, ↑ ↓ pick the next one, → ← open and close a parent, ⌥↑ ⌥↓ reorder, Return renames,
    Delete deletes.
  - The buttons at the bottom do the same: ✎ renames (or double-click), ↑ ↓ reorder, ⇥ child of
    the one above, ⇤ out a level, ⊞ expands all, ⊟ collapses all, ✕ deletes.
- **Page labels** (Pages › Labels…, or Insert › Page labels): name each page, usually by sheet
  number.
  - **Use sheet numbers** reads them off the sheets; **Number them…** adds a prefix and numbers.
  - Labels show in the page box (e.g. **C-101** · 3 / 12), the thumbnails and the Markups list.
  - Type a label in the page box to jump to that sheet.
- **Links:**
  - **Link tool** (Insert, or I): drag a box, then link it to a page, a sheet in the open drawing
    set (another PDF), or a web address.
  - **Auto-link** (Insert) finds every sheet number in the drawing text ("SEE C-102",
    "5/C-501", "MATCHLINE - SEE C-101") and links it to that sheet. A sheet's own number in its
    title block is skipped. With a drawing set open, it also links to sheets in the set's other
    PDFs. Running it again replaces the earlier auto-links.
  - **Batch link** (Insert) does the same across **every PDF in the open drawing set**, or every
    open PDF: each file's references link to whichever file and page the sheet is in. Then each
    file is saved, and files it had to open are closed again. Untick *Save each file* to review
    them in tabs first. Running it again replaces the earlier links. **Remove links** takes out
    every link that Auto-link or Batch link made, across the same files. Links save as standard PDF
    links (to a page, or to a page in another file by relative path), so they work in Bluebeam
    and Acrobat too, as long as the files stay together in their folders.
  - **Link look** (like Bluebeam's link appearance): Invisible, **Box**, **Underline** or
    **Highlight**, in any color, with a line width and solid or dashed lines for boxes and
    underlines. Pick it in Auto-link and Batch link (it's remembered for new links, including the
    Link tool). Change one link in Details, or press **Use for all links** there to restyle every
    link in the file. Visible links save with their look, so Bluebeam, Acrobat and Preview show
    them the same way, and they print. Invisible links show a faint box in PlanMark only.
  - **Click a link to follow it.** **Back** (the ↩ in the page box, or ⌥⌘←) returns to where
    you were. ⌥-click a link to select it for moving, resizing or changing its target.
  - Links already in a PDF (from CAD or Bluebeam) work the same way.
  - Moving or deleting pages keeps bookmarks, labels and links pointing at the right sheets;
    links to a deleted page are removed. All of it can be undone.
- **Saved as standard PDF** so other apps use them too:
  - bookmarks as the PDF outline;
  - labels as page labels;
  - links as invisible Link annotations: within the file, to another PDF by a path relative to
    this one (so a project folder can move), or to a web address.
- Try it with `samples/sheet-links-test.pdf` (three sheets that reference each other).

## Layers

**Layers** (left rail) lists every layer in the PDF, in one list like Bluebeam's Layers panel:
- layers the drawing was exported with from CAD, tagged *drawing*;
- markup layers you make in PlanMark or that came from Bluebeam or Acrobat.

- **Eye:** shows or hides a layer, both its drawing linework and its markups.
  **Show all / Hide all** do every layer.
- **+ Layer** makes a markup layer. **New markups go on** picks the layer for new markups (or click
  a layer's name). Every markup also has a **Layer** picker in Details.
- **Rename** works on any layer. **Delete** is for markup layers only; their markups stay, with no
  layer. Drawing layers can't be deleted.
- The Markups list filters by layer, and the CSV export has a Layer column.
- **Saved as standard PDF layers** (optional content groups):
  - each markup points at its layer with /OC;
  - which layers are on is saved as the file's default view;
  - so Bluebeam, Acrobat and Preview show the same layers and hide the same things.
- **Several layers with one name** (sheets put together often have them) share a line in the list. If
  some of them are off in the PDF, each stays as it is, on screen, in print and in a save, until you
  click that line's eye, which hides or shows them all.
  - A markup already in the PDF stays on its own one of them, hidden or not, when you edit, print, flatten
    or save it, and when its page is copied. A new markup goes on one that shows.
  - A markup another app put on a rule about several layers ("only while both are on") keeps that rule. Its
    Layer in the Details panel says **Several layers (set in the PDF)** until you pick another.
  - **Merge markups**, and markups carried onto a revised drawing, go on the same layer in this PDF. A layer or
    rule it doesn't have is added, hidden if it was hidden. (During a live session it can't be, so those
    markups are left out, and PlanMark says so.) A markup that only went to another layer counts as changed.
  - A Bluebeam Cloud+ with its text and a cloud on different layers comes in as a group of separate markups.
- Flattening keeps a markup on its layer, so a flattened markup layer can still be turned off.
- **Pick several layers**: click a layer, **Shift-click** another to take everything between, or
  **⌘-click** (Ctrl-click on Windows) to add or take one. The eye on a picked layer, and the buttons
  (**Show N / Hide N / Flatten N…**), then work on all the picked ones. Double-click a layer (or use
  **New markups go on**) to put new markups on it.
- **Flatten…** (bottom of the Layers panel, or Tools › Flatten Layers…): the drawing's own layers
  (the CAD layers it came with) become plain drawing. What's on showing layers stays, always on; what's
  on hidden layers is **deleted** (the confirmation lists them, so show one first to keep it); the
  layers leave the list (with layers picked, only those). Markup layers stay; a drawing layer that also
  has markups on it (PlanMark's or another app's) has its drawing flattened and stays in the list for
  them, shown or hidden as it was. Drawing shown only when
  several layers are on is worked out from the flattened ones' state and stays tied to the others. A
  layer used somewhere PlanMark can't safely change (a damaged part of the PDF, or an old-style
  drawing block that borrows its page's layer names) is left as it was, and you're told which. ⌘Z undoes it; save to keep it. Handy for designer CAD PDFs with dozens of layers.
  Flattened layers stay gone after saving and opening again. (A file saved by an earlier PlanMark could
  bring them back, empty; flatten it again and save.)
- Try it with `samples/layers-test.pdf`, which has three CAD layers, one of them off.

## Review: status & comments

- Every markup records **who made it and when**. Set your name at the top of the Markups panel
  (the Mac app fills in your macOS account name the first time).
- Select a markup and use the **Review** section in Details to set its **status** (None, Accepted,
  Rejected, Cancelled, Completed), write a **comment**, and add **replies** (⌘Enter sends). You can
  delete your own replies.
- **Right-click** a markup on the page or in the Markups list for a quick status menu, Comment…,
  Reply… and Delete.
- Each status change is logged (who and when); the latest shows under the status and the full
  **status history** is one click away.
- Filter the Markups list by status, by author, or to markups that have comments.

## Merge coworkers' markups

**Review › Merge markups** (or Markups › Merge Markups from Copies… in the Mac app) brings the
markups from coworkers' copies of the same PDF into the one you have open. Pick one or more copies:

- Markups only in their copy are added on the same page, with their author.
- A markup in both copies (PlanMark recognizes it by its id) is updated only if their copy changed
  it more recently (status, comments), and replies from both are kept. Otherwise yours stays.
- Markups already here are skipped, so merging the same copy twice adds nothing.
- Markups made in other apps in their copy aren't brought over (the summary says how many).
- Undo takes it all back; Save keeps it.

## Live sessions (mark up together)

Several people mark up the same PDF at the same time, each in PlanMark on their own computer,
through a folder you already share (a OneDrive or SharePoint folder synced to each computer).
- **Start:** open the PDF from the shared folder, then **Review › Live session** (or **Start a session…**
  in the Sessions panel), and choose **On the PDF I have open**. (Or load files into the session: see below.) Give it a name, type yours, and pick when it ends: today, in a week or two, any
  date and time, or no end date. You're the host.
- **Come and go:** everyone can leave and come back until the host finishes it. So can the host:
  **Leave for now** saves the PDF as it is so far and the session stays on, also with your computer off.
  You go back in from the Sessions panel, on the same computer, and get what was done meanwhile. Other
  people can join while the host is away.
- **The end date** doesn't end it by itself, so nothing anyone did is lost: from then on nobody new can come
  in, and everyone is told. Someone who was in it can still send changes they hadn't sent. The host
  finishes it, or gives it more time (click the date in the panel; the name changes there too).
- **Join:** anyone who opens that PDF from their copy of the folder sees *“Alex has a live session on
  this PDF” — Join*. Type your name.
- Markups each person adds, changes or deletes reach the others within seconds (as fast as OneDrive
  syncs). Two people changing the same markup: the later change wins. Undo only undoes your own
  changes; it never takes back someone else's.
- **If something's not getting through**, the Sessions panel and the hint line say what's wrong (sign in
  again, no internet, OneDrive busy). Your changes are kept and sent once it works. Someone not heard
  from for a while is marked so in the list, and you're told if it's the host.
- **Pictures** (picture and PDF stamps, Snapshots, field photos) go to everyone too, up to 60 MB each.
  A big one can come in a little after its markup: an empty frame shows until then. Everyone needs
  this version or later: an older PlanMark neither sends its pictures nor gets the others'.
- **The Sessions panel** (left side, one panel with Projects; **Review › Session** or ⌥C opens it too):
  who's in and which page they're on, who was in before and when, and the **record**: everything everyone
  did since the session started, day by day, with the chat in it. Show all of it, only markups, only chat,
  or only who came and went (and for how long); click a line to go to that markup. Hide the panel and its
  button shows how much is new.
- **When you're not in one**, the panel lists the sessions this computer has been in: **Enter** the open
  ones, or read the **Record** of any. **Join a session…** is for one you were invited to.
- **Saving:** only the host saves the PDF (so two people never save over each other); the others'
  changes reach it through the session. A guest's Save says so; Save As still makes their own copy.
  The host's Save As makes a copy too, and the host stays on the session's PDF: that's the one the others
  are waiting for, so the session can't be finished until it's saved.
- **Page changes** (rotating, adding or removing pages, editing the drawing itself) wait until the
  session ends, so everyone keeps the same pages.
- **Finish:** the host's **Finish session…** saves the PDF with everyone's changes and closes the session for
  all; the others are told, and their copy of the PDF updates as OneDrive syncs it. Before saving, it
  waits up to a minute for everyone's last changes to come in, and if someone's can't be confirmed it
  names them and asks. If a change still misses the saved PDF, the person who made it is told, and
  PlanMark keeps it for them (see below). While the host is ending
  it, the others' markups wait a moment (**Keep working** carries on anyway). A guest can
  **Leave for now** at any time. If the host closes PlanMark mid-session, opening the PDF again offers
  *Carry on hosting* (unless it has ended, or someone else hosts it by then). Only on that computer: if
  it can't be used any more, join from another one to get everyone's changes, then save the PDF and
  start a new session.
- **Changes that didn't get there in time** (you were offline, or had PlanMark closed, when the host
  finished): PlanMark keeps them on your computer for two months. Open the saved PDF and a bar at the top says
  how many are missing: **Add** puts them in as one step of Undo, and Save keeps them; **Not now** asks again
  the next time; **Leave out…** drops them. If someone changed the same markup later in the
  session, theirs stays. If a markup may have been moved, changed or deleted in the PDF since, PlanMark asks
  before it puts yours in its place. For a session in OneDrive, get the saved PDF from the host, open it, and choose **Add to this PDF** on the session
  in the Sessions panel.
- **Load files into the session:** one or more PDFs from anywhere, in place of a PDF in a shared folder. It needs
  your Microsoft work sign-in. Copies go into a folder in your OneDrive, and you share the session with a
  link or an email invitation. The PDFs you loaded stay as they are until you finish it.
  - **Files** in the Sessions panel lists them, with who has each one open and how much is new. Click one to open it. The
    host adds more with **Add files…** (up to 50), from the computer the session was started on.
  - The record, the chat and the people are for the whole session; each line says which file it's about. What
    happens in files you don't have open shows a little later than in the one you're in.
  - The host's Save keeps the file in the session. **Leave for now** closes its files here, apart from
    any with something that isn't in the session, and **Enter** opens the one you were in.
  - **Finish session…** opens each file in turn and saves it with everyone's changes. Then it asks where they go: **over the PDFs
    they were loaded from**, **in a folder** you choose, or **not now** (**Save the PDFs…** on the session in the panel
    does it later, on the same computer). A PDF that has changed since it was loaded is never written over: the finished one
    goes next to it, as “… - from session.pdf”, and never in place of another file. If one file can't be finished, it stops there, and Finish session
    (in the panel, also after PlanMark was closed) carries on from that one. The finished ones can be saved meanwhile.
  - Everyone who was in it can open the finished PDFs from the Sessions panel, under **Finished**.
  - Everyone needs this version or later. A PDF locked by a signature can't be loaded.
- **If the end can't be written** (the host is offline), the host is asked: stay in the session, and
  nobody has been told it ended; or end it anyway, and PlanMark keeps trying to tell the others, the next
  time it's opened too. The host is also told if any of their own changes haven't been sent, and a guest
  in a OneDrive session is told if their copy is missing anything.
- **If someone else takes over hosting**, the first host is told, with what hadn't been sent yet.
  **Join** (the bar at the top) sends it, and what they've changed since.
- **Changes made outside the session** (before joining, or after leaving) go to everyone when you join,
  also if PlanMark was closed in between, as long as the PDF or your copy of it was saved. It works from
  the invitation link too: PlanMark remembers the changes themselves, on that computer. If someone else
  changed the same markup later, theirs stays.
- **The drawing changed in your copy** after leaving (pages moved, added, deleted, turned, resized or
  replaced with Slip Sheet, content edited, or markups flattened): that copy can't go back into the
  session, as markups would land in the wrong place, or be there twice. If this PDF's drawing isn't
  the one the session started from (changed in another program, or the new one hasn't synced to this
  computer yet), PlanMark asks before joining. Changes you made and saved on such a copy
  don't go along later from the right one either, unless you say so when it asks. What you changed before that is sent when you join
  from the invitation, or once it's undone; what you change after it stays in your copy.
- **Not like a server:** the record is kept as files in the shared folder, so anyone who can change that
  folder can change it, and nobody in a session can be kept from saving or printing a copy.
- **How it works:** a folder named after the PDF (`Plan.pdf.planmark-session`) sits next to it. Each
  person's PlanMark writes only its own small file in it, a line per change, and reads the others',
  so OneDrive never has two people writing one file (no conflict copies). Pictures are in files of
  their own there (`pic-….jsonl`). The folder stays after the
  session as its record; delete it whenever you like.
- **Review › Session records** lists the live sessions on the open PDF (newest first: when, its name, how long,
  host, who took part, how many changes and messages). Pick one for its timeline: who did what, on
  which sheet, and the chat; show everything, changes only or chat only; click a change to go to that
  markup (if it's still there). **Save as PDF** makes a report of it to file with the project.

## Projects (a shared folder of drawings in OneDrive)

The **Projects** tab of the Sessions panel (left side) needs your Microsoft work sign-in (Preferences › Account).

- **New project…** makes a folder in your OneDrive (Apps › PlanMark › "<name> (PlanMark project)"). **Invite…** emails people in your company; **Copy link** gives a link they open with **Open from link…**. Projects you made or were invited to are listed (a new invitation can take a few minutes to show).
- **Add PDFs…** (or **Add open PDF**) puts drawings in it. Open one and mark it up: everyone's markups (pictures included) go to everyone as they're made, without checking anything out, and there's nothing to save.
- To change the drawing itself (its pages, its content, a revised sheet), **Check out…** it: only one person at a time. **Edit pages…** opens your private copy; **Check in…** makes it the next version, with every markup in it. **Check in a PDF…** brings in a revised PDF from disk, and can carry the markups onto it first (by page number). **Undo check-out** gives it back; the project's owner can release anyone's check-out, and anyone can once it's a day old.
- **Versions** lists every version with who checked it in and why: open one to look at it, or **Restore…** it as the newest version. Nothing is ever deleted: a removed drawing can be put back.
- The panel shows who has what checked out, who's looking at which drawing (and page), and the project's **Record** of what everyone did. **Comments** lists every markup with words, replies or a status across the project's drawings; click one to go to it, or export the table to Excel.
- When someone checks in a new version of a drawing you have open, **Reload** brings it in (your markups carry over).


## Export just the markups (.bax)

**Review › Export markups** saves the markups alone, without the drawing, as a .bax file: small enough
to email, and it goes back onto the same drawing in Bluebeam (Markups › Import) or PlanMark
(Review › Import markups). Replies, status, pop-up notes and groups go with each markup; pages are
named by sheet label so they land right even if the set was renumbered.

## Import a markup file (.bax)

**Review › Import markups** (or Markups › Import Markups (.bax, .fdf)… in the menu bar) brings in a
markup file exported from another markup app (in Bluebeam Revu: Markups list › Export › .bax).
Open the PDF the markups belong to first.

- Each markup goes on its page; when the sheets were renumbered, PlanMark matches them by sheet
  label (C-101…) instead.
- The common kinds (text boxes, callouts, clouds, shapes, lines, highlights, measurements…) become
  PlanMark markups, with their author, comments, replies and status. Measurements keep their
  scale. Anything PlanMark doesn't edit yet shows as it was made, like any other app's markup in a
  PDF (move, comment, flatten or delete it).
- Markups already in the PDF are skipped, so importing the same file twice adds nothing. Markups
  for pages this PDF doesn't have are left out (the summary says how many).
- Custom column values from the file aren't brought in yet.
- One Undo takes it all back; Save keeps it.

## Markups as FDF (.fdf): Bluebeam, Foxit, Acrobat

FDF is the markups-only file every major PDF app reads and writes: Bluebeam Revu (Markups list ›
Import / Export), Foxit PDF Editor (Comment › Import / Export) and Acrobat (Comments › Import /
Export).

- **Review › Export FDF** (or File › Export › Markups as FDF (.fdf)… in the menu bar) saves the
  markups alone, as an .fdf file. Each markup goes with its look, so it shows as drawn in PlanMark,
  with its replies, status, pop-up note and group. Open the same drawing in the other app and
  import it there.
- **Review › Import markups** takes .fdf files as well as .bax files. Open the PDF the markups
  belong to first; each markup goes on the page with the same number.
- PlanMark's own markups come back whole. One that's already here is updated to the file's version
  (so a reviewer's changes made in Bluebeam or Foxit come in), and replies from both are kept.
- Other apps' markups become PlanMark markups where PlanMark can edit them, as with .bax files.
  Markups already in the PDF are skipped, and so are things that aren't markups (form fields, file
  attachments) and anything that could run when the PDF opens.
- One Undo takes it all back; Save keeps it.

## Markups from other apps

PDFs often arrive already marked up in Bluebeam, Acrobat or Preview. With the **Select** tool,
those markups get a dashed outline when you point at them, and they're listed in the Markups
panel under **From other apps**.

- **Common kinds become PlanMark markups when you click them:** rectangles (and clouds), ellipses,
  lines, polylines, polygons, pen strokes, text boxes and callouts, highlights, underlines and
  strike-throughs. After that you can move them, resize them, restyle them, edit their text and
  delete them like your own. They keep their author, dates and comment, and **replies and status
  changes** made in the other app come along too. Clicking one doesn't count as an edit: the
  file is only marked changed once you change something. It's selected at once; the original is
  taken out of the PDF in the background a moment later (saving, printing and page changes wait
  for that, so a markup is never saved twice).
- **Measurements** (lengths, polylengths and areas from Foxit, Acrobat, Bluebeam…) become PlanMark
  Length, Polylength and Area markups, at the scale they were made with: where no viewport has
  that scale, one is added (the whole page, or a box around the measurement). The name written
  with the value (Foxit's "HMA / 18.51 sq yd") becomes the markup's **Subject**, so legends,
  totals and reports group by it; areas measured in square yards stay in square yards (Details ›
  Area in). This happens by itself when the file opens, so they're in the Markups list, totals and
  legends straight away (**Make N measurements editable**, at the top of "From other apps" or in ⌘K,
  does it again if needed). Names that differ only by capitals ("5ft", "5FT") are merged.
- **Everything else stays as the other app made it** (stamps, sticky notes, file
  attachments, sounds…), so it keeps its exact look. Click one to select it, then:
  - **drag** it to move it;
  - edit its **comment** in Details;
  - press **Delete** (or use Delete in Details) to remove it, along with its pop-up note and replies.
- All of this can be undone with ⌘Z and is saved back into the PDF.
- **Going the other way:** PlanMark saves its markups as standard PDF annotations, with text
  written as plain PDF text wherever possible (as Foxit and Acrobat do), so other apps can read
  and edit them. Measurements keep their name, value and scale. Two things only PlanMark can
  fully edit: **legends** (other apps show them as a picture) and the **extra arrows on a callout
  with more than one leader** (the PDF standard allows one, so other apps can move the text box
  but not the extra arrows).
- **Legends in Bluebeam** keep counting there, like its own: once a markup it counts is changed in
  Bluebeam, it redraws the legend in its own style. Some legends stay a picture there instead, so their
  numbers stay as PlanMark saved them: a tally by status, author or layer, markups picked or left out by hand,
  and one with radius or grade measurements, volumes at a scale that isn't in feet, dimensions with words of
  their own, lengths along a slope, measurements shown in other units (Preferences), symbols of your own,
  grouped markups, or looks Bluebeam isn't known to count. So does one Bluebeam would add more to: another
  markup just like a listed one that the legend doesn't count, or another app's markup with a listed subject.
  PDFs saved by older versions of PlanMark leave out a setting Bluebeam needs to add up **volumes**: a legend
  made in Bluebeam shows their total 864 times too big (each volume's own label is right). Open the PDF in
  PlanMark and save it again, and the setting is there. A PlanMark legend with volumes, a picture until then,
  can become one that Bluebeam keeps counting. In a signed PDF only its volumes, and the legends that count
  them, are saved again, so other apps list those as changed after signing. In one certified or locked against
  markups, or whose password doesn't allow them, nothing is brought up to date: its volumes and legends stay
  exactly as they are, also when you fill in its form or sign it.

## Keeping your work safe

- **Autosave & recovery:** while a document has unsaved changes, PlanMark keeps a copy of it
  (markups and all) in its own folder, written a few seconds after you pause and at least every two
  minutes, also if you never pause or keep switching between PDFs (a very big PDF's copy takes some
  seconds more to make). Every open PDF with changes gets its own. Saving or closing the document
  deletes the copy.
  - If PlanMark quits unexpectedly (a crash, a power cut, a forced restart), the next launch offers
    to **reopen** the copies. They open as edited documents, still tied to their files: save to keep
    the changes. In Windows, PlanMark first asks if a PDF from a network folder may be saved back there.
    If not, Save asks where to put it. If that folder can't be reached when you save, PlanMark says so and
    offers to save another file. **Not now** asks again next time; **Delete the copies** throws them away.
    One that can't be reopened (its password isn't entered, say) is named, and its copy is kept and
    offered again next time.
  - Quitting with **Don't Save** deletes the copies too.
- **Previous versions** (File › Previous Versions…): before PlanMark saves over a file, it keeps a
  copy of the old one. It keeps the last five, plus the first of each day for two weeks, and makes at
  most one every ten minutes while you're the only one saving. A file someone else changed is always
  kept before yours replaces it. **Open** opens a version as a separate copy; **Restore** puts it back
  as the file (the current file is kept as a version, so a restore can be undone the same way).
  These copies are on this Mac only (in ~/Library/Application Support/PlanMark). OneDrive also keeps
  its own version history online (right-click the file in Finder › View Online, then Version History).
- **Changes by others (OneDrive, coworkers):** PlanMark notes the file's date and size when it opens
  and saves it.
  - If the file changed in the meantime, **Save** asks first: **Save a copy…** (then use Compare to
    see what differs), **Replace their version**, or Cancel. Return presses the blue button, never the red one.
  - Coming back to PlanMark also checks. A bar at the top offers **Reload** (their version) or
    **Keep mine**.
  - If the file was moved or deleted, Save asks before writing it there again.
  - If PlanMark can't check the file (its network folder is off, say, or its date couldn't be read when it was
    opened), it says so and doesn't replace it unasked. A copy saved instead never goes over the file itself.
- **Every save is checked:** the new PDF is opened again before anything is written over your file.
  If it doesn't open, or a page is missing, nothing is written and you get a message (your changes
  stay open, and the recovery copy is kept).
- **Password-protected PDFs** open and save like any other.
  - A PDF that needs a password to open asks for it (a wrong one asks again).
  - PlanMark saves it with the **same** passwords, permissions and encryption it came with: RC4 or
    AES 128/256-bit (the standard PDF security used by Acrobat, Bluebeam and others). Your markups
    are encrypted with it.
  - The author's permissions are respected. If they don't allow markups, the PDF opens read-only.
    If they don't allow changing the pages or content (page edits, Edit Text, redaction, flatten,
    headers and footers, OCR), those ask for the **permissions password**. The padlock at the top
    shows the security settings and unlocks the PDF with the permissions password.
  - **File › Security…** (or the padlock) sets, changes or removes a PDF's security: a
    password to open it, and a permissions password limiting printing (none, low or high
    resolution), changes (none; adding, deleting and turning pages; forms and signing; markups,
    forms and signing; anything but taking pages out) and copying. It's saved with AES 256-bit
    encryption, which Acrobat, Bluebeam Revu and Foxit open. A password box left blank keeps the
    current password. A signed PDF's security can't be changed (that would break the signature):
    set it first, then sign.
  - Certificate and rights-management (DRM) protection aren't supported.
- **Tests:** with the dev server running, open http://127.0.0.1:8765/tests/ to run the regression
  tests:
  - opening and saving every markup type, stacking order and measurements;
  - password-protected PDFs (files made by macOS, and AES files checked against PDF.js);
  - redaction, headers and footers, and page changes.

  Run them before each release.

## How it's saved (compatibility)

- **Viewports** use the page's standard PDF viewport list with measurement info (ISO 32000 §12.9).
  This is the same structure Bluebeam uses, so scales should carry between the two apps.
  PlanMark also reads viewports created in other apps.
- **Markups** are saved as standard PDF annotations (text box, line, polyline, polygon, square,
  circle). Each includes a stored drawing of exactly what PlanMark shows, so it looks the same in
  Acrobat, Bluebeam, Preview and others.
  - Multi-arrow callouts are editable as such only in PlanMark.
  - Another app that edits a markup may redraw it its own way.
- **Review data** is saved the standard way: author (/T), subject, created/modified dates, the
  comment in the annotation's text, and each reply and status change as a reply annotation (/IRT)
  using the PDF "Review" state model, which is what Acrobat and Bluebeam use for status, so they
  show up in those apps' comment lists.
- **Measurements** carry their scale the standard way (/Measure, as Foxit, Acrobat and Bluebeam
  write them), so other apps can read them as measurements. Each scale is stored once per file
  and shared by every measurement and viewport that uses it, so big takeoffs stay small. A
  measurement's Subject goes on the first line of its text, with the value under it ("HMA" /
  "18.51 sq yd"), which is how Foxit labels its own; each measurement is saved in the units it shows
  (square yards, square inches, meters…).
- Each markup also stores PlanMark's own data, so reopening the file in PlanMark keeps everything editable.

## AI apps (Claude and others)

Settings › **AI apps › Connect AI apps…** lets Claude work in PlanMark while you watch:
ask it to "count every hydrant on the C-sheets", "measure the 8-inch water main on C-104 at
1" = 40'", "find every LT01 to LT04 fixture tag", "what changed on C-104 since rev A?",
"draft an RFI from my open comments" or "what does this sheet say about pavement thickness?".
It looks at the sheets, reads their text and linework, runs symbol search, sets scales, compares
revisions and adds counts, measurements, clouds and notes; they appear live, and ⌘Z undoes each
request. It only saves when you ask.

- **Claude** (desktop app): **Connect**, then quit Claude and open it again. Use it in Chat (Projects too); Cowork, the website and the phone app run in the cloud and can't reach PlanMark.
- **Other AI apps** (Cursor, GitHub Copilot in VS Code, Gemini CLI, Codex): **Copy setup**, paste it into the settings file shown (keep what's already there), and restart the app.
- **Test the connection** starts the link the way the AI apps do and checks it answers.

**Reviewing what the AI adds.** With Settings › AI apps › **Hold AI markups for my review** (on
unless you turn it off), every markup an AI app adds or changes, or whose quantity it changes some other way (a new page scale, a viewport over it, a lowered confidence), is drawn dashed (a change to one you approved takes the approval away, kept in its history; the Approved list shows the quantity you approved) and left out of totals,
legends and the pay estimate until you approve it. The **AI chip** in the bottom bar shows how
many are waiting (or which AI app was working in the last 10 minutes); click it for **Review AI Markups**: each markup
with its page, quantity, how sure the AI was and why, and who added it. Click a row to see it on
the drawing; **Approve** (selected, or all) puts them in the totals, **Reject** deletes them (⌘Z
brings them back). Details › Approve / Reject does one at a time. Who approved each markup, and
when, is saved with it in the PDF (Review AI Markups › Show › Approved). The AI app can't approve
its own markups. With the hold off, only markups below the confidence cutoff ("AI markups need a
look when the AI is less than 80% sure") wait. Deleting pages, or markups that you made or
approved (also by removing count points or combining shapes), asks you first, and so does changing or
removing a pay item already in the bid schedule (showing old and new prices). Turning a profile
sheet keeps its horizontal and vertical scales with the drawing.

How it works: the AI apps use the Model Context Protocol (MCP). Connect adds PlanMark to the AI
app's settings file (keeping a `.planmark-backup` copy of it); the AI app then starts
`PlanMark --mcp`, which passes its requests to the running PlanMark (starting it if needed) over a
private connection on this computer. PlanMark sends nothing anywhere itself; what the AI app asks
to see (a page picture, its text) goes to that AI service like anything else you share with it.

Tools (37):
- **Documents:** list, open (PDFs in folders you're working in; others ask), switch, document info (pages, sheet labels, scales), save (asks once per document).
- **Looking:** a picture of a page or a region with the markups, page text with positions, find text (counts tags), the drawing's own linework (lines, arcs, circles, layers).
- **Takeoff:** create, change and delete markups (counts, lengths, areas, volumes, clouds, text), takeoff totals, symbol search, set a scale or viewport, trace a line along the linework, fill an area from a point, find every patch of a hatch, check overlapping areas, combine areas (subtract, intersect, merge, length inside an area), stationing (alignments, station and offset), pay items and the pay estimate. Each markup can carry the AI's confidence and reason.
- **Review:** the AI review list (waiting and approved), compare a page with another revision (each change with the words before and after, optional clouds), review comments for this PDF or the whole set (status, assignee, due date, replies), the drawing set's sheet list, and open a sheet by number.
- **Letters and specs:** make a letter (RFI, plan check comments or punch list) as a PDF in a new tab, and read a section of a spec book that's open ("39-2.01"), skipping its table of contents.
- **Pages:** turn pages, add blank pages, delete pages (asks first).
- **Show:** go to a page, zoom to a region, or select markups.

Ready-made requests (in Claude, the **+** menu › PlanMark): **What changed?** (compare with the
previous revision and list the changes per sheet, the way a revision log says them), **Draft an
RFI or comment letter** (from your open comments; it shows you the draft, then makes the PDF) and
**Check a sheet against the specs** (clouds each conflict with the section number).

Without an AI app: Compare › **Copy change list** copies the page's changes as a numbered list
("“8" WATER MAIN” → “12" WATER MAIN”"), and Issues › **Letter…** makes the comments shown into
an RFI, plan check comment letter or punch list PDF (to, from, subject, opening and closing
wording you can change).

## Code layout

- `src/main.js`: UI, tools, panels, page rendering (PDF.js), undo and saving
- `src/shapes.js`: how each markup is drawn, shared by the screen and the saved PDF
- `src/render-svg.js`: draws markups on screen
- `src/sessionfiles.js`: a live session with files of its own: its folder in OneDrive and its list of files
- `src/pdfio.js`: reading and writing PlanMark data in the PDF (pdf-lib)
- `src/pdfcache.js`: one parsed copy of the open PDF, shared by everything that reads it while a file opens (layers, other apps' markups, signatures…), so a big drawing set is read once, not five times
- `src/redact.js`: true redaction, and the rewriting of a page's content it shares with Snapshot and Erase Content; `src/textcheck.js`: checks that redacting moved no other text and left nothing under a box, and finds words at a box's edge
- `src/pages.js`: rotate, reorder, insert and delete pages
- `src/crypt.js`: password-protected PDFs (decrypt on open, encrypt again on save)
- `src/xref.js`: the list of objects at the end of password-protected PDFs and PDF/A copies, in one piece (Acrobat calls a certified PDF invalid when it has gaps)
- `src/btx.js`: Bluebeam Revu tool sets (.btx) and line style sets (.blx), read into the Library and line types
- `src/imagepdf.js`: opening PNG, JPEG and TIFF images as PDFs; `src/tiff.js`: reading TIFFs (pages,
  compressions) into PDF pages
- `src/icons.js`: every interface icon (Tabler Icons for generic controls, PlanMark's own for markup, measuring and PDF tools)
- `src/estimate.js`: estimates (totals, the PDF quote, the workbook); `src/xlsx.js`: a small Excel (.xlsx) writer
- `src/pins.js`: RFI, submittal and change order pins: what an item says, a pin's place on the sheet, the list, and logs from Excel
- `src/planchange.js`: plan changes priced for a change order (what's kept from before, the sums, the PDF)
- `src/mcp.js`: the AI apps' protocol (MCP) and tool list; the tools are in `main.js`. `mac/mcp.swift` and `win/Mcp.cs`: the link and the `--mcp` relay
- `src/asbuilt.js`: as-built closeout: the stamp, what each sheet still needs, and the clearest spot for it
- `src/letter.js`: letters from review comments (RFI, plan check comments, punch list) as a PDF.
- `src/sign.js`: digital signatures: incremental saves, signature fields and appearance, document time stamp fields, reading signatures (the apps sign and check them with the Mac Keychain (`mac/main.swift`) or the Windows certificate store (`win/Signing.cs`))
- `src/cms.js`: builds PAdES signatures (CMS with the signing certificate attribute); the apps only sign its attributes with the digital ID's key
- `src/tsa.js`: trusted time stamps (RFC 3161): the request, adding a server's time stamp to a signature, and reading and checking time stamps (the apps send the request and say whether the time stamp authority is trusted)
- `tests/`: regression tests (`tests/index.html`) and their sample files (`node tests/suite.js` runs them from the command line); `tests/icons.html` shows every icon
- `src/pagescale.js`: scales that measure other than they're called, and scales following a page that's resized or stitched
- `src/reuse.js`: one trace made into other measurements (Use for Other Items)
- `src/measure.js`, `src/units.js`, `src/geometry.js`, `src/fonts.js`: measurement math and helpers
- `vendor/fonts/`: Arimo, Tinos and Cousine (SIL Open Font License 1.1, `LICENSE-*.txt` beside them), the fonts review stamps are drawn in as outlines (src/stampfonts.js)
- `vendor/`: PDF.js 4.10 (Apache-2.0) and pdf-lib 1.17 (MIT); `LICENSE-tabler.txt` covers the Tabler Icons 3.24 drawings copied into `src/icons.js` (MIT)
- `vendor/nspell.esm.min.js`: nspell 2.1.5 (MIT, `LICENSE-nspell.txt`), the spell checker; `vendor/dict/`: the American English Hunspell dictionary from SCOWL (MIT and BSD-style, `LICENSE-en_US.txt`). PlanMark's construction words are in src/spellwords.js
