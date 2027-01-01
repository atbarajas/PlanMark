// What's new: shown once, the first time a version with notes starts (Help › What's New shows it again).
// Add a version's notes here before releasing it. A version with no entry shows nothing.
// Plain words, written for the people using PlanMark, not for programmers.

export const WHATS_NEW = {
  '2027.01.01': {
    title: 'PlanMark 2027.01.01',
    intro: 'Plan changes priced for a change order, RFIs and submittals pinned on the sheets, an as-built closeout for a drawing set, and legends and volumes that total right in Bluebeam.',
    groups: [
      { head: 'Plan changes', short: 'price what a new revision added or took out.', items: [
        'Review › Plan change compares the quantities before and after a new revision, prices them at the bid prices, and exports a PDF for the change order.',
        'The quantities before are kept by themselves when a new sheet goes in with Slip Sheet or a set\'s Add drawings.',
        'It points out bid items that have changed a lot, against the limit you type for the contract.',
      ] },
      { head: 'RFIs & submittals', short: 'one list, pinned on the sheets it touches.', items: [
        'Review › RFIs & submittals keeps a project\'s RFIs, submittals and change orders, with a pin on every sheet each one touches. Change its status once and every pin follows.',
        'Bring in a log from Excel again and again, and send the list out as Excel or PDF. Pins move to new revisions.',
      ] },
      { head: 'As-built closeout', short: 'stamp a whole set, and see what each sheet still needs.', items: [
        'In the Sets panel, ⋯ › As-built closeout stamps every current sheet and lists the ones with something missing, such as an open issue.',
      ] },
      { head: 'Takeoffs', short: 'trace once for several items, with more checks on scales.', items: [
        'Right-click a measurement › Use for Other Items… makes areas, lengths and volumes from one traced line, each with its own pay item.',
        'Fixed: totals counted a sheet twice after Slip Sheet kept the old one behind the new one.',
        'Fixed: measurements changed when a new sheet was another paper size. The scale now changes with the drawing.',
        'Fixed: a scale picked on a PDF with its own page units could measure wrong. Check Takeoff lists older scales to look at, and exports ask first.',
        'Fixed: when a PDF had the same markup twice, the Excel link counted only one.',
      ] },
      { head: 'Bluebeam', short: 'live legends keep their rows, and volumes total right.', items: [
        'Fixed: some PlanMark legends lost their rows when the PDF was opened in Bluebeam, and volumes there could total far too high. Open an older PDF here and save it again to put them right.',
      ] },
      { head: 'Snapshots', short: 'sharp when you zoom in.', items: [
        'Snapshots with hatching or slanted sides stay a sharp drawing instead of turning into a picture.',
      ] },
      { head: 'Signed and protected PDFs', short: 'saving keeps to what they allow.', items: [
        'Fixed: filling in the form of a PDF certified for that could make its certification invalid. Markups a PDF doesn\'t allow changing are now left exactly as they were.',
        'If a PDF\'s password allows page changes only, they can be saved without the permissions password.',
        'Fixed: the Signatures panel could still show the last PDF\'s signatures.',
      ] },
      { head: 'Ribbon', short: 'tidier, with the main tools large.', items: [
        'Small buttons stack in threes and the main tools are large, on every tab. In Review, one Markups List button opens and closes the list.',
      ] },
      { head: 'Printing', short: 'a drawing set can print to scale.', items: [
        'Print set has a size choice: fit to paper, shrink oversized sheets only, or actual size.',
        'Fixed: PDFs with their own page units print at their real size.',
        'A PDF made with Print, and a flattened or markup-free copy, now leaves out PlanMark\'s own lists, such as pay items and RFIs, and attached photos. Markups flattened earlier can\'t be unflattened in it.',
      ] },
      { head: 'Steadier', short: 'a page that stops drawing starts again.', items: [
        'Fixed: when the part that draws pages froze or quit, pages could stay blank or keep waiting.',
        'Fixed: markups from other apps could move to another layer with the same name.',
      ] },
    ],
  },
  '2026.12.25': {
    title: 'PlanMark 2026.12.25',
    intro: 'Printed sets keep their signatures and form fields, signed PDFs are protected when you print into them, and hidden layers stay hidden.',
    groups: [
      { head: 'Printing', short: 'signatures and form fields print with a drawing set.', items: [
        'Fixed: Print set could leave out signatures, form fields and other apps\' markups. They\'re now drawn into the sheets, on Mac and Windows.',
        'Printing into an existing PDF no longer adds pages to a signed one, which broke its signature. Replacing a signed PDF\'s pages tells you first that the signature goes.',
        'The print preview shows pictures you\'ve placed.',
      ] },
      { head: 'Layers', short: 'what\'s hidden in the PDF stays hidden.', items: [
        'Fixed: when pages were combined or printed into another PDF, a layer could be switched on or off by another layer with the same name.',
        'Layers in one PDF that share a name each stay on or off as the PDF has them, until you switch that name in the Layers panel.',
        'Fixed: on Windows, some hidden layers meant only for design work still showed and printed.',
      ] },
      { head: 'Placed pictures', short: 'in the markup summary and for AI apps too.', items: [
        'Fixed: PNG and JPG pictures placed on a sheet were missing from the markup summary\'s snapshots and from the page picture that connected AI apps see.',
      ] },
      { head: 'Menus', short: 'rows that open another menu can be read.', items: [
        'Fixed: in the light look, a menu row with a second menu turned white on pale gray when you pointed at it.',
      ] },
    ],
  },
  '2026.12.24': {
    title: 'PlanMark 2026.12.24',
    intro: 'Redact now also removes copies of redacted content that don\'t show on the page. If you\'ve redacted PDFs with an older version, redact them again from the originals.',
    groups: [
      { head: 'Redaction', short: 'hidden copies go too. Redo older redactions from the originals.', items: [
        'Fixed: a redacted PDF could keep a copy of what was under the box, such as text or a picture also used in a snapshot, on another page or out of sight. PDFs you redacted with an older version may still hold some: redact them again from the original before you send them.',
        'If the same drawing shows in full on another page, it stays there, and the message names the page so you can mark it too.',
        'PlanMark now draws each redacted page before and after. If anything is left under a box, or the drawing outside the boxes would change, nothing is redacted and it tells you why. Big drawing sets can take a minute or more.',
        'Thick lines, shading and hatches are cut cleanly at the box\'s edge.',
      ] },
      { head: 'Digital signatures', short: 'visible ones now show on the page.', items: [
        'Fixed: a visible digital signature was saved but didn\'t show on the page in PlanMark. Buttons and read-only form fields were missing the same way.',
      ] },
      { head: 'Live sessions', short: 'steadier when Microsoft asks PlanMark to slow down.', items: [
        'If OneDrive refuses requests for a while, the session waits as long as asked, says so, and carries on. You can cancel ending a session while it waits.',
      ] },
      { head: 'Changed outside PlanMark', short: 'no more false alarms after your own save.', items: [
        'Fixed: your own save could be called someone else\'s change. Reload also asks first if you\'ve done something since.',
      ] },
    ],
  },
  '2026.12.23': {
    title: 'PlanMark 2026.12.23',
    intro: 'Two PDFs side by side or one above the other from the bottom bar, a safety check in Redact, recovery copies you can count on, and Pay Item columns that show in Bluebeam.',
    groups: [
      { head: 'Split view', short: 'new buttons in the bottom bar, and one PDF above the other.', items: [
        'The bar under the drawing has buttons for one view, side by side, top and bottom, and Sync. In a narrow window they step aside. Split View is still at the top.',
        'Sync goes by the sheet and the spot on it, so it lines up a half-size set with the full-size one, and sheets that are turned.',
        'Changing the split keeps a line, measurement or count you haven\'t finished.',
        'Fixed: with two PDFs open, some things done in one could reach the other, such as the scale list, Delete with several markups selected, Save and signing.',
      ] },
      { head: 'Redaction', short: 'checks that nothing outside your boxes moved.', items: [
        'Before a redacted PDF is made, PlanMark checks every letter it can read outside the boxes. If one would move or go, nothing is redacted and it tells you which page.',
        'The Apply redactions window names words that a box\'s edge would cut in two.',
        'Fixed: text inside deeply nested stamps, or hidden by a stamp\'s own edge, could stay in the file under the black box. If you redacted a PDF that has flattened stamps or snapshots with an older version, redact it again from the original.',
      ] },
      { head: 'Recovering unsaved work', short: 'copies are made in time, for every open PDF.', items: [
        'Recovery copies are now made even while you work without a pause, and for every PDF you\'ve changed, not only the one in front.',
        '\u201cRecover unsaved work?\u201d lists each copy with its name, time and place, and says so if one couldn\'t be brought back. Its copy is kept.',
        'A PDF that doesn\'t open, such as after a cancelled password, no longer covers the drawing you had open.',
      ] },
      { head: 'Pay items in Bluebeam', short: 'the columns now show there.', items: [
        'Fixed: the Pay Item column and your custom columns didn\'t show in Bluebeam\'s Markups List. Save a PDF again in this version to put its columns right.',
        'Fixed: saving a sheet while its drawing set was closed shortened Bluebeam\'s Pay Item list to the items used in that PDF.',
      ] },
      { head: 'Drawing sets', short: 'every old revision is stamped SUPERSEDED.', items: [
        'Add several revisions of a sheet at once, or an older one later, and only the latest stays unstamped.',
        'For sets you already have: Sets panel \u203a \u22ef \u203a Stamp old revisions \u201cSUPERSEDED\u201d\u2026 stamps the old ones that were missed.',
      ] },
      { head: 'Working with others', short: 'a coworker\'s newer version is harder to replace by accident.', items: [
        'Signing and time stamping check for a newer version again just before they write, as Save does, and ask you first.',
        'Warnings about replacing or deleting work no longer open with the red button ready to press.',
      ] },
      { head: 'Drawing tools', short: 'no longer stuck after you switch windows.', items: [
        'Fixed: letting go of Space in another window could leave the drawing tools only moving the page.',
      ] },
      { head: 'If your Mac asks for your password', short: 'choose Always Allow.', items: [
        'If you\'ve signed in to Microsoft in PlanMark, macOS may ask again after this update. Check that the box names PlanMark (it asks about \u201cPlanMark Microsoft sign-in\u201d), type your Mac password and choose Always Allow.',
      ] },
    ],
  },
  '2026.12.22': {
    title: 'PlanMark 2026.12.22',
    intro: 'Redaction marks just where you drag and clears hidden information too, and live sessions keep track of changes that haven\'t been sent. If you use live sessions, everyone in the session should update.',
    groups: [
      { head: 'Redaction', short: 'marks where you drag, and clears hidden information too.', items: [
        'Drag along text to mark it. Any other drag marks the box you dragged, instead of words elsewhere on the sheet.',
        'Also remove hidden information, in the Apply redactions window, clears the whole PDF\'s properties, bookmarks and attached files, which could repeat what you redacted. It\'s ticked to start with. Untick it to keep the bookmarks.',
        'Save as a new file, also ticked, suggests a name such as Plan_Redacted.pdf, so your original stays as it is.',
        'Only markups a box really touches are deleted, not a long line that just passes nearby. PlanMark says how many, and points out ones left in place that may repeat what you redacted.',
      ] },
      { head: 'Live sessions (still a trial)', short: 'everyone in a session should update to this version.', items: [
        'Live sessions are still being tried out, so keep a copy of anything important. Everyone in a session should have this version: older ones don\'t have these new checks.',
        'Changes and pictures that weren\'t sent are remembered on your computer, and go to everyone when you join the session again, once the PDF is saved.',
        'If the end of a session can\'t be sent, the host can stay in it, or end it and let PlanMark keep trying to tell the others.',
        'Carry on hosting is offered only on the computer the session is hosted from, so there\'s one host at a time.',
        'If the pages or the drawing changed in your copy, PlanMark won\'t join with it, or asks you first, so markups don\'t land in the wrong place.',
        'Undo works properly after you join a session again.',
      ] },
      { head: 'Modify tools', short: 'the one you\'re using stays lit.', items: [
        'Trim, Extend, Offset, Mirror and the other Modify tools that work by clicking stay lit in the toolbar while you use them. Picking another tool ends them.',
      ] },
      { head: 'Bookmarks', short: 'the panel fills in when a PDF opens.', items: [
        'Fixed: the Bookmarks panel could say \u201cNo bookmarks\u201d after you opened a PDF that has them.',
        'Fixed: when several PDFs opened together, one could be missing its bookmarks and page labels.',
      ] },
      { head: 'If your Mac asks for your password', short: 'choose Always Allow.', items: [
        'If you\'ve signed in to Microsoft in PlanMark, macOS may ask again after this update. Check that the box names PlanMark (it asks about \u201cPlanMark Microsoft sign-in\u201d), type your Mac password and choose Always Allow.',
      ] },
    ],
  },
  '2026.12.21': {
    title: 'PlanMark 2026.12.21',
    intro: 'Big PDFs no longer make PlanMark stand still while you draw, and live sessions pick up again when the host comes back.',
    groups: [
      { head: 'Speed', short: 'no more stops while you draw on big PDFs.', items: [
        'PlanMark makes a recovery copy a few seconds after you change something. On big, busy PDFs everything stood still while it did. Now it\'s made a little at a time in the background, so you can keep drawing.',
      ] },
      { head: 'Live sessions', short: 'a host who comes back can carry on right away.', items: [
        'If the host closes PlanMark during a session and opens the PDF again, they\'re offered Carry on hosting at once.',
        'If OneDrive doesn\'t answer while the host is ending the session, and the host stays in it, the others are no longer sent out.',
        'If the host goes offline while ending the session, or decides to stay in it, everyone else is told.',
        'Shortcut keys go to the drawing: pressing R picks the rectangle instead of typing an r in the session chat. Click the chat box to type in it.',
      ] },
      { head: 'If your Mac asks for your password', short: 'choose Always Allow.', items: [
        'If you\'ve signed in to Microsoft in PlanMark, macOS may ask again after this update. Check that the box names PlanMark (it asks about \u201cPlanMark Microsoft sign-in\u201d), type your Mac password and choose Always Allow.',
      ] },
    ],
  },
  '2026.12.20': {
    title: 'PlanMark 2026.12.20',
    intro: 'Text boxes keep their shape and place in Bluebeam and Foxit, live sessions keep going when OneDrive is slow, and PlanMark no longer freezes when a Mac asks for your password.',
    groups: [
      { head: 'Microsoft sign-in on a Mac', short: 'what to do if macOS asks for your password.', items: [
        'If you\'ve signed in to Microsoft in PlanMark, macOS may ask for your Mac password after this update. Check that the box names PlanMark (it asks about \u201cPlanMark Microsoft sign-in\u201d), type your Mac password and choose Always Allow.',
        'Fixed: PlanMark froze until that box was answered, even when it was hidden behind a window. Now you can keep working, and a hint tells you to look for it.',
      ] },
      { head: 'Bluebeam and Foxit', short: 'text boxes keep their shape and place.', items: [
        'Text boxes and callouts in PlanMark\'s own shapes, such as a diamond, octagon or detail bubble, keep their shape when they\'re moved or edited in Bluebeam or Foxit. There, each one is a group; in PlanMark it\'s still one text box.',
        'Text boxes, callouts and Cloud+ notes with their words in the middle or at the bottom no longer drop down the page when they\'re moved or edited in Foxit. Foxit may show the words at the top after a move; PlanMark puts them back in place.',
        'For PDFs you already have, open and save them in this version first.',
      ] },
      { head: 'Live sessions', short: 'one slow moment no longer holds everyone up.', items: [
        'If one of your changes is slow to send, the others\' changes keep coming in. Yours are kept and sent as soon as they can be.',
        'The Session panel says what\'s wrong and what to do: sign in again, check your internet connection, or wait because OneDrive is busy.',
        'Someone who goes quiet stays in the list, marked with when they were last heard from. You\'re told if it\'s the host.',
        'While the host is ending the session, everyone else\'s markups wait a moment, so last-second changes don\'t miss the saved PDF. Keep working lets you carry on anyway.',
      ] },
    ],
  },
  '2026.12.19': {
    title: 'PlanMark 2026.12.19',
    intro: 'PlanMark is open source, markups come through Bluebeam and Foxit looking the same, moving a markup snaps, and live sessions keep everyone\'s work.',
    groups: [
      { head: 'Open source', short: 'the code is free for anyone to read, use and improve.', items: [
        'PlanMark\'s code is on GitHub, under the GPL-3.0 license. Updates reach you the same way as before.',
        'Help \u203a Report a Bug and Suggest a Feature now go to PlanMark\'s own page on GitHub, where anyone can read them. Leave out anything private.',
      ] },
      { head: 'Drawing', short: 'snap while you drag, fill past openings, and draw another like this one.', items: [
        'Drag a markup and its nearest corner, end, middle or center snaps to the drawing and to other markups. Hold \u2318 (Ctrl on Windows) to move freely, or turn it off in Snap settings. Text, callouts, notes and flags always move freely.',
        'Fill area can close openings such as a doorway or driveway: type a width in Close gaps up to. A space narrower than that width counts as closed too.',
        'Fill area works on scanned sheets. Check the edges after filling.',
        'Create Similar: right-click a markup to draw another with the same look, subject, layer and pay item.',
        'Shift+Space steps through markups stacked under the pointer.',
      ] },
      { head: 'Bluebeam', short: 'markups look the same in both, and more kinds can be edited.', items: [
        'Bluebeam\'s highlights, dot hatches, typed dimensions, and circle, triangle and hexagon text boxes can now be edited in PlanMark.',
        'Text boxes, callouts, clouds and measurements stay as they are when Bluebeam draws them again.',
        'PlanMark\'s measurements and line ends are drawn the way Bluebeam draws them: the words sit in the line, with no white box behind them.',
        'Colors, see-through levels, dashes, arrows and note icons changed in Bluebeam show in PlanMark.',
        'Groups, Cloud+ and counts are listed in the PDF the way Bluebeam lists them. Saving an older PlanMark file updates it too.',
      ] },
      { head: 'Live sessions', short: 'pictures reach everyone, and last changes aren\'t lost.', items: [
        'Picture stamps, Snapshots and field photos now reach everyone in a live session or Project, and are in the host\'s saved PDF (up to 60 MB each).',
        'Ending a live session waits up to a minute for everyone\'s last changes, and names anyone it can\'t confirm.',
        'If a change of yours isn\'t in the saved PDF, PlanMark tells you, and you still have it to save.',
        'Everyone in the session needs this version to send and see pictures.',
      ] },
      { head: 'Foxit', short: 'markups moved or changed in Foxit come back right.', items: [
        'Fixed: rectangles and ellipses moved in Foxit came back a little smaller each time.',
        'Turned shapes keep their turn, arcs keep their curve, and notes keep their leaders after a move in Foxit.',
      ] },
    ],
  },
  '2026.12.18': {
    title: 'PlanMark 2026.12.18',
    intro: 'Faster long sets, closer Bluebeam round trips, dashed callouts, and a sharper new page viewer.',
    groups: [
      { head: 'Speed', short: 'long sets scroll and zoom faster.', items: [
        'Long sets (hundreds of pages or more) zoom and scroll faster: sheets far from view are set aside until they come near.',
      ] },
      { head: 'Bluebeam', short: 'measurements, counts and clouds keep their look both ways.', items: [
        'Bluebeam Revu measurements keep their arrowheads, counts keep their marker shape, and clouds stay clouds after a save in PlanMark.',
        'Bluebeam\'s markups keep their own identity, so Revu sees an edited markup as the same one, not a new one.',
        'Fixed: a Bluebeam text box could come back shorter, and a Cloud+ note could gain an empty box.',
      ] },
      { head: 'Callouts', short: 'dashed boxes, and a circle at the leader\'s tip.', items: [
        'Callouts and text boxes have a Line style, so their box can be dashed.',
        'A leader can end in a circle.',
      ] },
      { head: 'Snapshot', short: 'keeps only the area you picked.', items: [
        'A snapshot holds only the area you picked: the rest of the sheet is removed from it.',
      ] },
      { head: 'New page viewer (test)', short: 'smoother on busy sheets, sharper once a zoom stops.', items: [
        'Zooming stays smooth on sheets with a great many markups.',
        'Heavy sheets are drawn fully sharp a moment after a zoom stops.',
        'Still off unless you turn it on in Preferences › Mouse & zoom.',
      ] },
    ],
  },
  '2026.12.17': {
    title: 'PlanMark 2026.12.17',
    intro: 'Sharper snapshots right away, and hatch patterns of your own.',
    groups: [
      { head: 'Snapshot', short: 'sharp at once, and ready for other apps straight away.', items: [
        'Fixed: a big snapshot taken zoomed out pasted blurry for a few seconds. It is now sharp as soon as it is pasted.',
        'Fixed: pasting a snapshot into another app straight away could paste the snapshot before it. Other apps now get the new one at once.',
      ] },
      { head: 'Hatch patterns', short: 'make your own, and bring in Bluebeam Revu hatches.', items: [
        'Make hatch patterns of your own, and import or export Bluebeam Revu .bhx hatch files.',
        'Hatches saved by PlanMark show as hatches in Bluebeam, and Bluebeam\'s hatches open right in PlanMark.',
      ] },
    ],
  },
  '2026.12.16': {
    title: 'PlanMark 2026.12.16',
    intro: 'A new page viewer to try, numbered shapes, Unflatten with Bluebeam, and pay items kept with their own PDF.',
    groups: [
      { head: 'New page viewer (test)', short: 'try smoother zooming with no white flashes.', items: [
        'Turn it on in Preferences \u203a Mouse & zoom \u203a New page viewer (test). It is off unless you turn it on.',
        'Pages keep their picture on screen until the new one is ready, so they no longer flash white.',
        'Sharp parts of a sheet are kept, so zooming back to a spot shows it at once.',
        'Zooming stays smooth on sheets with many markups: they are redrawn once you stop.',
      ] },
      { head: 'Numbered shapes', short: 'shapes that number themselves, like Revu sequences.', items: [
        'Shapes can carry a running number that counts up as you place them, as Bluebeam Revu sequences do.',
      ] },
      { head: 'Unflatten', short: 'bring flattened markups back, in PlanMark and Bluebeam.', items: [
        'Markups flattened in PlanMark can be unflattened in Bluebeam, and Bluebeam\'s flattened markups can be unflattened in PlanMark.',
      ] },
      { head: 'Pay items', short: 'each PDF keeps its own pay items.', items: [
        'Fixed: switching between open PDFs could show or save another PDF\'s pay items, estimate or assemblies. Each tab now keeps its own.',
      ] },
    ],
  },
  '2026.12.15': {
    title: 'PlanMark 2026.12.15',
    intro: 'Pick a font for your text boxes, and build legends from whole Subjects.',
    groups: [
      { head: 'Fonts', short: 'choose the font for text boxes and callouts.', items: [
        'Text boxes, callouts, Cloud Callouts and typewriter text have a Font choice: Helvetica, Times, Courier, or any font installed on your computer.',
        'Find it on the Style bar, in Details \u203a Look, and on the small bar while you type. Set as default and Format painter carry it too.',
        'Helvetica, Times and Courier look the same in Bluebeam, Foxit and any viewer. Installed fonts are saved inside the PDF so the text looks right anywhere.',
        'Fixed: installed fonts in headers, footers and Edit Text could save with wrong or missing letters.',
      ] },
      { head: 'Legends', short: 'pick whole Subjects instead of single markups.', items: [
        'The Legend tool opens a Build Legend window: tick the Subjects to list, choose this page or every page, then click where it goes.',
        'Every markup with a ticked Subject counts, new ones too.',
        'Right-click a markup \u203a Legends \u203a Add to Legend or Remove from Legend adds or removes its whole Subject.',
        'Legends set up the old way keep working, with a button to switch to Subjects.',
      ] },
    ],
  },
  '2026.12.14': {
    title: 'PlanMark 2026.12.14',
    intro: 'Bates numbers, legends that paste into Excel, safer pay data and quicker Snapshot pastes.',
    groups: [
      { head: 'Bates numbers', short: 'one running number across a set of files.', items: [
        'Page › Bates Numbering… (or Header & footer) adds a number like ABC000001 to every page, with your own prefix, start number, digits and spot.',
        'Continue from the last file picks up where the last one ended. Batch folder numbers a whole folder in order and saves a list of each file\u2019s range.',
        'The number is written into the page, so it shows the same in Bluebeam, Foxit and any viewer.',
      ] },
      { head: 'Legends', short: 'Copy as table pastes real numbers into Excel, plus a Unit cost column.', items: [
        'Quantities and money paste as numbers Excel can add up, with units in their own columns.',
        'New Unit cost column shows each pay item\u2019s unit price, like $4,000.00 / EA, in legends and the Markups List.',
      ] },
      { head: 'Pay estimates', short: 'pay data can\u2019t quietly go missing.', items: [
        'A blank Pay Item cell from another app or an older version no longer clears a markup\u2019s pay item.',
        'PlanMark keeps a copy of each file\u2019s pay data. The Kept copies… button in Pay Items lets you see it and put it back.',
        'Saves check the pay data made it into the file, and ask first before anything would empty it.',
      ] },
      { head: 'Snapshot', short: 'a pasted snapshot shows at once.', items: [
        'No more empty dashed box after pasting, and the picture for other apps is ready even if you switch away right after.',
      ] },
    ],
  },
  '2026.12.13': {
    title: 'PlanMark 2026.12.13',
    intro: 'Simpler legends, a Library like Bluebeam\u2019s Tool Chest, and PDF/A copies.',
    groups: [
      { head: 'Legends', short: 'easier to set up, count every layer, and add up pay amounts.', items: [
        'Right-click a markup › Add to Legend to put it in the legend on that sheet (or place a new one).',
        'Right-click a markup › Select All with the same Subject, on this page or every page.',
        'A legend now counts markups on every layer unless you pick one in Properties › Counts layer.',
        'Pay amounts add up, with a total.',
        'A legend that lists your own symbols stays right in Bluebeam.',
      ] },
      { head: 'Library', short: 'add and manage tools the way Bluebeam\u2019s Tool Chest does.', items: [
        'The Tool Library is now just the Library. Right-click a markup › Add to Library to put it straight into a set, or drag a markup onto a set.',
        'Right-click a tool to update it, duplicate it, move or copy it to another set.',
        'Export a set as a Bluebeam tool set (.btx). Your own drawings show in the Symbols sections.',
      ] },
      { head: 'Groups', short: 'a group selects as one box with one set of grips.', items: [
        'Drag a corner to size the whole group, a side to stretch it, or the orange knob to turn it.',
      ] },
      { head: 'Callouts', short: 'turn off the box border and keep the leader.', items: [
        'Untick Box border in the Style bar for callouts, Cloud Callouts and text boxes. The arrow and clouds keep their line, and it looks the same in Bluebeam and Foxit.',
      ] },
      { head: 'Save As', short: 'PDF/A archive copies for records.', items: [
        'File › Save As › PDF/A archive copy saves a copy for agency records, with markups drawn in and fonts included so it prints the same years from now.',
      ] },
      { head: 'Fixes', short: 'start screen, What\u2019s New and the Mac Tools menu.', items: [
        'The start screen\u2019s recent files now match the Recent Files panel.',
        'What\u2019s New has the usual window buttons, and minimizes to a button at the bottom left.',
        'On the Mac, the Tools menu shows its Markup, Measure, Content, Forms and Review submenus again.',
      ] },
    ],
  },
  '2026.12.12': {
    title: 'PlanMark 2026.12.12',
    intro: 'Make your own symbols.',
    groups: [
      { head: 'Tool Library', short: 'save several markups as one symbol of your own.', items: [
        'Select several markups (lines, polylines, shapes, clouds, text, symbols), right-click › Add to Tool Library as One Symbol… They become one symbol: click the tool, then the drawing, to place it. It moves, sizes and turns as one and counts as one in legends.',
        'In Bluebeam a symbol opens as a group: it moves as one, Alt-click picks a piece, and Ungroup takes it apart. Changes made there come back into PlanMark.',
        'Right-click a symbol › Explode into Markups to work on its pieces again.',
        'Right-click a saved tool to switch between placing a copy and drawing with its style, rename it or remove it. A shape you save now places a copy unless it’s a measurement.',
      ] },
    ],
  },
  '2026.12.11': {
    title: 'PlanMark 2026.12.11',
    intro: 'Legends show the real symbol.',
    groups: [
      { head: 'Legends', short: 'show stamps, symbols and count markers as themselves.', items: [
        'A legend’s Symbol column now shows a small copy of each stamp, Tool Library symbol, true-scale symbol, count marker, note and flag, instead of just its color. Lines, boxes and clouds keep their line sample.',
      ] },
    ],
  },
  '2026.12.10': {
    title: 'PlanMark 2026.12.10',
    intro: 'Symbols count too.',
    groups: [
      { head: 'Symbols count', short: 'in the Markups List.', items: [
        'Each Tool Library symbol (your own ones too) counts as 1 in the Markups List’s Count column, its subtotals and the CSV, like stamps. Parking stalls still count as stalls.',
      ] },
    ],
  },
  '2026.12.09': {
    title: 'PlanMark 2026.12.09',
    intro: 'Pay items on any markup, stamps that count, and count markers that show just their numbers.',
    groups: [
      { head: 'Pay items on any markup', short: 'clouds, stamps, text and more.', items: [
        'Any markup can now be put on a pay item, not just lengths, areas, volumes and counts. A cloud, stamp, text box or line counts as 1 of an EA or LS item, or type its quantity in Details for items paid in SY, LF and the like.',
        'The pay estimate and pay amounts include them, and the Markups List has a Pay quantity column.',
        'Bluebeam shows the pay item in a Pay Item column of its Markups List, with your item numbers to pick from; a change made there comes back into PlanMark.',
      ] },
      { head: 'Stamps count', short: 'in the Markups List.', items: [
        'Each stamp counts as 1 in the Markups List’s Count column, its subtotals and the CSV, though no number shows on the page.',
      ] },
      { head: 'Count numbers', short: 'just 1, 2, 3…', items: [
        'Count markers show only their running number. The “total” label beside the first marker is gone; Details can show just the name there.',
      ] },
    ],
  },
  '2026.12.08': {
    title: 'PlanMark 2026.12.08',
    intro: 'A tabbed Details panel, tidier menus, titles and find boxes on the side panels, smoother zooming and real-world-size paste fixes.',
    groups: [
      { head: 'Details panel', short: 'Look, Measure and Details tabs.', items: [
        'A markup’s Details now has three tabs: Look (colors, appearance, size), Measure (for measurements) and Details (content, review, photos). The tab you last used stays open.',
        'Lock sits beside the markup’s name, Duplicate, Hide and Delete are always at the bottom, and Quick colors set a color in one click.',
      ] },
      { head: 'Menus', short: 'a new Page menu, fewer top menus.', items: [
        'Page tools have their own Page menu. The Document and Batch menus are folded into Tools.',
        'Command search (⌘K / Ctrl+K) shows where each command lives in the menus, and typing a menu’s name finds its commands.',
      ] },
      { head: 'Side panels', short: 'a title and a find box on each.', items: [
        'Every side panel has a title with its buttons beside it.',
        'Find boxes on Pages, Bookmarks, Layers, Tool Library, Flags, Form fields and Links hide what doesn’t match.',
      ] },
      { head: 'Smoother zooming', short: 'no more pauses from the recovery copy.', items: [
        'The recovery copy now waits until you stop zooming or panning and is written in the background, so it no longer causes a hiccup.',
      ] },
      { head: 'Paste at real-world size', short: 'right on sheets with different across and up scales.', items: [
        'Copy with Base Point and Scale by reference keep separate across and up scales, use the markups’ own viewport, and handle angle measurements and turned sheets.',
      ] },
      { head: 'AI review', short: 'approval covers the quantity.', items: [
        'An AI-approved markup goes back for review if its quantity changes, for example after a scale change, a page turn or points removed.',
      ] },
    ],
  },
  '2026.12.07': {
    title: 'PlanMark 2026.12.07',
    intro: 'Slip sheets, a live Excel link for takeoffs, other apps’ markups in the Markups List, AutoCAD-style Trim and Extend, legends of chosen markups, smaller scans and an instant Snapshot.',
    groups: [
      { head: 'Slip Sheet', short: 'drop in new revisions, markups come along.', items: [
        'Document › Slip Sheet… matches each new sheet to the old one by sheet number or page order, and copies its markups and scale over, lined up if the drawing moved.',
        'Old versions are kept behind the new ones and stamped, so nothing is lost.',
      ] },
      { head: 'Excel link', short: 'a takeoff workbook linked both ways.', items: [
        'Measure › Excel link makes a workbook of your lengths, areas, volumes and counts, with a Totals sheet. It updates when markups change.',
        'Edits made in Excel to the yellow columns (subject, label, depth, status, comment and so on) come back onto the markups. Close Excel to let PlanMark update the file.',
      ] },
      { head: 'Other apps’ markups', short: 'Bluebeam and RedColumn redlines work like your own.', items: [
        'Markups made in Bluebeam, RedColumn and other apps now show in the Markups List and can be edited like any PlanMark markup.',
        'Bluebeam callouts no longer stop the other markups from converting.',
      ] },
      { head: 'Trim and Extend', short: 'pick the boundary first, as in AutoCAD.', items: [
        'Click the boundary line first, then each line to trim or extend. Enter picks a new boundary and Esc stops.',
      ] },
      { head: 'Legends', short: 'choose exactly which markups count.', items: [
        'Right-click markups › Legend › Legend of Exactly These Markups… makes a legend of just those. Leave Out of Legends keeps a markup out of every legend.',
        'In a legend’s Details, each row lists its markups with a tick so you can leave one out.',
      ] },
      { head: 'Smaller files', short: 'crisp black-and-white scans.', items: [
        'Reduce size turns black-and-white scans into sharp 1-bit images, much smaller than before. Save a smaller copy leaves the open file as it is.',
      ] },
      { head: 'Speed', short: 'Snapshot is ready at once.', items: [
        'Snapshot (G) pastes right away, and saving no longer pauses on pasted snapshots.',
        'On the Mac, the mouse wheel zooms in a tab dragged out into its own window.',
      ] },
    ],
  },
  '2026.12.06': {
    title: 'PlanMark 2026.12.06',
    intro: 'Drawing Set fixes, PDF passwords, Copy with Base Point, more ways to mark search results, and new AI review tools.',
    groups: [
      { head: 'Drawing Set panel', short: 'the top stays put, groups follow your order.', items: [
        'Only the sheet list scrolls. The set name, Add drawings, filter and Group, Sort and View buttons stay at the top.',
        'Clicking OK in Set options puts the category groups in the order of your Categories list. Moving or renaming a category heading changes the list too.',
        'Set options warns when the same letters are under two categories, since only the higher one gets those sheets.',
      ] },
      { head: 'Passwords', short: 'protect a PDF, and sign protected PDFs.', items: [
        'Document › Security… sets a password to open the PDF and a permissions password that limits printing, changes and copying. Acrobat, Bluebeam and Foxit all open it.',
        'Password-protected PDFs can now be signed and time stamped, and markups saved after a signature no longer show in Bluebeam or Foxit as all removed and added again.',
      ] },
      { head: 'Copy and Scale', short: 'copy with a base point, scale about a point.', items: [
        'Edit › Copy with Base Point copies markups from a point you click. Paste then follows the pointer by that point, on any page, PDF or window, and snaps work.',
        'Modify › Scale asks for a base point, then a typed factor or a reference point, the way AutoCAD does.',
      ] },
      { head: 'Search', short: 'Squiggly, Count, Link and Clear.', items: [
        'Results start unchecked, like Bluebeam. Checked results can now be marked Squiggly, counted, or linked, and the trash can clears the results.',
        'Section numbers like 21-2.02F are found even when the PDF splits them up or uses a different dash.',
      ] },
      { head: 'AI apps', short: 'review what the AI adds, letters and spec checks.', items: [
        'Markups an AI app adds wait, dashed, for you to approve or reject in Review AI Markups (the AI chip at the bottom). They stay out of totals until approved.',
        'Compare shows the words before and after each change, and Copy change list makes a numbered list for a transmittal.',
        'Issues › Letter… turns the comments shown into an RFI, comment letter or punch list.',
      ] },
      { head: 'Start screen', short: 'What’s New can be hidden.', items: [
        'Preferences › General can hide What’s New on the start screen. Details starts closed each time PlanMark opens.',
      ] },
    ],
  },
  '2026.12.05': {
    title: 'PlanMark 2026.12.05',
    intro: 'Mark search results the way Bluebeam does, a toolbar menu that fits on a laptop, steadier pinch zoom and scroll bars, and update checks only when PlanMark opens.',
    groups: [
      { head: 'Search', short: 'check matches, then highlight or replace them.', items: [
        'Every match in the Search panel has a check box. Shift-click checks a run, and the box at the top checks or clears them all.',
        'Highlight, Underline, Strikethrough and Redact mark the checked matches, as regular markups that Bluebeam and Foxit read. Markup look sets their color, opacity, subject, comment and layer.',
        'Replace with\u2026 changes the words in checked markups. For words in the PDF itself it adds a Replace Text markup, the way Bluebeam and Acrobat propose a change.',
      ] },
      { head: 'Toolbar menu', short: 'Toolbar style opens fully on a laptop.', items: [
        'When the toolbar menu is taller than the window, Toolbar style and Style settings now open beside it instead of showing as a thin sliver on the Mac.',
      ] },
      { head: 'Zooming and scrolling', short: 'pinch over markups, drag the scroll bar.', items: [
        'Pinching on a trackpad with the pointer over a markup or linework zooms the whole way, not just a little.',
        'Dragging the scroll bar moves through the document again.',
      ] },
      { head: 'Updates', short: 'checked when PlanMark opens.', items: [
        'PlanMark looks for a new version when it opens (and once more a few minutes later, in case OneDrive was still catching up), instead of every hour. Check for Updates\u2026 still checks any time.',
      ] },
    ],
  },
  '2026.12.04': {
    title: 'PlanMark 2026.12.04',
    intro: 'Steadier zooming, a faster Snapshot, a tidier Align button, and PlanMark now looks for updates every hour.',
    groups: [
      { head: 'Zooming', short: 'no more jumping.', items: [
        'Each click of the mouse wheel zooms one step right away, keeping the spot under the pointer in place. No more dark window or landing on a blank part of the sheet when zooming out from far in.',
        'Pinching on a trackpad and Ctrl + scroll zoom the same steady way, with no stretched preview first.',
      ] },
      { head: 'Snapshot', short: 'about 3 times faster.', items: [
        'Snapshot (G) is about 3 times faster on busy plan sheets. Erase, Cut and Move Content are faster too.',
      ] },
      { head: 'Align button', short: 'easier to read.', items: [
        'The text Align button on the Style bar now shows one picture of where the text sits in its box, and its tooltip names the setting.',
      ] },
      { head: 'Updates', short: 'checked every hour.', items: [
        'PlanMark looks for a new version every hour while it is open, and again when you come back to it or wake your computer, so you no longer need to close and reopen it to get an update.',
      ] },
    ],
  },
  '2026.12.03': {
    title: 'PlanMark 2026.12.03',
    intro: 'Every toolbar shows, snapping works on your own markups, PlanMark opens straight in your look, and Preferences opens on General.',
    groups: [
      { head: 'Toolbars', short: 'none are cut off.', items: [
        'Rows of toolbars, and wide toolbars, now wrap to a new line instead of running off the edge of a small window, so every toolbar you turn on shows.',
        'In the toolbar menu, a tick means the toolbar is on screen. Ticking one that is out of sight brings it to the top.',
        'Right-click any blank toolbar space, or the blank title bar area, to open the toolbar menu.',
      ] },
      { head: 'Snapping', short: 'midpoints and centers on your markups.', items: [
        'Midpoint, center, crossing and the other snaps now work on markups you have drawn, not just the lines in the PDF. The nearest snap point wins.',
      ] },
      { head: 'Opening PlanMark', short: 'no flash of the default look.', items: [
        'PlanMark opens straight in your saved look (dark or light, toolbars or ribbon) instead of flashing the default look first.',
      ] },
      { head: 'Preferences', short: 'always opens on General.', items: [
        'Preferences always opens on the General page. Buttons that open a set page, like Snap settings, still go straight there.',
      ] },
    ],
  },
  '2026.12.02': {
    title: 'PlanMark 2026.12.02',
    intro: 'Stronger digital signatures, spell check, sharper and steadier zooming, line styles from AutoCAD, and more markups that look and act right in Bluebeam and Foxit.',
    groups: [
      { head: 'Digital signatures', short: 'time stamps and invisible signatures.', items: [
        'Signatures now get a trusted time stamp (DigiCert to begin with; GlobalSign, Sectigo, SSL.com or your own server can be picked in the Sign window under Time stamp). If the server can\u2019t be reached, PlanMark asks before signing without one.',
        'New signatures are PAdES, the kind Acrobat makes and Bluebeam and Foxit check. The older PKCS #7 kind is still offered under Format.',
        'The Sign window has an optional Contact field, and \u201cDon\u2019t show the signature on the page\u201d for an invisible signature.',
        'Signatures panel \u203a Time stamp\u2026 adds a document time stamp, which proves the file existed at that time, with no digital ID needed.',
        'The Signatures panel shows whether a signing time came from a time stamp or from the signer\u2019s computer clock.',
        'Saving markups after signing no longer makes other apps think the pages were changed after signing.',
      ] },
      { head: 'Spell check', short: 'red underlines and Check Spelling (F7).', items: [
        'Misspelled words in text boxes and callouts get a red wavy underline. Right-click one for fixes, Add to Dictionary or Ignore.',
        'Edit \u203a Check Spelling (F7) goes through every markup in the PDF, with Ignore, Change and Change All, like Bluebeam.',
        'Construction words such as RFI, CMU, TYP, SWPPP, rebar and Caltrans are already known. Turn spelling off or edit your own words in Preferences \u203a General \u203a Spelling.',
      ] },
      { head: 'Zooming', short: 'sharp right away, no more flying.', items: [
        'After a pinch or Ctrl + scroll, the sheet sharpens right away instead of staying blurry for a moment.',
        'On a Mac with a smooth-scrolling mouse wheel (Logitech and others), one click zooms one step instead of flying in or out.',
      ] },
      { head: 'Line styles', short: 'import AutoCAD .lin files and double lines.', items: [
        'Line types \u203a Import line styles\u2026 now takes AutoCAD line type files (.lin) as well as Revu\u2019s .blx, letters and symbols included.',
        'Line styles made of two or more lines side by side (walls, roads, ducts) are drawn that way, and open the same way in Bluebeam.',
      ] },
      { head: 'Bluebeam and Foxit', short: 'checkmarks, statuses, arrows and replies.', items: [
        'Checkmarks and Bluebeam\u2019s own status sets (for example Revise and Resubmit) now go both ways between PlanMark and Bluebeam. Details \u203a Review has a Checked box.',
        'Arrows open in Bluebeam as arrows, and Bluebeam\u2019s arrows come in as arrows.',
        'Replies are saved the way Bluebeam saves them: no stray note icons in Chrome, Edge or Preview, and replies changed in Bluebeam or Foxit come back changed.',
        'Exported FDF files show solid arrowheads and full-size cloud bumps in Foxit.',
        'Measurements show their Label above the value, as Bluebeam does, instead of the tool name (like \u201cDIM\u201d). Set it in Details \u203a General \u203a Label.',
      ] },
      { head: 'Easier to use', short: 'one Fill button, Cancel in Preferences.', items: [
        'Fill is now one color button. Pick None (no fill) from its menu to turn the fill off.',
        'Preferences always shows Cancel, and the main button reads Save.',
        'Right-click menus taller than the window now fit and scroll, so nothing at the bottom is out of reach.',
        'Right-click \u203a Reply opens the Review section and puts the cursor in the reply box.',
      ] },
      { head: 'Fixes', short: 'angles on profiles.', items: [
        'The Angle tool measures the angle as drawn, so a right angle on a profile with a different vertical scale reads 90\u00b0, the same as Bluebeam.',
      ] },
    ],
  },
  '2026.12.1': {
    title: 'PlanMark 2026.12.1',
    intro: 'New version numbers, plus markups that look and act right in Bluebeam and Foxit, FDF markup files, your Revu tool sets and line styles, a new icon and a new start screen.',
    groups: [
      { head: 'New version numbers', short: 'year, month, then the update.', items: [
        'PlanMark versions are now numbered by year and month, then the update in that month: 2026.12.1 is the first update of December 2026. This is the same PlanMark as 0.7.95, under its new number.',
      ] },
      { head: 'Bluebeam and Foxit', short: 'markups look and act the same there.', items: [
        'If someone changes a PlanMark markup in Bluebeam, Foxit or Acrobat, their change now wins when you open the file again in PlanMark.',
        'Counts, legends, custom columns, line styles and dashes, turned rectangles and ellipses, and turned text boxes are saved the way Bluebeam keeps its own, so they open as the real thing there, and Bluebeam’s come into PlanMark the same way.',
        'Measurements (length, area, volume, angle, radius, diameter) open in Bluebeam as its own measurement kinds, with the same label wording: the name on top, areas in sf and volumes in cu ft. Volume depth and feet-and-inches carry over too.',
        'Cloud+ markups travel both ways: Bluebeam’s Cloud+ comes in as one Cloud Callout, and a PlanMark one opens in Bluebeam as a Cloud+.',
        'See-through fills, text box colors and highlighter shapes keep their look when Bluebeam or Foxit redraws them.',
        'In Foxit, changing a measurement now works out the new value instead of showing 0.00, and bulleted or multi-line text boxes keep their lines apart.',
      ] },
      { head: 'FDF markup files', short: 'export and import markups alone.', items: [
        'Review › Export FDF saves just the markups (no drawing) as an .fdf file that Bluebeam, Foxit and Acrobat can import.',
        'Review › Import markups now takes .fdf files from those apps as well as .bax files.',
      ] },
      { head: 'From Bluebeam Revu', short: 'bring in your Revu tool sets and line styles.', items: [
        'Import set… in the Tool Library now takes Bluebeam Revu tool sets (.btx), so your Revu tools come over with their looks.',
        'In the Line types window, Import from Revu… brings in a Revu line style set (.blx), letters and symbols included. A markup drawn with one opens in Revu with the same line style.',
      ] },
      { head: 'New look', short: 'a new app icon and start screen.', items: [
        'PlanMark has a new app icon, in the accent color.',
        'The start screen has a fresh look and always fits the window, with no scrolling. Long file names show the sheet and revision at the end.',
      ] },
      { head: 'Windows and toolbars', short: 'resize any window from its corner.', items: [
        'Every window can be made bigger or smaller by dragging its corner, and remembers its size.',
        'In Customize Toolbar, you can now see the tool you are dragging.',
      ] },
      { head: 'Fixes', short: 'flattened layers fully gone; screenshot tip for bug reports.', items: [
        'After flattening layers, an empty sheet heading no longer stays behind in the Layers list in Bluebeam, Foxit or Acrobat.',
        'Report a Bug and Suggest a Feature now explain how to paste a screenshot on GitHub.',
      ] },
    ],
  },
  '0.7.94': {
    title: 'PlanMark 0.7.94',
    intro: 'My Signatures, arrow keys to nudge markups, a None fill choice, and toolbar groups you can edit on the Mac.',
    groups: [
      { head: 'My Signatures', short: 'draw, type or upload your signature and place it.', items: [
        'In the Signatures panel, New signature\u2026 lets you draw your signature or initials, type your name in a script font, or use a scan or photo with the white background removed. They stay on this computer.',
        'Click a saved signature, then click the drawing to place it at real size. Each one records who signed, when, and an optional reason.',
        'Signed in this document lists each signature with \u2713 when nothing has changed since, or ! when markups were added, changed or removed after it was signed.',
        'Bluebeam, Acrobat and RedColumn show who signed and when.',
      ] },
      { head: 'Moving markups', short: 'arrow keys nudge what you have selected.', items: [
        'With markups selected, the arrow keys move them a little; hold Shift to move them further. One Undo puts a whole run of nudges back.',
      ] },
      { head: 'Fill', short: 'None (no fill) in the fill color menu.', items: [
        'The Fill and Cloud fill color menus now start with None, which turns the fill off.',
        'Text boxes and callouts from other apps with no background now open with no fill instead of a white box.',
      ] },
      { head: 'Toolbar (Mac)', short: 'edit the built-in tool groups.', items: [
        'Add, remove or reorder tools in the built-in groups (for example, Typewriter in Text \u25be): choose Edit this group\u2026 at the bottom of a group\u2019s menu. Reset puts it back.',
      ] },
      { head: 'Fixes', short: 'the color menu shows in front of dialogs.', items: [
        'In Header & footer and other dialogs, the color menu now opens in front of the dialog instead of behind it.',
      ] },
    ],
  },
  '0.7.93': {
    title: 'PlanMark 0.7.93',
    intro: 'Dimensions sit off what they measure, snap buttons along the bottom, and Edit Text works on bulleted lists.',
    groups: [
      { head: 'Dimensions', short: 'they sit off the object, like Bluebeam and AutoCAD.', items: [
        'A new Dimension no longer lands on top of what it measures: its line stays at least a quarter inch off the object, with extension lines back to it.',
        'Clicking on the object puts the dimension above it (left of a vertical one). Move to one side to put it there, or pull further to place it exactly.',
        'Double-click the second point, or press Enter, to finish a dimension at the usual offset in one go.',
      ] },
      { head: 'Snapping', short: 'snap buttons along the bottom bar.', items: [
        'Snap PDF, Snap Markup, Ortho, Polar and Track now have their own buttons along the bottom bar, lit when on. Right-click one for Drawing & snapping settings, or right-click Polar to pick its angle.',
        'Esc closes Preferences, and on/off settings there are now slide switches.',
      ] },
      { head: 'Edit Text', short: 'bulleted lists edit one item at a time.', items: [
        'Clicking a bullet in a list (like an invoice\'s line items) edits just that item instead of the whole list, and the bullets stay lined up.',
        'Bullets and other special letters in older Mac fonts read correctly.',
      ] },
      { head: 'Fixes', short: 'callout leaders show in RedColumn; sideways photos come in upright.', items: [
        'A callout or Cloud Callout with more than one leader line now shows all of them in RedColumn and other apps, not just the first.',
        'Sideways and mirrored phone photos come in upright in every PDF reader.',
      ] },
    ],
  },
  '0.7.92': {
    title: 'PlanMark 0.7.92',
    intro: 'Typing in text boxes and callouts works properly again after you change pages.',
    groups: [
      { head: 'Fixes', short: 'text boxes and callouts no longer get stuck on the page.', items: [
        'After rotating, adding or deleting pages (or closing a document you had typed in), new text boxes, callouts and cloud callouts could leave their typing box stuck on the page: it kept the keyboard, didn\'t follow the zoom and couldn\'t be clicked away. They finish normally now.',
        'If a typing box is ever left behind anyway, PlanMark tidies it away by itself and keeps what you typed in it.',
      ] },
    ],
  },
  '0.7.91': {
    title: 'PlanMark 0.7.91',
    intro: 'Snapshots stay sharp however big you make them, and files with snapshots or PDF signatures save again.',
    groups: [
      { head: 'Snapshots', short: 'crisp at any size, like Bluebeam.', items: [
        'Snapshot (G) now copies the area as real PDF linework instead of a picture, so a pasted snapshot stays crisp when you drag it bigger or zoom in. Your markups in the area and what you typed in form fields come along.',
        'Snapshots pasted into other apps (email, Word) come in as a clear picture.',
        'PDF stamps and signatures you enlarge are drawn sharper for the part on screen once zooming or scrolling settles.',
      ] },
      { head: 'Fixes', short: 'saving with snapshots or PDF signatures works again.', items: [
        'Saving a file with a Snapshot Content stamp or a PDF signature in it could fail with "Can\'t embed page with missing Contents". It saves normally now.',
        'Printing only some pages no longer warns about stamps on pages you aren\'t printing.',
      ] },
    ],
  },
  '0.7.9': {
    title: 'PlanMark 0.7.9',
    intro: 'Review stamps you design yourself, highlights that look right (over form fields too), TIFF files, and closed tabs that come back.',
    groups: [
      { head: 'Review stamps', short: 'design your own, with tick boxes and fields.', items: [
        'Tool Library › New review stamp… opens the designer: header lines with their own size, style and color, tick boxes for the action (No Exceptions Taken, Revise and Resubmit…), and fields like Reviewed by and Date, with a live preview. Start from a ready-made style or one you saved.',
        'Placing a review stamp asks which box to tick and fills in your name and the date; double-click it to change them later. The stamp can take the color of the box ticked.',
        'Review stamps look the same in other PDF apps as in PlanMark, and many of the same stamp no longer make the file much bigger.',
      ] },
      { head: 'Highlights', short: 'see the drawing through them, form fields included.', items: [
        'Highlights darken what\'s under them like a highlighter pen, where they overlap each other too, and look the same while you drag them, in presentation mode and in Stitched View.',
        'A highlight over a filled-in form field shows over its value, on screen and when printed (the field\'s box used to cover it).',
      ] },
      { head: 'Forms', short: 'more reliable flattening and printing.', items: [
        'Flatten Form and printing keep form fields as they look on screen, in their place, size and layer. Hidden fields are left out, and printing also leaves out fields set not to print.',
        'If a field\'s value can\'t be drawn into the page, Flatten Form stops, names the field and keeps the values you typed. Printing warns when fields may be missing or couldn\'t be drawn in.',
      ] },
      { head: 'Files and tabs', short: 'TIFF files, Reopen Closed Tab and Show in Finder.', items: [
        'Open TIFF files (scanned plans, faxes): each page becomes a PDF page, at its real size.',
        'File › Reopen Closed Tab (Shift+⌘T, or Ctrl+Shift+T on Windows) opens the last tab you closed again.',
        'Show in Finder (Mac) or Show in File Explorer (Windows), from the File menu or a tab\'s right-click menu, shows the PDF in its folder. The right-click menu can also copy the file\'s path.',
      ] },
      { head: 'Measuring', short: 'choose how many decimals, and the view follows your drag.', items: [
        'Preferences › Measure & units › Precision: how many decimals (or which fraction of an inch) lengths, areas, volumes, stations and slopes show. Totals still add up the full values.',
        'Dragging a markup or clicking out a line near the edge of the view scrolls it along (Preferences › Mouse & zoom › Scroll at the edges).',
      ] },
      { head: 'Markups List', short: 'pick several values in a column, or just this page.', items: [
        'Each column\'s filter has Choose several…: tick the values to show. The Page column has This page, which follows you as you move between pages.',
      ] },
      { head: 'Text and notes', short: 'fewer stray text boxes.', items: [
        'The Text box tool hands back to Select once a box is placed, so clicking away to finish typing doesn\'t start another box (Tool lock keeps it on).',
        'Callouts and cloud notes: typing while the note\'s box follows the pointer puts it down there and starts the text.',
      ] },
      { head: 'Ribbon', short: 'markup styles open from the Style button.', items: [
        'With the ribbon, the style settings open only from the Style button (on the Markup tab too), instead of a bar popping up under each markup.',
      ] },
      { head: 'Ideas and problems', short: 'tell us: Help › Suggest a Feature… or Report a Bug….', items: [
        'Got an idea, or something not working? Help › Suggest a Feature… or Help › Report a Bug…: write what would help or what happened, and send it on GitHub (a free GitHub account is all it needs). Your PlanMark version and computer are filled in for you.',
        'The start screen\'s Did you know? tips bring this up early too: Show me opens Suggest a Feature.',
      ] },
      { head: 'Fixes', short: 'flattened layers stay gone, style panels stay on screen, and a quieter update notice.', items: [
        'Layers you flatten no longer come back in the Layers panel after saving. A file saved before this is cleaned up by flattening it again.',
        'The Fill, Cloud fill and alignment settings open inside the window instead of being cut off at its edges.',
        'After an update, a short "Updated to …" line at the top of the window links to these notes, instead of a window popping up.',
        'The drawing report (Command Search › Drawing report) has Run Benchmark, which times how this computer draws the page, to help track down slow drawing.',
      ] },
    ],
  },
  '0.7.8': {
    title: 'PlanMark 0.7.8',
    intro: 'A new start screen, stitching that sorts out plan-and-profile sheets, and features not yet tried in real use say so.',
    groups: [
      { head: 'Start screen', short: 'what\'s new and a tip at a time, beside your recent files.', items: [
        'The start screen shows what\'s new in the latest versions, beside Open and your recent files (All of What\'s New… opens the full notes).',
        'Did you know?: one tip at a time about things that are easy to miss, like taking back a point while you draw. ‹ and › go through them, and Show me tries one out (on a practice sheet, for a tool). ✕ hides them; Preferences › General › Tips on the start screen brings them back.',
        'In a narrow window, what\'s new moves under the rest, and the tip goes first.',
      ] },
      { head: 'Stitching sheets (Experimental)', short: 'plans join plans and profiles join profiles, by station.', items: [
        'A sheet with no region drawn: each of its viewports, and the part of the sheet outside them, is its own piece. Match lines on the plan join the plans and match lines on the profile join the profiles, instead of the plan\'s lines being used to place the profile.',
        'A match line that isn\'t inside a region or viewport is shown as needing a look, instead of being joined by guesswork.',
        'With two chains on one sheet (plans and profiles), pick a match line in the Stitch panel: Stitched view and Stitch to new page use its chain.',
        'Markups show in Stitched view as they do on the sheet (some came out as black shapes).',
      ] },
      { head: 'Feedback', short: 'report a bug or suggest a feature from the Help menu.', items: [
        'Help › Report a Bug… and Help › Suggest a Feature…: write what happened (or what would help) and send it on GitHub, or by email if you don\'t have a GitHub account. Your PlanMark version and computer are filled in, and a bug report can bring the drawing report along.',
      ] },
      { head: 'Recent files', short: 'pinned and moved files open again.', items: [
        'A pinned file, or one that was moved, opens from the start screen and the Recent panel again (clicking it did nothing). One that was moved or deleted says it can\'t be found.',
      ] },
      { head: 'Pages panel', short: 'pages line up in even columns.', items: [
        'Pages line up in even columns: all in one column, or all two or three across, as the panel\'s width allows. A pair of upright pages no longer sits side by side between wide sheets stacked one above another.',
      ] },
      { head: 'Rulers', short: 'read in paper inches (or the drawing\'s scale, in Preferences).', items: [
        'Rulers read in paper inches now, on every sheet. To have them read in the drawing\'s scale where one is set (feet at 1" = 40\', say), as before: Preferences › Rulers read in.',
      ] },
      { head: 'Zoom', short: 'the mouse wheel no longer snaps back to Fit Page.', items: [
        'Zooming in with a mouse wheel from Fit Page or Fit Width no longer snaps back to the fitted view (on a Mac with a mouse plugged in, the scroll bars that came up as it zoomed in were taken for the window getting smaller).',
      ] },
      { head: 'Experimental features', short: 'Projects, Stitching and Microsoft live sessions say so.', items: [
        'Projects, Stitching and live sessions through Microsoft sign-in are marked Experimental until they\'ve been tried in real use: try them on a test drawing first, and tell us what happens.',
      ] },
    ],
  },
  '0.7.7': {
    title: 'PlanMark 0.7.7',
    intro: 'Projects and live sessions through your Microsoft work account, stitching sheets together, a new Print window, names for lengths and areas like counts have, and an even mouse-wheel zoom.',
    groups: [
      { head: 'Working together', short: 'Projects in OneDrive, and live sessions with your Microsoft work sign-in.', items: [
        'Projects (the Projects panel, left side): a shared folder of drawings in your OneDrive. Everyone\'s markups reach everyone as they\'re made; to change a drawing itself, check it out, then check it in as the next version. Every version is kept, with who checked it in and why. Needs your Microsoft work sign-in (Preferences › Account).',
        'Live sessions use your Microsoft work sign-in: join from a list of the sessions you\'re invited to, and hosts invite people by their work email.',
      ] },
      { head: 'Takeoff', short: 'names for lengths, areas and volumes, and polar tracking (F10).', items: [
        'The Length, Area and Volume tools have a name box above the drawing, like Count: type a name (Water main, say), and the next ones with that name are drawn in the same color, line type, fill and layer and add up under that name.',
        'The ▾ beside the name lists every name already used in the file, with how many of each, for counts, lengths, areas and volumes.',
        'Polar tracking (F10): while drawing a line or the next side of a polyline or area, the point locks to set angles, with the length and angle shown beside the pointer.',
        'Drawing point by point, Undo (⌘Z) takes back the last point, like Backspace.',
      ] },
      { head: 'Stitching sheets', short: 'join sheets at their match lines.', items: [
        'The Stitch panel joins sheets that continue onto each other: mark each sheet\'s region and match lines, then see them joined in Stitched View, or make one new page of the joined sheets (Stitch to new page).',
      ] },
      { head: 'Printing', short: 'a new Print window.', items: [
        'A new Print window: which pages, with or without markups, fit to paper or actual size, and print to the printer, a new PDF, or add the pages to an existing PDF.',
        'Line ends have their own size (End size).',
      ] },
      { head: 'Markups and viewing', short: 'quick marks, an even mouse-wheel zoom and a rebuilt Preferences.', items: [
        'Quick marks: review symbols, numbers and letters you click onto the drawing, in Tools (and in the Mac Toolbar layout\'s Stamps menu).',
        'A mouse wheel zooms the same step every click, however fast you turn it, so zooming no longer jumps.',
        'On some Macs, read-only answers in PDF forms were blank with View › Draw Pages with macOS on. They show now.',
        'Preferences is rebuilt: search for a setting, a line under each one saying what it does, and Cancel or Reset.',
      ] },
    ],
  },
  '0.7.6': {
    title: 'PlanMark 0.7.6',
    intro: 'Read the scales on a whole set at once, AI takeoff that tells you when it isn\'t sure, sturdier live sessions, and a lot of work under the hood to keep your files and your computer safe.',
    groups: [
      { head: 'Scales', short: 'read the scale of every sheet in a set at once.', items: [
        'Read scales (Measure) reads the scale written on every sheet and sets them all at once, checks each against the sheet\'s scale bars and dimensions, catches half-size (11×17) prints, and suggests viewports from the view titles on the sheet.',
        'Separate vertical scales (profiles) are saved the way Bluebeam words them, so other apps that read Bluebeam\'s scales can read the vertical scale too. Open and save a sheet to write its scales this way.',
      ] },
      { head: 'AI takeoff', short: 'markups the AI isn\'t sure of wait for a look.', items: [
        'When Claude adds a markup it\'s less sure of than your cutoff (Settings › AI apps: "AI markups need a look when the AI is less than 80% sure"), the markup is drawn dashed and left out of the totals and the pay estimate until you keep it (Properties › Keep) or delete it.',
      ] },
      { head: 'Live sessions', short: 'sturdier, and no changes dropped.', items: [
        'Changes are never dropped when OneDrive holds the shared folder for a moment: they wait and are written as soon as they can be.',
        'If the host ends a session before some of your changes reached the shared folder, PlanMark tells you and keeps them so you can save a copy, and it checks the host\'s final PDF has really arrived before asking you to reload.',
        'Changes made before you click Join reach the host, rejoining doesn\'t lose your earlier markups, and a session in a tab you\'ve switched away from keeps going.',
        'Only the host can end a session or save it for everyone, a line in someone else\'s name is refused, and a damaged or unexpected line can\'t stop PlanMark or the host\'s save.',
        'When the host ends a session, the others are asked to reload once the host\'s saved PDF has synced to them.',
        'Starting a session when someone else\'s is already on asks you to join theirs, so two sessions never run on one PDF.',
      ] },
      { head: 'Markups and saving', short: 'quicker zoom, drawing and saving on big sets.', items: [
        'Pinch zooming follows your fingers smoothly, even on busy sheets and big sets: the sheet grows and shrinks as you pinch, then sharpens when you let go. Zooming with a mouse wheel does the same, so a quick spin no longer stutters.',
        'Zooming and editing on a big set with lots of markups is much quicker: only the pages you can see are redrawn, not every page in the set.',
        'Zoom in as far as 6400% (it stopped at 800%). In Continuous view a very long set stops a little lower, so every sheet can still be scrolled to.',
        'Zooming out near the edge of a sheet no longer jumps: the sheet\'s edge stays at the window\'s edge instead of the view snapping back when the zoom finishes.',
        'In split view with the views linked, both sides stay on the same sheet and spot even when one side shows one page at a time and the other shows every page.',
        'Drawing a markup, or moving, resizing or turning one, is much quicker on a sheet with lots of markups: only the markup you\'re working on is redrawn as you move the mouse, not every markup on the sheet.',
        'Every count marker is now a markup of its own: click one to select, move or delete just that marker, drag a box to pick several, or right-click › Select All to pick every marker with that name. Counts holding several points in older files are split into markers when opened, with the same totals.',
        'Editing a big set is much quicker: the Markups list and table no longer rebuild every row after each change, and the table only draws the rows you can see.',
        'Saving a big set is quicker.',
        'Clear form and Export data say so if a page couldn\'t be read, instead of quietly missing its fields, and search says when a page couldn\'t be searched (Redact matches waits until every page has been).',
        'A text box with one italic word in it saves (it could stop the save).',
        'Markups on a layer are marked as on it in more of the ways other viewers look for, so a hidden layer\'s markups are more likely to stay hidden there too.',
        'Form values with characters the standard font lacks (≥, Δ, ✓) flatten and print.',
        'Deleted stamps and seals are taken out of the file when you save, instead of staying hidden inside it.',
        'The Cloud Callout\'s leader meets the cloud\'s scallops.',
        'Caltrans\' 2024 Standard and Revised Standard Specifications (password-protected PDFs) open.',
      ] },
      { head: 'Safety', short: 'signed updates, and websites ask first.', items: [
        'Updates are signed: PlanMark installs only an update that comes from its publisher, so a file someone drops in the shared folder can\'t pose as one.',
        'The first time PlanMark opens a website from a link or a word you look up, it asks you (with "Don\'t ask again" for that site). Connecting Claude and signing with your digital ID each ask you once, from PlanMark itself.',
        'PlanMark opens and saves files by itself only in the kinds and folders it should, and never reaches a network server you haven\'t opened something from.',
        'Saves, recovery copies and backups are written more carefully, so a sync or a crash mid-save can\'t leave a damaged file.',
      ] },
    ],
  },
  '0.7.5': {
    title: 'PlanMark 0.7.5',
    intro: 'Dependable dashed-line tracing for your AI app, and new AI tools show up without restarting Claude.',
    groups: [
      { head: 'AI takeoff', items: [
        'Tracing a dashed line follows curved dashes along their curves (also on tight curves and where a straight run turns into a curve), counts every dash, short ones and ones drawn in several pieces included, and stays on its own line, not one close beside it.',
        'Tracing a solid line joins corners and T-junctions drawn a little apart again when allowed to.',
        'When PlanMark is updated, Claude learns about its new tools the next time it uses PlanMark, without restarting the Claude app (after restarting it once more with this version).',
      ] },
    ],
  },
  '0.7.4': {
    title: 'PlanMark 0.7.4',
    intro: 'Sharper striping takeoff for your AI app.',
    groups: [
      { head: 'AI takeoff', items: [
        'Claude can ask for just the lines of a given width (for example only the striping, not the thin lane lines and dimension ticks), or just dashed or solid ones, and sees how many lines of each width a sheet has.',
        'Claude can follow a dashed line drawn as separate dashes from one end to the other, and gets both the run end to end and the length actually painted. It stays on its own line, not the one beside it.',
        'Tracing a line can give just its length, without the list of points.',
      ] },
    ],
  },
  '0.7.3': {
    title: 'PlanMark 0.7.3',
    intro: 'Exact takeoff and bid items for your AI app, takeoff vs. installed in pay estimates, quicker page turns, and scales and Cloud Callouts that work in other apps.',
    groups: [
      { head: 'Pay items, estimates and AI takeoff', items: [
        'Claude (or another AI app connected to PlanMark) can now work with bid items: read and enter the pay items, tag each takeoff markup with its item as it draws it, and read the pay estimate.',
        'Takeoff or installed: a markup with a pay item but no Installed month is takeoff only. The pay estimate has a Takeoff column (everything drawn for the item, in orange when it is more than the contract quantity) next to This month and To date (only work with an Installed month).',
        'Exact takeoff for AI apps: Claude can read the drawing\'s own lines, arcs and shapes (with their layer and color) instead of reading points off a picture, fill an area or find a hatch the same way you can, check for areas counted twice between pay items, combine areas, follow a curb or pipe line from one point to another for its true length, make curved sides, circles and areas with cutouts, and place points by station and offset along an alignment tied to the stations on the plans.',
        'Pay items: Import from a file… reads the bid schedule from an Excel (.xlsx) or .csv file. Rows with an item number already in the list update that item, so an addendum can change just a price.',
      ] },
      { head: 'Measuring', items: [
        'Fill area (Measure): click inside a closed outline, such as a sidewalk panel, a median or a lot, and it becomes an area on the lines, curves and all, with islands inside cut out. Hatching inside is ignored; Alt-click bridges small gaps.',
        'Hatch takeoff (Measure): click a hatch, on the drawing or in its legend, and every patch drawn with it on the sheet is measured and can be added as areas.',
        'Combine areas: select two or more areas, right-click one › Combine. Subtract takes the others out of the one you right-clicked (islands out of pavement; they become holes, or pieces if a cut goes right through), Intersect adds an area for the part they share, and Merge joins areas on the same pay item into one. With a length and an area selected, Length Inside the Area gives just the part of the length inside it. Subtract and Merge keep the subject, pay item, month, layer and color; the new pieces from Intersect and Length Inside aren\'t put on a pay item, so nothing is counted twice. ⌘Z (Ctrl+Z) undoes it.',
        'Check takeoff finds areas counted twice exactly now (curves and cutouts included, areas against volumes too, overlaps from 1%).',
        'Curve a side while drawing, as in Bluebeam: hold ⌘ (Ctrl on Windows) as you click the next point and drag; the side bends through the pointer. Works on polylengths, areas, volumes, polylines and polygons.',
      ] },
      { head: 'Everyday', items: [
        'Rotating sheets is quick, even in big drawing sets: only the turned pages are written to the file instead of the whole set.',
        'Page scales list: the scales line up in one column, with the × buttons in another.',
        'Cloud Callouts are saved the way Bluebeam keeps them: a revision cloud and a callout (text box with its leader), grouped together, instead of a cloud with the text as its note.',
        'Scales set in Bluebeam now come in here (they were being missed), and scales set here are saved the way Bluebeam saves them, so other apps that read Bluebeam\'s scales can read them too.',
        'PDFs whose layer list doubles as the layer order no longer fail to save after their layers are repaired.',
      ] },
    ],
  },
  '0.7.2': {
    title: 'PlanMark 0.7.2',
    intro: 'Flip through revisions, and tidy up your sets and recent lists.',
    groups: [
      { head: 'Sets', items: [
        'A sheet with revisions shows ‹ Rev 2 · 2/3 › in the set list (and under its thumbnail, which looks stacked): click ‹ or › to open the previous or next revision, as in Bluebeam.',
        'Drawings stacked as revisions of one sheet by mistake can be pulled apart: right-click the sheet › Separate revisions, then one revision or every revision becomes a sheet of its own (or right-click a revision in its history). Give each its own sheet number, since sheets with the same number stack again, here and in Bluebeam.',
      ] },
      { head: 'Recent lists', items: [
        'Take a file or a set off the recent lists with the × on its row (the file itself stays where it is). It comes back the next time you open it.',
      ] },
    ],
  },
  '0.7.1': {
    title: 'PlanMark 0.7.1',
    intro: 'Sets that open the same in Bluebeam, Label Pages, and files that stay healthy in every program.',
    groups: [
      { head: 'Sets and pages', items: [
        'Bluebeam sets: Bluebeam reads a sheet\'s name, number and revision from the PDF itself, not the .bex. Saving a set as a .bex now writes them into each sheet\'s PDF too, the way Bluebeam does, so its tags and Auto categories show up there. Sheets that already have Bluebeam tags bring them in when added to a set.',
        'The .bex also names each page the way its PDF does, and saves revision numbers and page sizes the way Bluebeam does.',
        'Label Pages (Labels… in the Pages panel): take each page\'s label from its bookmark, from the text in an area you draw once on the page, from the sheet number, or number them (1, i, I, a, A), for all, the current, the selected or a range of pages, with a prefix or suffix. The list shows the result and can still be typed into.',
        'Pages panel: thumbnails stay the size you pick with the slider at the bottom of the panel, as many across as fit.',
      ] },
      { head: 'Safer files', items: [
        'Layers left out of a PDF\'s layer list are put back when the file opens here, grouped under each sheet, so the layers work the same in every viewer. Make PDF and Print set, Copy Page, inserting pages and printing into a PDF now keep the sheets\' layers listed too (they didn\'t before).',
        'Replies and status changes made in Acrobat or Bluebeam to your markups now show here, in the markup\'s conversation.',
        'Files no longer grow with every save: leftovers nothing uses (old looks of deleted markups, old copies of photos and fonts) are cleared out.',
        'Erase, Move, Recolor and Flatten layers leave a page\'s crop, header and footer, and watermark as they were, so they can still be changed or removed.',
        'Moving an area keeps the letters on its edge (with a box or an outline).',
      ] },
    ],
  },
  '0.7.0': {
    title: 'PlanMark 0.7.0',
    intro: 'A big round of speed and organizing improvements.',
    groups: [
      { head: 'Faster drawing', items: [
        'Heavy sheets (stitched overlays, dense utility plans) draw many times faster, on Mac and Windows.',
        'Parts of a sheet you have already looked at come back instantly when you zoom or scroll back.',
        'Hiding and showing layers no longer slows big sheets down.',
        'Drawing report (Command Search › Drawing report) shows what is slow, to send to whoever is helping.',
      ] },
      { head: 'Sets', items: [
        'Choose categories while adding drawings, or let category rules sort sheets for you.',
        'Set options: sorting, category rules with templates, and tags read from the title block.',
        'Sheets stay in sheet-number order by default.',
        'Delete empty categories; collapse or expand all groups; set buttons now at the top of the panel.',
        'Set the scale of many sheets at once, with a separate vertical scale if you need one.',
        'Up and down arrow keys move through the sheets.',
        'Print set and Make PDF: all revisions, latest revisions, or previous revisions only.',
        'Bluebeam .bex sets open and save as they are: changes go straight back into the .bex (Bluebeam\'s settings kept), and a sheet\'s revision files come in as one sheet with its history.',
      ] },
      { head: 'Scales and layers', items: [
        'Set or read the scale for just the selected pages of a PDF.',
        '1" = 2\' and 1" = 4\' added to the engineering scales.',
        'Layers panel: lock, print and export settings per layer, and saved layer states.',
      ] },
      { head: 'Safer files', items: [
        'Redacting removes things for good: the original scan, links, pop-up notes and replies over the area no longer stay in the file, and a signed PDF is saved anew so the signed copy inside it can\'t give it away.',
        'Saving while switching tabs or opening another file can no longer save one drawing into another file.',
        'Drawing sets warn you before saving over changes made somewhere else (and keep their copy), and work with Windows folders.',
        'Form fields filled in other programs keep their values here; text with accents or other alphabets no longer stops a save.',
        'Scales and georeferencing set in other programs stay in the file; read-only files aren\'t saved over; batch jobs check each new PDF before it replaces the old one.',
      ] },
    { head: 'Everyday', items: [
        'Click a markup and its style (color, line, fill, text) floats right under it; open Details for the full list.',
        'Text boxes and callouts can be shaped: rounded, circle or oval, diamond, triangle, hexagon or octagon, for CAD-style tags and bubbles (also on several at once).',
        'Detail bubbles: a circle with a line across it, detail number above and sheet number below. Padding sets how snug a box sits around its text.',
        'The floating style bar puts text settings on a second row and stays on screen.',
        'Right-click any toolbar to pick the toolbar style (Ribbon, Mac or Toolbars) and where the style settings go: floating under the markup, or in a row of their own right under the toolbar, labeled with what they are for ("Line defaults", "Rectangle"), each setting in its own box.',
        'Customize Toolbar: drag tools to arrange them, along the toolbar, into and between your groups, or in from the list.',
        'Pick box size in Settings: Large or Extra large makes markups easier to click and their handles bigger, as in CAD.',
        'Layers: one you hide stays hidden when the PDF is printed or exported in other programs, it hides on every sheet that has a copy of it, and the file\'s own layer settings are kept when you save.',
        'Snapping only catches what you can see: not layers you have turned off, linework the PDF cuts away (CAD xrefs clipped to a viewport), anything past the page edge, white or see-through lines, or hidden markups.',
        'Snaps pop into place: on the Mac the pointer itself jumps onto the point and holds there, with a click you can feel on a trackpad (Snap settings can turn the jump off).',
        'Colors show as swatches (the code is in the color picker, where you can type one).',
        'Pin files in Recent so they are always there.',
        'Line style is a pull-down and line width a typed box.',
        'Mouse wheel zooms in single page view; trackpad swipes move the page; Space+drag pans with any tool.',
        'Sketch to scale with the regular tools: start a line, polyline, polygon or measurement and type a length (Tab for the angle), or click once with the rectangle or ellipse and type its width and height. The separate Sketch to Scale buttons are gone (any you had placed became the plain tool).',
        'Menus near the bottom of the screen open upward instead of going off screen.',
        'Steadier Pages panel (no more flicker).',
      ] },
    ],
  },
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function whatsNewHtml(v) {
  const n = WHATS_NEW[v];
  if (!n) return '';
  return `<h3>${esc(n.title)}</h3>${n.intro ? `<p class="hint">${esc(n.intro)}</p>` : ''}`
    + n.groups.map((g) => `<h4>${esc(g.head)}</h4><ul>${g.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`).join('');
}

// Every version's notes, newest first (no newer than the running one): All of What's New… on the start screen.
export function allNotesHtml(running) {
  return notesUpTo(running).map(whatsNewHtml).join('<hr>');
}

// The start screen's What's New: the newest `count` versions with notes (no newer than the running one),
// a line each for their groups (a group's `short`, or its heading alone).
export function homeNewsHtml(running, count = 2) {
  return notesUpTo(running).slice(0, count).map((v) => {
    const n = WHATS_NEW[v];
    return `<span class="hn-ver">${esc(v)}</span>${n.intro ? `<p class="hn-intro">${esc(n.intro)}</p>` : ''}<ul>${n.groups.map((g) => `<li><b>${esc(g.head)}</b>${g.short ? `: ${esc(g.short)}` : ''}</li>`).join('')}</ul>`;
  }).join('');
}

// The newest version with notes that is no newer than the running one (for Help › What's New).
export function latestNotes(running) {
  return notesUpTo(running)[0] || '';
}
// The versions with notes no newer than the running one (all of them if it isn't known), newest first.
function notesUpTo(running) {
  return Object.keys(WHATS_NEW).filter((v) => !running || versionAtMost(v, running)).sort((a, b) => (versionAtMost(a, b) ? 1 : -1));
}
// Is version a the same as b or older? Compared as numbers, so a leading zero changes nothing ("2026.12.02" is 2026.12.2).
export function versionAtMost(a, b) {
  const num = (v) => v.split('.').map(Number);
  const x = num(a), y = num(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return true;
}
