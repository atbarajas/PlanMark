// Words spell check knows besides the dictionary: construction and plan-sheet words and the
// abbreviations used on plans, specs and in project paperwork (California public works included),
// so notes like "VERIFY TYP CMU WALL PER RFI 12" aren't covered in red.
//
// Abbreviations are written in capitals: they're accepted in capitals only ("RFI", and "RFIs" for
// more than one), so a lower-case typo that happens to spell one is still caught. Plain words are
// written in lower case: they're accepted as typed, Capitalized or in CAPITALS.

export const ABBREVIATIONS = `
AB ABC AC ACI ACP ADA ADDL AFF AFG AGG AHJ AISC ALT ALUM ANSI APPROX APWA ARCH ASI ASTM AWS AWWA AASHTO
BFP BLDG BLK BLKG BM BMP BO BOC BOF BOS BOT BOW BRG BSMT BTWN BW
CB CBC CCD CCTV CEC CEQA CF CFC CGS CIDH CIP CJ CL CLG CLR CMC CMP CMU CO COL CONC CONN CONST CONT CONTR COR CPC CPM CPVC CSLB CT CTR CTSK CY
DBE DBL DEMO DEPT DET DF DI DIA DIAG DIM DIP DIR DIV DN DS DSA DVBE DWG DWGS
EA EC EF EG EIR EJ EL ELEC ELEV EMT ENGR EOR EP EQ EQUIV ES EST EW EWC EXIST EXP EXT
FD FDC FE FF FFE FG FH FIN FL FLR FND FOC FOF FOM FOS FRP FS FT FTG FUT GA GALV GB GC GFCI GL GMP GR GWB GYP
HB HC HCAI HDPE HDR HM HMA HORIZ HP HR HT HVAC HWY ICV ID IE IFB IN INCL INFO INSUL INT INV IOR IQA
JB JT LAPG LAPM LD LF LLV LS LT LVL MAX MBF MECH MEP MFR MH MIN MISC MO MTL MTD MUTCD NIC NOC NOI NOM NPDES NTP NTS
OA OC OD OFCI OGFC OH OPNG OPP OSB OSHA OSHPD PC PCC PCO PE PERF PL PLA PLYWD PM POB POC PRC PRCP PREFAB PROP PSF PSI PSL PT PVC PVI PVMT
QA QAP QC QSD QSP QTY RA RCP RD REF REINF REQD RET REV RFI RFP RFQ RHMA RM RO ROW RPM RR RS RT RW
SAN SBE SCHED SD SDMH SE SECT SF SHT SHTG SIM SLB SOG SOV SPEC SPECS SQ SS SSMH SSPWC ST STA STD STL STOR STRUCT SUSP SW SWPPP SY SYM
TA TB TBD TBM TBR TC TCP TEMP TG TH THK TIA TOC TOF TOS TOW TPO TS TW TYP UBC UDBE UG UNO UON UTIL VCP VERT VIF VMS VTR
WC WD WH WP WR WS WT WV WWF WWM XFMR
`.trim().split(/\s+/);

export const CONSTRUCTION_WORDS = `
abutment abutments anchorage asbuilt asbuilts backfill backfilled backfilling backflow baseplate baseplates
bioretention bioswale bioswales blockout blockouts bollard bollards breakline breaklines
caltrans catchbasin catchbasins caulked caulking chamfered cleanout cleanouts closeout closeouts
constructability coping coring cripple cripples crosswalk crosswalks culvert culverts cutback
delineator delineators demo demobilization demolish downspout downspouts drywall dowel doweled dowels
drainline embedment embedments endwall endwalls epoxied escutcheon expansion
fasteners fiberglass firestop firestopping firestops flagger flaggers flashings formwork footings
gabion gabions galvanized geogrid geogrids geomembrane geotextile geotextiles glulam glulams greenbook
grout grouted hardscape headwall headwalls holddown holddowns hydroseed hydroseeding
infill invert inverts joist joists jumping kicker kickers lagging lintel lintels
millwork mobilization mudsill mudsills nonshrink outfall outfalls overexcavate overexcavation
pavers plumbness pothole potholed potholing powerwash precast prequalified punchlist punchlists
rebar rebars recompact recompacted redline redlined redlines regrade regraded regrading
reroute rerouted restripe restriping riprap roadbed sawcut sawcuts sawcutting scarify scarified
scupper scuppers shiplap shoring shotcrete signage sitework sleeper sleepers slurry soffit soffits
sono sonotube spandrel stormwater stormdrain striping stubout stubouts subbase subcontract subgrade
submittal submittals substantial superintendent tackcoat topsoil trenching trenchless
underdrain underdrains underlayment unistrut uplift waterstop waterstops waterproofing weephole
weepholes wingwall wingwalls wainscot wheelstop wheelstops xeriscape
`.trim().split(/\s+/);
