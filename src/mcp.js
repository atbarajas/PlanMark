// PlanMark for AI apps: the Model Context Protocol (MCP), so Claude (the desktop app's chats, Claude
// Code) can read the open drawings and do takeoff in PlanMark while you watch.
//
// The AI app starts "PlanMark --mcp" (a small relay, in mac/main.swift and win/Mcp.cs), which hands
// each JSON-RPC message to the running PlanMark, and PlanMark's page answers it here. Everything
// stays on this computer. The tools themselves are in main.js (they need the open documents); this
// file is the protocol and the tools' descriptions.

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export const INSTRUCTIONS = `PlanMark is a PDF markup and takeoff app for construction drawings, open on the user's computer. These tools work on the documents open in it, live: what you add shows up on the user's screen and can be undone there with Cmd/Ctrl+Z.

Coordinates are PDF points (1/72 inch) in the page's own space: x to the right, y UP, from the page's lower-left corner (before any page rotation; get_document gives each page's box and rotation). Pages are numbered from 1.

To look at a drawing, call view_page (a picture of the whole page or a region, with the PDF-point box it shows); then zoom in with a region to read details. get_page_text gives the text with positions, and find_text finds tags like "LT01" or "FH" across the pages, which is the most reliable way to count labelled items.

Measurements (length, area, volume) need a scale: the page's own scale, or a viewport (a region at another scale, which wins inside it). get_document lists them; set_scale sets the page's scale when the user tells you the scale (e.g. 1" = 20'), or adds a viewport when given a region. Counts don't need a scale.

Takeoff: create counts (give a count many points: each point becomes a count marker of its own, all with the same name, subject and pay item, so totals group them; every new id is returned), lengths ("measure" = 2 points, "polylength" = several), areas and volumes (polygon points; volume needs depth in inches). Give each a subject (e.g. "Water main", "Fire hydrant") so legends and the estimate group them. For lengths and areas, keep one markup per item type per page when you can; a count with 12 points makes 12 markers. symbol_search finds every copy of a symbol from one example box.

Exact takeoff from the drawing's own linework (vector PDFs): don't read coordinates off a picture when the line is in the file. get_vector_paths gives the lines, polylines, arcs, circles and closed shapes in a region, with exact points, color, width and layer (arcs and circles with center and radius); trace_path follows a line (lines and arcs joined end to end, e.g. a curb line) from one point on it to another and gives the true length along it, and can make the polylength. check_overlaps finds areas counted twice (e.g. between two pay items) and combine_markups subtracts, intersects or merges areas, or gives the part of a length inside an area. fill_area gives the closed area around a point (with islands as cutouts) and find_hatch outlines every patch of a hatch pattern; both can make the area markups. Points for markups can include { "through": [x, y] } between two points to make that side an arc (measured along the arc), and areas can be a circle ({ center, radius }) and have cutouts. view_page turn 90/180/270 turns a sideways sheet upright (pixel_to_pdf still maps the picture to PDF points).

Stationing: make an alignment from a polylength along the centerline (create_markups with alignment, or set_alignment on an existing one), tie it to stations printed on the plans with set_alignment known (two or three, to check they agree), then station_offset turns "21+37.38, 40.08' LT" into a point, and points into stations and offsets.

Bid items: list_pay_items gives the contract's pay items (the bid schedule), set_pay_items enters or updates them (merge matches on the item number, so an addendum can change one price). Give markups a pay_item when you make them (or later with update_markups): measurements count what they measure; any other markup (cloud, stamp, text, line…) counts as 1 of an EA or LS item, or give it a pay_quantity in the item's unit, and get_pay_estimate adds them up per item: takeoff quantity, installed this month and to date, percent of the contract quantity and dollars. A markup with a pay_item but no pay_period is takeoff only (not installed); a pay_period ("2026-11") marks it installed that month.

Confidence: give each takeoff markup you make a confidence (0–100) and, when it's low, a reason. The user sets a cutoff (80% unless changed): markups under it are drawn dashed and left out of totals and the pay estimate until the user approves them; the rest go in as usual (unless the user holds every AI markup for review: see Review). Be honest: a symbol half hidden under text, a line traced across a gap or a guess at which legend item it is deserves a low number.

Review: the user may have PlanMark hold every markup you add or change for their review (Settings › AI apps, on unless they turned it off; a change to an approved markup takes its approval away). Held markups are drawn dashed and left out of totals, legends and the pay estimate until the user approves them in the Review AI Markups window; the approval (who and when) is saved in the PDF. You can't approve them yourself: tell the user how many are waiting and that they're in Review AI Markups (the AI chip at the bottom of the window). list_ai_review shows what's waiting and what was approved.

Revisions and review comments: compare_pages compares a page with the same sheet in another open document (open the old revision with open_file first) and gives each changed spot with the text there before and after, so you can write a plain list of what changed (for a transmittal or revision log), and can cloud each change. list_comments gives the review comments (text, status, who it's assigned to, replies, sheet) for this PDF or the whole drawing set, for drafting an RFI, a plan-check comment letter or a punch list. A drawing set (list_sheets, open_sheet) lists the sheets of a project by number, title and revision. make_letter turns a letter you wrote (an RFI, comment letter or punch list) into a PDF in a new tab. get_spec_section reads a section of a specification book open in PlanMark, to check a sheet against the specs.

Pages: rotate_pages, insert_blank_pages and delete_pages change the PDF itself (one undo step each); the user is asked before pages are deleted.

Be careful with the user's drawings: don't delete markups you didn't make unless asked (the user is asked before markups that aren't yours waiting for review are deleted), and only save when asked.`;

// JSON Schema helpers
const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const numb = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });
const point = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 };
const rect = (description) => ({ type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description });
const docArg = { document: str('Which open document (an id from list_documents). Leave out for the one showing.') };

const MARKUP_PROPS = {
  type: { type: 'string', enum: ['count', 'measure', 'polylength', 'area', 'volume', 'polyline', 'line', 'arrow', 'rect', 'ellipse', 'cloud', 'text'], description: 'count: many points, one marker (markup) each; all their ids come back. measure: a length between 2 points. polylength: a length along several points. area / volume: a closed polygon. polyline / line / arrow: plain lines. rect / ellipse: give rect. cloud: a revision cloud (polygon points or rect). text: a text box (rect and text).' },
  page: int('Page number, from 1.'),
  points: { type: 'array', items: { oneOf: [point, { type: 'object', properties: { through: point }, required: ['through'] }] }, description: 'PDF points [x, y]. Between two points, { "through": [x, y] } makes that side a circular arc through that point (polylength, area, volume, polyline); after the last point of an area it bends the closing side.' },
  circle: { type: 'object', properties: { center: point, radius: numb('Radius in PDF points.'), radius_real: numb('Or radius in the page\'s units (feet or meters, from its scale).') }, required: ['center'], description: 'Instead of points (area, volume, polylength): a true circle.' },
  cutouts: { type: 'array', items: { oneOf: [{ type: 'array', items: { oneOf: [point, { type: 'object', properties: { through: point } }] } }, { type: 'object', properties: { center: point, radius: numb(''), radius_real: numb('') } }] }, description: 'Areas and volumes: holes subtracted from the area (each a list of points, or a circle { center, radius }), e.g. planting areas in a median.' },
  alignment: { type: 'object', properties: { name: str('e.g. "Elm Street"'), start_station: str('Station at the first point, e.g. "10+00" (default 0+00). set_alignment can work it out from known stations instead.'), reverse: bool('Stations run from the last point to the first.') }, description: 'polylength only: make it an alignment (stationing).' },
  rect: rect('[x0, y0, x1, y1] in PDF points (for rect, ellipse, cloud, text).'),
  subject: str('What it is, e.g. "Fire hydrant", "8in water main", "Pavement". Groups it in legends, totals and the estimate.'),
  name: str('A count\'s name (defaults to the subject).'),
  text: str('Text of a text box; or a note on any markup.'),
  color: str('Color as #rrggbb.'),
  depth: numb('For volume: depth in inches.'),
  layer: str('Layer name (optional).'),
  pay_item: str('The bid item it belongs to (its item number from list_pay_items), e.g. "12" or "12A". Its quantity then counts toward that item, converted to the item\'s unit.'),
  pay_period: str('Month the work was installed, "YYYY-MM" (with pay_item). Leave it out for takeoff (counts as Takeoff in the pay estimate, not as installed or paid).'),
  pay_quantity: numb('Only for markups that aren\'t measurements (cloud, rectangle, stamp, text…): how much of the pay item it stands for, in the item\'s unit. Without it, such a markup counts as 1 of an EA or LS item and isn\'t counted for other units.'),
  confidence: numb('How sure you are this markup is right, 0–100. Below the user\'s cutoff (80% unless they changed it), it is drawn dashed and left out of totals and the pay estimate until the user approves it; at or above, it goes in as usual (unless the user holds every AI markup for review). Give it for takeoff you inferred (a symbol you think is a hydrant, a line you traced through a gap).'),
  reason: str('With a low confidence: why you\'re not sure, for the user (e.g. "half hidden under text; could be a valve").'),
};
const PAY_ITEM = { type: 'object', properties: { no: str('Item number (the key).'), desc: str('Description.'), unit: str('Unit: LF, FT, YD, M, SF, SY, AC, M2, CY, CF, M3, EA (others like LS or TON can be listed but don\'t add up from markups).'), price: numb('Unit price in dollars.'), qty: numb('Contract (bid) quantity.') }, required: ['no'] };

export const TOOLS = [
  { name: 'list_documents', description: 'The documents open in PlanMark (tabs), which one is showing, and any open drawing set.', inputSchema: { type: 'object', properties: {} } },
  { name: 'open_file', description: 'Open a PDF from this computer in a new tab (or switch to it if it is already open).', inputSchema: { type: 'object', properties: { path: str('Full path to the PDF.') }, required: ['path'] } },
  { name: 'switch_document', description: 'Show another open document.', inputSchema: { type: 'object', properties: { document: str('Its id from list_documents.') }, required: ['document'] } },
  { name: 'get_document', description: 'A document\'s pages: number, sheet label, size and box in PDF points, rotation, and the scales (viewports) on each page; plus how many markups there are.', inputSchema: { type: 'object', properties: { ...docArg } } },
  { name: 'view_page', description: 'A picture of a page (or a region of it), with PlanMark\'s markups drawn on it, so you can see the drawing. Returns the image and the PDF-point box it shows. Use a region to zoom in.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Page number, from 1.'), region: rect('Optional [x0, y0, x1, y1] in PDF points to zoom into.'), width: int('Image width in pixels (default 1200, at most 2400).'), markups: bool('Draw PlanMark markups on it (default true).'), turn: int('Turn the picture 90, 180 or 270 degrees clockwise (a sheet drawn sideways comes out upright); pixel_to_pdf follows it.') }, required: ['page'] } },
  { name: 'get_vector_paths', description: 'The drawing\'s own linework in a region (vector PDFs): every line, polyline, arc, circle and closed shape, with exact points (PDF points), length (and area when closed) in real units when scaled, color, line width, dashed or not, and CAD layer; arcs and circles with center and radius. Longest first, with counts by layer, color and line width to narrow the next call (min_width / max_width pick out e.g. striping from thin lane lines). Hatching and text drawn as lines show up as many short pieces: raise min_length or filter by layer or color.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Page number, from 1.'), region: rect('[x0, y0, x1, y1] PDF points (default the whole page; keep it small on busy sheets).'), layer: str('Only layers whose name contains this.'), color: str('Only this stroke or fill color, #rrggbb.'), kinds: { type: 'array', items: { type: 'string', enum: ['line', 'polyline', 'curve', 'arc', 'circle', 'rectangle', 'polygon', 'closed_curve'] }, description: 'Only these kinds.' }, min_length: numb('Leave out pieces shorter than this, PDF points (default 1).'), fills: bool('Include filled shapes with no outline (default true).'), min_width: numb('Only lines at least this wide, PDF points (by_width in the answer shows the widths there).'), max_width: numb('Only lines at most this wide, PDF points.'), dashed: bool('true: only dashed lines (drawn with a dash pattern); false: only solid ones.'), hidden_layers: bool('Include linework on layers turned off (default false).'), points: bool('Include points (default true).'), max_points: int('At most this many points per path (default 300; longer ones are simplified within 0.02 pt first).'), limit: int('At most this many paths (default 200, at most 2000).') }, required: ['page'] } },
  { name: 'trace_path', description: 'Follow the drawing\'s linework from one point on a line to another (e.g. along a curb, gutter, pipe or fence line, through its arcs), choosing the shortest way along lines that join end to end, and give the true length along it and its points. By default only lines of the same layer, color and width as the one at the start are followed. With create it also adds the polylength.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Page number, from 1.'), from: point, to: point, tolerance: numb('How far from a line the two points may be, PDF points (default 3).'), same_style: bool('Only follow lines like the start one (default true).'), layer: str('Or: only lines on this layer (exact name).'), color: str('Or: only lines of this color #rrggbb.'), join: numb('Ends this close count as joined, PDF points (default 0.25; with dashed, the gap to bridge, up to 200).'), dashed: bool('Follow a broken (dashed) line drawn as separate dashes across its gaps; the gap is measured from the dash at the start unless join is given. The answer has the run end to end (length) and the part actually drawn (gaps.drawn_length).'), points: bool('List the points along it (default true; false for just the length).'), create: { type: 'object', properties: { subject: str(''), name: str(''), color: str(''), layer: str(''), pay_item: str(''), pay_period: str(''), type: { type: 'string', enum: ['polylength', 'polyline'] } }, description: 'Also add it as a markup (polylength unless type polyline).' } }, required: ['page', 'from', 'to'] } },
  { name: 'fill_area', description: 'The closed area around a point, from the drawing\'s own lines (like a paint-bucket fill): its outline on the lines\' centers (corners on their crossings, curves along their arcs), area, perimeter, and islands inside it as cutouts (e.g. planting areas). Hatching inside it is ignored. A point inside a filled shape gives that shape. With create it adds the area markup.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Page number, from 1.'), point: point, gap: numb('Bridge gaps in the outline up to this wide, PDF points (default 0).'), ignore_layers: { type: 'array', items: { type: 'string' }, description: 'Lines on layers whose names contain these don\'t count as edges (e.g. text, dimensions).' }, ignore_colors: { type: 'array', items: { type: 'string' }, description: 'Lines of these colors (#rrggbb) don\'t count as edges.' }, hatch: bool('Leave hatch patterns out of the edges (default true).'), min_hole: numb('Islands smaller than this across, PDF points, aren\'t cut out (default 18: text and small symbols).'), create: { type: 'object', properties: { type: { type: 'string', enum: ['area', 'volume'] }, subject: str(''), name: str(''), color: str(''), layer: str(''), depth: numb('Volume depth, inches.'), pay_item: str(''), pay_period: str('') }, description: 'Also add it as an area (or volume) markup.' } }, required: ['page', 'point'] } },
  { name: 'find_hatch', description: 'Hatch takeoff: give a point on a hatch (in the drawing, or its legend swatch) and get every patch drawn with that same hatch (same layer, color, line width, direction and spacing) on the page or in a region, each outlined with its area, and the total. Patch edges follow boundary lines where the drawing has them. With create it adds an area markup for each patch.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Page number, from 1.'), point: point, region: rect('Only patches in [x0, y0, x1, y1] (default the whole page).'), include_example: bool('Keep (true) or leave out (false) the patch at the point. Default: left out only when it looks like a legend swatch (small, under 2.5" each way, next to bigger patches).'), min_area: numb('Leave out patches smaller than this, square PDF points.'), ignore_layers: { type: 'array', items: { type: 'string' } }, ignore_colors: { type: 'array', items: { type: 'string' } }, create: { type: 'object', properties: { type: { type: 'string', enum: ['area', 'volume'] }, subject: str(''), color: str(''), layer: str(''), depth: numb(''), pay_item: str(''), pay_period: str('') } } }, required: ['page', 'point'] } },
  { name: 'check_overlaps', description: 'Find areas (and volumes) that overlap, so nothing is counted twice: between two groups (e.g. pay item 48.033 vs 48.065, or two subjects) or within one group. Exact, curved sides and cutouts included; shared edges and touching corners aren\'t overlaps. Returns each overlapping pair with the overlap\'s size, its share of the smaller one, and where it is.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Only this page (default all).'), ids_a: { type: 'array', items: { type: 'string' } }, subject_a: str('Areas whose subject contains this.'), pay_item_a: str('Areas on this pay item.'), ids_b: { type: 'array', items: { type: 'string' } }, subject_b: str(''), pay_item_b: str(''), min_area_pt: numb('Ignore overlaps smaller than this, square PDF points (default 0.5).') } } },
  { name: 'combine_markups', description: 'Combine areas (or volumes) on one page, as one undo step. subtract: the area in from (or the biggest of ids) minus the others (holes, or pieces if cut through); the ones taken out stay. intersect: a new area for the part they all share; the originals stay. merge: one area from them all, replacing them. inside: with a length (measure or polylength) and areas in ids, new polylengths for the parts of the length inside the areas. The result keeps the base markup\'s subject, pay item, month, layer, color and depth.', inputSchema: { type: 'object', properties: { ...docArg, op: { type: 'string', enum: ['subtract', 'intersect', 'merge', 'inside'] }, ids: { type: 'array', items: { type: 'string' } }, from: str('subtract: the area to subtract from (default the biggest).'), keep_originals: bool('Keep the markups a subtract or merge would replace (default false).'), subject: str('Subject for the result.') }, required: ['op', 'ids'] } },
  { name: 'set_alignment', description: 'Make a polylength (drawn along a centerline) an alignment, or change one: its name, start station, direction. known ties it to stations printed on the plans: give one or more { point, station } on the line and the start station is worked out (with two or more, it reports how well they agree).', inputSchema: { type: 'object', properties: { ...docArg, id: str('The polylength\'s id.'), name: str('e.g. "Elm Street"'), start_station: str('Station at its start, e.g. "10+00".'), known: { type: 'array', items: { type: 'object', properties: { point: point, station: str('e.g. "21+37.38"') }, required: ['point', 'station'] } }, reverse: bool('Stations run from its last point to its first.') }, required: ['id'] } },
  { name: 'station_offset', description: 'Station and offset along an alignment: stations to points (e.g. 21+37.38, 40.08 LT, for markup points at the plans\' callouts), or points to stations and offsets.', inputSchema: { type: 'object', properties: { ...docArg, alignment: str('The alignment\'s id or name.'), stations: { type: 'array', items: { type: 'object', properties: { station: str('"21+37.38"'), offset: { type: ['number', 'string'], description: 'Distance off the line in the page\'s units (feet or meters), e.g. 40.08 or "40.08 LT".' }, side: { type: 'string', enum: ['LT', 'RT'], description: 'Left or right looking up-station (default RT).' } }, required: ['station'] } }, points: { type: 'array', items: point, description: 'PDF points to get stations for.' } }, required: ['alignment'] } },
  { name: 'get_page_text', description: 'The text on a page (or in a region) with each piece\'s position [x, y, w, h] in PDF points. Scanned pages without text return nothing.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Page number, from 1.'), region: rect('Optional [x0, y0, x1, y1] to keep only text inside it.') }, required: ['page'] } },
  { name: 'find_text', description: 'Find text across pages (case-insensitive; whole words when whole_word is true, or a regular expression with regex). Returns each hit with its page and box. Good for counting tagged items like "LT01" or "FH".', inputSchema: { type: 'object', properties: { ...docArg, query: str('What to find.'), pages: { type: 'array', items: { type: 'integer' }, description: 'Only these pages (from 1). Default: all.' }, whole_word: bool('Match whole words only (default true).'), regex: bool('Treat query as a regular expression.'), limit: int('At most this many hits (default 500).') }, required: ['query'] } },
  { name: 'list_markups', description: 'The markups in a document: id, type, page, subject, measurement, points, text, color, layer. Filter by page, type or subject.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Only this page.'), type: str('Only this type (count, measure, area…).'), subject: str('Only markups whose subject contains this.'), points: bool('Include point lists (default true; long ones are shortened).') } } },
  { name: 'get_totals', description: 'Takeoff totals: quantities added up by subject and kind (length, area, volume, count), across the document, with units.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Only this page.') } } },
  { name: 'create_markups', description: 'Add markups (one undo step for all of them). Returns their ids and measurements.', inputSchema: { type: 'object', properties: { ...docArg, markups: { type: 'array', items: { type: 'object', properties: MARKUP_PROPS, required: ['type', 'page'] } } }, required: ['markups'] } },
  { name: 'update_markups', description: 'Change markups: subject, name, text, color, layer, points, rect, depth; add_points / remove_points on a count (each count point is a markup of its own: add_points makes new markers like it, remove_points deletes the nearest markers of that name on its page; delete_markups removes single markers); or move by [dx, dy] points. One undo step.', inputSchema: { type: 'object', properties: { ...docArg, changes: { type: 'array', items: { type: 'object', properties: { id: str('Markup id.'), subject: str(''), name: str(''), text: str(''), color: str(''), layer: str(''), depth: numb(''), pay_item: str('Bid item number; "" takes it off its item.'), pay_period: str('"YYYY-MM" installed; "" makes it takeoff only.'), pay_quantity: { type: ['number', 'string'], description: 'Markups that aren\'t measurements: quantity in the pay item\'s unit; "" takes it off.' }, confidence: numb('0–100; at or above the user\'s cutoff the markup counts again.'), reason: str('Why you\'re not sure.'), points: MARKUP_PROPS.points, rect: rect(''), add_points: { type: 'array', items: point, description: 'Count only: more points.' }, remove_points: { type: 'array', items: point, description: 'Count only: remove the points nearest these.' }, cutouts: MARKUP_PROPS.cutouts, move: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[dx, dy] in PDF points.' } }, required: ['id'] } } }, required: ['changes'] } },
  { name: 'list_pay_items', description: 'The contract\'s pay items (bid schedule): number, description, unit, unit price, contract quantity; with a drawing set showing one of its sheets, the set\'s (one list for the project), otherwise this PDF\'s.', inputSchema: { type: 'object', properties: { ...docArg } } },
  { name: 'set_pay_items', description: 'Enter or change the pay items (as the Pay items window does: a PDF\'s list is saved with the PDF, a set\'s with the set). mode "merge" (default) updates items with the same number (only the fields given) and adds the rest; "replace" makes items the whole list. remove takes items out by number.', inputSchema: { type: 'object', properties: { ...docArg, items: { type: 'array', items: PAY_ITEM }, mode: { type: 'string', enum: ['merge', 'replace'], description: 'merge (default) or replace.' }, remove: { type: 'array', items: { type: 'string' }, description: 'Item numbers to take out.' } } } },
  { name: 'get_pay_estimate', description: 'The pay estimate per pay item: contract quantity, takeoff quantity (every markup on the item), installed this period and to date, % of contract, and amounts. Flags takeoff or installed quantities over the contract quantity, markups measured in the wrong unit, and markups whose item number isn\'t in the list.', inputSchema: { type: 'object', properties: { ...docArg, period: str('Month "YYYY-MM" (default this month).'), scope: { type: 'string', enum: ['doc', 'set'], description: '"doc" (this PDF, default) or "set" (every sheet of the open drawing set).' } } } },
  { name: 'delete_markups', description: 'Delete markups by id (one undo step).', inputSchema: { type: 'object', properties: { ...docArg, ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] } },
  { name: 'symbol_search', description: 'Find every copy of a symbol (box one example of it) on this page, chosen pages or all pages, matching turned copies too. With count true (default) it adds a count marker on each, one count per page named after the symbol; otherwise it only returns where they are.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Page with the example, from 1.'), rect: rect('Box around one example symbol, PDF points.'), pages: { oneOf: [{ type: 'string', enum: ['this', 'all'] }, { type: 'array', items: { type: 'integer' } }], description: '"this" (default), "all", or page numbers.' }, name: str('What it is, e.g. "Fire hydrant".'), similarity: numb('How alike, 60–95 (default 80). Lower finds more, and more look-alikes.'), turned: bool('Also find copies turned 90/180/270° (default true).'), mirrored: bool('Also mirror images (default false).'), count: bool('Add count markers (default true).'), color: str('Marker color #rrggbb.') }, required: ['page', 'rect'] } },
  { name: 'set_scale', description: 'Give a page (or a region of it) a scale so lengths and areas measure in real units: e.g. "1\\" = 20\'", "1/4\\" = 1\'-0\\"", "1:500". Sets the page\'s scale, or adds a viewport for a region.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Page number, from 1.'), scale: str('The drawing scale.'), rect: rect('Optional region [x0, y0, x1, y1] for a viewport; without it, this sets the page\'s own scale.'), name: str('Viewport name (e.g. "Plan", "Profile").') }, required: ['page', 'scale'] } },
  { name: 'show', description: 'Show the user something: go to a page, zoom to a region, or select markups.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Page number, from 1.'), region: rect('Zoom to this [x0, y0, x1, y1].'), select: { type: 'array', items: { type: 'string' }, description: 'Markup ids to select.' } } } },
  { name: 'list_ai_review', description: 'The markups AI apps added: those waiting for the user\'s review (dashed, left out of totals until approved) and, with approved true, those the user approved (who and when). Only the user can approve or reject them.', inputSchema: { type: 'object', properties: { ...docArg, approved: bool('List the approved ones instead of the waiting ones.') } } },
  { name: 'compare_pages', description: 'Compare a page with the same sheet in another open document (e.g. the previous revision, opened with open_file): the spots that changed, each with its box (PDF points on this page) and the text there before and after, top to bottom. Assumes both sheets line up (same size and position); if most of the page shows as changed they don\'t, and the user can align them in the Compare panel. With clouds true it adds a revision cloud around each change.', inputSchema: { type: 'object', properties: { ...docArg, page: int('Page of this document, from 1.'), other_document: str('The other open document\'s id (list_documents): the older revision.'), other_page: int('Its page (default the same number).'), region: rect('Only changes inside [x0, y0, x1, y1].'), clouds: bool('Add a revision cloud around each change (default false).'), subject: str('Subject for the clouds (default "Revision").') }, required: ['page', 'other_document'] } },
  { name: 'list_comments', description: 'The review comments: markups with a status, an assignee, a due date, or (with all true) any words on them (text, a note, replies). Each with its sheet or page, subject, text, status, assignee, due date, author, date and replies. For drafting an RFI, a plan-check comment letter, a punch list or a summary of a review.', inputSchema: { type: 'object', properties: { ...docArg, scope: { type: 'string', enum: ['doc', 'set'], description: '"doc" (this PDF, default) or "set" (every current sheet of the open drawing set).' }, all: bool('Every markup with words on it, not just those with a status, assignee or due date (default true).'), open_only: bool('Leave out completed, accepted, rejected and cancelled ones.') } } },
  { name: 'get_spec_section', description: 'Read a section of a specification book or standard (a PDF open in PlanMark, e.g. the project specs, Caltrans Standard Specifications or a standard plan list): give the section number or heading as printed ("39-2.01", "Section 39", "32 12 16", "Asphalt Concrete") and get its text, from its heading to the next heading like it, with the pages it is on. Table-of-contents lines are skipped. Long sections come in parts (offset). Pass the spec PDF\'s document id (list_documents) when a drawing is the one showing.', inputSchema: { type: 'object', properties: { ...docArg, section: str('Section number or heading, as printed.'), from_page: int('Start looking at this page (default 1).'), match: int('Which match to read, from 1, when the section number appears more than once (other_matches lists them).'), offset: int('Characters to skip, for the next part of a long section.'), max_chars: int('At most this many characters (default 12000, at most 40000).') }, required: ['section'] } },
  { name: 'make_letter', description: 'Make a letter as a PDF and open it in a new PlanMark tab for the user to read, save or print: an RFI, plan check comment letter or punch list, from text you wrote (e.g. from list_comments). Nothing is sent anywhere.', inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['rfi', 'comments', 'punch'], description: 'rfi, comments (plan check comment letter) or punch (punch list).' }, project: str('Project name.'), to: str('Who it goes to (only if the user said).'), from: str('Who it is from (default the user\'s name in PlanMark).'), subject: str('Subject line.'), intro: str('Opening paragraph (a standard one if left out).'), closing: str('Closing paragraph (a standard one if left out).'), items: { type: 'array', items: { type: 'object', properties: { sheet: str('Sheet number or page.'), subject: str('Short title.'), text: str('The question or comment, in full.') }, required: ['text'] } } }, required: ['kind', 'items'] } },
  { name: 'list_sheets', description: 'The open drawing set\'s sheets (a project\'s sheet index across many PDFs): number, title, current revision and date, how many revisions, and its file and page.', inputSchema: { type: 'object', properties: {} } },
  { name: 'open_sheet', description: 'Open a sheet of the drawing set (its current revision) by sheet number, e.g. "C-104", in a tab of its own, and show it.', inputSchema: { type: 'object', properties: { number: str('Sheet number.') }, required: ['number'] } },
  { name: 'rotate_pages', description: 'Turn pages (the PDF itself, one undo step). Markups turn with them.', inputSchema: { type: 'object', properties: { ...docArg, pages: { oneOf: [{ type: 'string', enum: ['all'] }, { type: 'array', items: { type: 'integer' } }], description: 'Page numbers (from 1), or "all".' }, degrees: { type: 'integer', enum: [90, 180, 270, -90], description: 'Clockwise (-90: counterclockwise).' } }, required: ['pages', 'degrees'] } },
  { name: 'insert_blank_pages', description: 'Add blank pages (the size of the page before them), one undo step.', inputSchema: { type: 'object', properties: { ...docArg, after: int('Put them after this page (0: at the start; default the last page).'), count: int('How many (default 1, at most 50).') } } },
  { name: 'delete_pages', description: 'Delete pages and their markups (one undo step). The user is asked first.', inputSchema: { type: 'object', properties: { ...docArg, pages: { type: 'array', items: { type: 'integer' }, description: 'Page numbers, from 1.' } }, required: ['pages'] } },
  { name: 'save_document', description: 'Save the document to its file (only when the user asks).', inputSchema: { type: 'object', properties: { ...docArg } } },
];

const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));
const READ_ONLY = new Set(['get_spec_section', 'list_documents', 'get_document', 'view_page', 'get_page_text', 'find_text', 'list_markups', 'get_totals', 'list_pay_items', 'get_pay_estimate', 'get_vector_paths', 'station_offset', 'check_overlaps', 'list_ai_review', 'list_comments', 'list_sheets']);
const DESTRUCTIVE = new Set(['delete_markups', 'delete_pages']);
for (const t of TOOLS) t.annotations = { readOnlyHint: READ_ONLY.has(t.name), destructiveHint: DESTRUCTIVE.has(t.name), openWorldHint: false };

// One JSON-RPC message (a line) in, its answer (a line) out, or null for a notification.
// handlers: { [toolName]: async (args) => result } where result is any JSON value (sent as text),
// or { image: { data (base64), mimeType }, ...rest } for a picture, or throws an Error (a tool error).
// onInitialize(clientInfo): the AI app says who it is (Claude, Cursor…) when it connects.
export async function handleMessage(line, handlers, { version = '0', onActivity, onInitialize, inBatch = false } = {}) {
  let msg;
  // Only the line itself is parsed: a batch's members must already be objects (a string in a batch
  // isn't parsed again, so a batch can't hide more batches inside it).
  try { msg = typeof line === 'string' && !inBatch ? JSON.parse(line) : line; } catch { return reply(null, null, { code: -32700, message: 'Parse error' }); }
  if (inBatch && (!msg || typeof msg !== 'object' || Array.isArray(msg))) return reply(null, null, { code: -32600, message: 'Invalid request' });
  if (Array.isArray(msg)) { // a batch (older clients): one at a time, at most 50, each a plain object
    if (!msg.length || msg.length > 50 || msg.some((m) => !m || typeof m !== 'object' || Array.isArray(m))) return reply(null, null, { code: -32600, message: 'Invalid batch' });
    const out = [];
    for (const m of msg) { const r = await handleMessage(m, handlers, { version, onActivity, onInitialize, inBatch: true }); if (r) out.push(JSON.parse(r)); }
    return out.length ? JSON.stringify(out) : null;
  }
  const { id, method, params } = msg || {};
  const isNote = id === undefined || id === null;
  try {
    switch (method) {
      case 'initialize': {
        const want = params?.protocolVersion;
        try { onInitialize?.(params?.clientInfo || {}); } catch { /* only a label */ }
        return reply(id, { protocolVersion: PROTOCOL_VERSIONS.includes(want) ? want : PROTOCOL_VERSIONS[0], capabilities: { tools: { listChanged: true }, prompts: {} }, serverInfo: { name: 'planmark', title: 'PlanMark', version }, instructions: INSTRUCTIONS });
      }
      case 'ping': return reply(id, {});
      case 'tools/list': return reply(id, { tools: TOOLS });
      case 'resources/list': return reply(id, { resources: [] });
      case 'prompts/list': return reply(id, { prompts: PROMPTS.map(({ name, title, description, arguments: a }) => ({ name, title, description, arguments: a })) });
      case 'prompts/get': {
        const p = PROMPTS.find((x) => x.name === params?.name);
        if (!p) return reply(id, null, { code: -32602, message: `Unknown prompt: ${params?.name}` });
        return reply(id, { description: p.description, messages: [{ role: 'user', content: { type: 'text', text: p.text(params?.arguments || {}) } }] });
      }
      case 'tools/call': {
        const name = params?.name;
        if (!TOOL_NAMES.has(name) || !handlers[name]) return reply(id, null, { code: -32602, message: `Unknown tool: ${name}` });
        onActivity?.(name);
        try {
          const r = await handlers[name](params.arguments || {});
          const content = [];
          if (r && typeof r === 'object' && r.image) {
            const { image, ...rest } = r;
            content.push({ type: 'image', data: image.data, mimeType: image.mimeType || 'image/png' });
            content.push({ type: 'text', text: JSON.stringify(rest) });
          } else content.push({ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r) });
          return reply(id, { content, isError: false });
        } catch (err) {
          console.warn(`PlanMark AI tool ${name} failed:`, err);
          return reply(id, { content: [{ type: 'text', text: err?.message || String(err) }], isError: true });
        }
      }
      default:
        if (isNote) return null; // notifications/initialized, cancelled…
        return reply(id, null, { code: -32601, message: `Method not found: ${method}` });
    }
  } catch (err) {
    return isNote ? null : reply(id, null, { code: -32603, message: err?.message || String(err) });
  }
}

function reply(id, result, error) {
  if (id === undefined) return null;
  return JSON.stringify(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result });
}

// ---- connecting the AI apps: their settings files ----

// Claude desktop's claude_desktop_config.json, with PlanMark in (on) or out.
export function claudeConfig(text, command, args, on) {
  let cfg = {};
  if (text && text.trim()) cfg = JSON.parse(text); // a broken file is left alone (the caller says so)
  cfg.mcpServers ||= {};
  if (on) cfg.mcpServers.planmark = { command, args };
  else delete cfg.mcpServers.planmark;
  return `${JSON.stringify(cfg, null, 2)}\n`;
}
export const claudeHas = (text) => { try { return !!JSON.parse(text || '{}').mcpServers?.planmark; } catch { return false; } };

// An AI app's name for the user, from what it says when it connects (clientInfo.name).
export function clientName(info) {
  const n = String(info?.title || info?.name || '').trim();
  const l = n.toLowerCase();
  if (!l) return 'Your AI app';
  if (l.includes('claude')) return 'Claude';
  if (l.includes('cursor')) return 'Cursor';
  if (l.includes('gemini')) return 'Gemini';
  if (l.includes('codex') || l.includes('openai')) return 'Codex';
  if (l.includes('visual studio code') || l.includes('vscode') || l.includes('copilot')) return 'Copilot';
  return n.slice(0, 40);
}

// Other AI apps (MCP clients) the user sets up by pasting PlanMark's entry into their settings file:
// where it goes and what to paste. command/args start PlanMark's AI link (as for Claude).
export const OTHER_AI_APPS = [
  { id: 'cursor', name: 'Cursor', file: { mac: '~/.cursor/mcp.json', win: '%USERPROFILE%\\.cursor\\mcp.json' }, how: 'Add it to the file (or Cursor Settings › MCP › Add), then restart Cursor.' },
  { id: 'copilot', name: 'GitHub Copilot (VS Code)', file: { mac: '~/.copilot/mcp-config.json', win: '%USERPROFILE%\\.copilot\\mcp-config.json' }, how: 'Add it to the file (or in VS Code: Chat: Open Customizations › MCP Servers › Add Server › Global), then use Copilot Chat in Agent mode.' },
  { id: 'gemini', name: 'Gemini CLI', file: { mac: '~/.gemini/settings.json', win: '%USERPROFILE%\\.gemini\\settings.json' }, how: 'Add it to the file, then start gemini again (/mcp lists PlanMark). The Gemini website can\'t reach PlanMark.' },
  { id: 'codex', name: 'Codex (OpenAI)', file: { mac: '~/.codex/config.toml', win: '%USERPROFILE%\\.codex\\config.toml' }, how: 'Add it to the file, then start Codex again.' },
];
// The text to paste for one of OTHER_AI_APPS: only PlanMark's entry (merged into what's there by hand).
export function otherAiSetup(id, command, args) {
  if (id === 'codex') {
    const q = (x) => `"${String(x).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    return `[mcp_servers.planmark]\ncommand = ${q(command)}\nargs = [${args.map(q).join(', ')}]\n`;
  }
  const entry = { command, args };
  if (id === 'copilot') return `${JSON.stringify({ mcpServers: { planmark: { type: 'stdio', ...entry, tools: ['*'] } } }, null, 2)}\n`;
  return `${JSON.stringify({ mcpServers: { planmark: entry } }, null, 2)}\n`;
}

// Ready-made requests the AI app offers (in Claude: the + menu › PlanMark): what changed between
// revisions, a letter from the review comments, and a check of a sheet against the specs.
const arg = (a, k) => String(a?.[k] ?? '').trim();
export const PROMPTS = [
  {
    name: 'what_changed', title: 'What changed?', description: 'A plain list of what changed between the drawing open in PlanMark and its previous revision, sheet by sheet, for a transmittal or revision log.',
    arguments: [{ name: 'previous', description: 'The previous revision: a PDF already open in PlanMark, or its full path (optional: you\'ll be asked).', required: false }, { name: 'clouds', description: '"yes" to cloud each change on the drawing.', required: false }],
    text: (a) => `In PlanMark, compare the drawing that's showing with its previous revision${arg(a, 'previous') ? ` (${arg(a, 'previous')})` : ''}. Use list_documents to find both (open the previous one with open_file if it isn't open${arg(a, 'previous') ? '' : '; ask me which file if it isn\'t clear'}), then compare_pages for each sheet (get_document gives the sheet labels). Look at doubtful changes with view_page. Then write a short, plain list of what changed on each sheet, the way a transmittal or revision log would say it ("C-104: water main upsized from 8" to 12" between STA 12+00 and 15+50"), leaving out changes that are only title-block dates or revision numbers. ${/^y/i.test(arg(a, 'clouds')) ? 'Cloud each real change (compare_pages with clouds, or create_markups type cloud) with a short note.' : 'Don\'t add markups unless I ask.'}`,
  },
  {
    name: 'draft_letter', title: 'Draft an RFI or comment letter', description: 'An RFI, plan check comment letter or punch list written from the review comments in PlanMark, made as a PDF you can save.',
    arguments: [{ name: 'kind', description: 'RFI, comment letter or punch list (default RFI).', required: false }, { name: 'which', description: 'Which comments, e.g. "open ones on the C sheets" (default all open ones).', required: false }],
    text: (a) => { const k = /punch/i.test(arg(a, 'kind')) ? 'punch' : /comment|plan ?check/i.test(arg(a, 'kind')) ? 'comments' : 'rfi'; return `Draft a ${{ rfi: 'Request for Information (RFI)', comments: 'plan check comment letter', punch: 'punch list' }[k]} from my review comments in PlanMark: list_comments (scope "set" if a drawing set is open, otherwise this PDF; open_only true) for ${arg(a, 'which') || 'the open comments'}. Look at a comment's spot with view_page when its text alone isn't clear. Write each item as a clear, complete, professional ${k === 'rfi' ? 'question' : k === 'comments' ? 'comment that says what to change' : 'item that says what to fix and where'}, with its sheet number; combine duplicates. Show me the draft first. When I say it's good, make it with make_letter (kind "${k}") so I can save or print the PDF.`; },
  },
  {
    name: 'check_specs', title: 'Check a sheet against the specs', description: 'Compares what the sheet showing in PlanMark says (notes, sections, details) with the project specs or standard plans open in PlanMark, and clouds each conflict.',
    arguments: [{ name: 'topic', description: 'What to check, e.g. "pavement section", "curb ramps", "water main bedding" (default everything on the sheet).', required: false }, { name: 'specs', description: 'Which open PDF holds the specs or standards (default: you\'ll find it).', required: false }],
    text: (a) => `Check the sheet showing in PlanMark against the specifications${arg(a, 'specs') ? ` (${arg(a, 'specs')})` : ' and standard plans open in PlanMark (list_documents; ask me if none is open)'}${arg(a, 'topic') ? `, for ${arg(a, 'topic')}` : ''}. Use list_documents to find the spec PDF and pass its document id to every get_spec_section and find_text call; pass the drawing's document id to get_page_text, view_page and create_markups (the drawing may stay the one showing). Read the sheet with get_page_text and view_page (zoom into notes, typical sections and details). For each item, find the governing section with get_spec_section (or find_text in the spec PDF) and compare: materials, thicknesses, dimensions, slopes, compaction, standard plan numbers, and references to sections that don't exist. For each real conflict, add a cloud on the sheet around the spot (create_markups type cloud, with text saying what the sheet says, what the spec says, and the section number; confidence and reason when you're not sure). Then give me a short list of the conflicts and anything you couldn't check. Don't flag things the specs leave to the engineer.`,
  },
];
