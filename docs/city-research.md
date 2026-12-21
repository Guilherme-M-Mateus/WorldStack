# City generator research brief (data-table oriented)

Purpose: numbers a procedural medieval-to-early-modern city generator can encode as tables.
Legend for the **Src** column / tags: `[R]` = S. John Ross, directly read from the PDF; `[W]` = read from a cited web page; `[E]` = editorial estimate / synthesis from general historical-geography knowledge, NOT verified against a cited page in this research pass. Treat `[E]` values as tunable defaults, not facts. Where a source figure is a game heuristic (Ross), it is a heuristic derived from the 1292 Paris tax roll, not a census.

Primary sources used (read this session):
- Ross, "Medieval Demographics Made Easy": https://www.martinralya.com/wp-content/uploads/2021/05/Medieval-Demographics-Made-Easy.pdf
- Christaller (Central place theory): https://en.wikipedia.org/wiki/Central_place_theory
- Bastides: https://en.wikipedia.org/wiki/Bastide
- Town walls: https://en.wikipedia.org/wiki/Town_wall
- Burgess model: https://en.wikipedia.org/wiki/Concentric_zone_model
- Hippodamus: https://en.wikipedia.org/wiki/Hippodamus_of_Miletus
- Roman castra: https://en.wikipedia.org/wiki/Castra
- Settled area vs population in 173 early-14th-c. European cities (PLOS ONE): https://pmc.ncbi.nlm.nih.gov/articles/PMC5051806
- Colchester 1523-25 social structure (VCH): https://prod.british-history.ac.uk/node/15137
- Sjoberg pre-industrial city (summary hits): https://www.journals.uchicago.edu/doi/10.1086/221603
- Vitruvius, tower spacing (bowshot): https://cts.perseids.org/read/latinLit/phi1056/phi001/perseus-eng1/1.5.2-1.5.4
- Southampton walls: https://wikipedia.com/wiki/Southampton_Town_Walls
- Cog/harbour notes: https://en.wikipedia.com/wiki/Kogge ; https://researchframeworks.org/maritime/high-to-post-medieval-1000-to-1650/

Not reachable/verified: Hoyt sector and Harris-Ullman details (only from general knowledge, tagged `[E]`), Kostof (not fetched), most per-hectare and house-footprint figures (tagged `[E]`).

---

## 1. Settlement tiers

Sources: Ross [R]; PLOS ONE scaling study [W].

| Tier | Pop. range | Typical | Area (ha) `[E]` | Density p/ha `[E]` | Persons/household `[E]` | Notes |
|---|---|---|---|---|---|---|
| Isolated farm / thorp | 5-30 | 10 | 0.5-2 | 5-10 | 5-6 | Ross lumps itinerants and single dwellings into the rural remainder [R] |
| Hamlet | 20-80 | 50 | 3-8 | 8-15 | 5 | `[E]` below Ross's village floor |
| Village | 20-1,000 [R] | 50-300 [R] | 5-40 | 10-30 | 4.5-5 | No year-round market; Ross: thousands per kingdom [R] |
| Large village / market village | 300-1,000 | 500 | 20-50 | 15-30 | 4.5-5 | seasonal/weekly market `[E]` |
| Small town | 1,000-3,000 | 2,000 | 20-60 | 40-80 | 4.5-5 | Ross town 1,000-8,000, typical ~2,500 [R]; walled only if important/threatened [R] |
| Large town | 3,000-8,000 | 5,000 | 50-120 | 60-110 | 4.5-5 | `[E]` |
| City | 8,000-12,000 [R] | 10,000 | 90-200 | 80-130 | 4.5-5.5 | universities mostly here [R] |
| Big city (supercity) | 12,000-100,000 [R] | 30,000 | 200-600 | 100-200 | 5-6 | London 25-40k, Paris 50-80k, Genoa 75-100k, Venice 100k+ [R] |
| Metropolis | 100,000-200,000+ | 150,000 | 600-1,500 | 150-300 | 5-6 | Moscow 15th c. >200k [R]; early-modern Paris/London/Naples `[E]` |

Scaling law [W]: settled area A ~ k * N^0.71 (pooled 173 cities, 95% CI 0.66-0.77; France/Belgium 0.79, England 0.73, Germany 0.75, N. Italy 0.72), prefactor k ~ 0.05-0.12 (ha per person^0.71, from the paper's text). Implication: density grows ~N^0.29 (bigger cities are denser). Use as: `area_ha = k * pop^0.714` with k ~ 0.08 default; check: pop 10,000 -> ~ 0.08*10000^0.714 = ~58 ha at k=0.08 (low end; use k up to 0.12 -> 87 ha). Typical walled enclosures 50-200 acres (~20-80 ha) for ordinary towns `[W search snippet]`.
Walled vs settled [W]: Bristol c.1300 walled 55 ha, settled 130 ha incl. suburbs (suburbs > half the footprint); Carcassonne chosen as 68 ha. Walls constrain growth and make cities much denser (walled N. Italian cities).

Rural/urban split:

| Era / setting | Urban share of pop. | Farming share | Src |
|---|---|---|---|
| Ross example kingdom (many towns) | ~3% in towns+cities | ~97% rural | [R] |
| Early medieval, pre-Crusades | 1-3% | ~95% | [E] |
| High medieval (1300), W. Europe | 5-10% | 80-85% | [E] |
| Northern Italy / Low Countries | 20-30% | 55-65% | [E] |
| Early modern (1600) | 8-15% (NW Europe), up to 30% Low Countries | 70-80% | [E] |
| Fantasy frontier | <1% | >98% | [E] |

Kingdom-level generators [R]:
- Rural density: 30-120 p/sq mi (12-46 p/km2); default roll 6d4 x 5 (avg ~75). Reduce multiplier x5 -> R (d8, capped 5) for backward realms. France 14th c. just over 100/sq mi, Germany ~90, British Isles lowest.
- Cultivated land supports ~180 people / sq mi.
- Largest city pop = sqrt(kingdom pop) * (2d4+10) (avg 15). 2nd city = 2d4 x 10% of largest; each next = 2d4 x 5% of previous (avg 25%) until < 8,000.
- Towns count = cities x 2d8 (avg 9). Raise +50% near Renaissance; sharply lower pre-Crusades (one list of 10-40% decays). Town charters multiplied ~10x 11th-13th c. [R]
- Example: 6.6M pop, 5 cities, 45 towns, ~1 urban center per 1,800 sq mi [R].
- Castles: 1 active per 50,000 people; ruins = (pop/5,000,000) * sqrt(age years); 75% in settled areas [R].
- Livestock ~2.2x human pop, >=2/3 fowl [R]. 1 university per 27.3M people [R].
- Hex area: (width*0.9306)^2 (30-mile hex ~ 780 sq mi) [R].

Spacing hierarchy (Christaller) [W]:

| Parameter | k=3 market | k=4 transport | k=7 administrative |
|---|---|---|---|
| Structure | hex lattice; each higher centre owns 1 + 6*(1/3) lower | 1 + 6*(1/2) | nested; lower areas fully enclosed |
| Settlements per tier ratio | 3x more per tier down | 4x | 7x |
| Placement | maximises customers | on roads between higher centres | political boundaries |

Rule: a town at tier t has ~k satellites at tier t-1; distance between same-order centres grows by sqrt(k) per tier (sqrt3 = 1.73, 2, sqrt7 = 2.65). Village-to-village 1-2 miles [R]; daily travel ~30 miles by road [R]; market-town spacing ~ 10-15 km (7 mi) = walking round trip in a day `[E]`.

---

## 2. Support values (pop per establishment)

Source: Ross SV list [R], taken from the Paris tax roll of 1292. Count = pop / SV (fractional = probability). Local variation: SV x (1 + (4d4 - 10) * 0.10) [R].

### 2.1 Trades and services (Ross [R], all 52 entries)

| Business | SV | Business | SV |
|---|---|---|---|
| Shoemakers | 150 | Butchers | 1,200 |
| Furriers | 250 | Fishmongers | 1,200 |
| Maidservants (employment) | 250 | Beer-sellers | 1,400 |
| Tailors | 250 | Buckle makers | 1,400 |
| Barbers | 350 | Plasterers | 1,400 |
| Jewelers | 400 | Spice merchants | 1,400 |
| Taverns / restaurants | 400 | Blacksmiths | 1,500 |
| Old-clothes dealers | 400 | Painters | 1,500 |
| Pastrycooks | 500 | Doctors (licensed total SV 350*) | 1,700 |
| Masons | 500 | Roofers | 1,800 |
| Carpenters | 550 | Locksmiths | 1,900 |
| Weavers | 600 | Bathers (bathhouse keepers) | 1,900 |
| Chandlers | 700 | Ropemakers | 1,900 |
| Mercers | 700 | Inns | 2,000 |
| Coopers | 700 | Tanners | 2,000 |
| Bakers | 800 | Copyists (scribes) | 2,000 |
| Watercarriers | 850 | Sculptors | 2,000 |
| Scabbardmakers | 850 | Rugmakers | 2,000 |
| Wine-sellers | 900 | Harness-makers | 2,000 |
| Hatmakers | 950 | Bleachers | 2,100 |
| Saddlers | 1,000 | Hay merchants | 2,300 |
| Chicken butchers | 1,000 | Cutlers | 2,300 |
| Pursemakers | 1,100 | Glovemakers | 2,400 |
| Woodsellers | 2,400 | Woodcarvers | 2,400 |
| Magic shops (ingredients, scroll paper) | 2,800 | Booksellers | 6,300 |
| Bookbinders | 3,000 | Illuminators | 3,900 |

Caveat: the PDF's two columns were reconstructed from text order; the number sequence is Ross's, the alignment of names to numbers follows list order (26 + 26 entries both counts matched). *Ross: doctors total SV 350 counts all practitioners; 1,700 is licensed doctors.
Not in Ross, so `[E]` (added to reach ~40+ services): moneylender/banker ~2,500-5,000; notary/scribe-lawyer 650 for "advocates" [R]; apothecary 2,000-3,000; goldsmith 1,500-2,500 (overlaps jewelers); armourer/weaponsmith 3,000-6,000; clockmaker 15,000+; glazier 3,000; miller 600-1,200 (rural: 1 per village); brewer 300-500 (ale-wives much denser); cobbler/cordwainer overlap shoemaker.
Ross rules [R]: 1 noble household per 200 pop; 1 lawyer per 650; 1 clergy per 40; 1 priest per 25-30 clergy; place of worship ~1 per 400 if dominant faith (many small ones if plural); 1 law officer per 150 (slack city: per 300).
Small-settlement rule [R]: below 1 expected unit the value is a probability (village of 400: 0.2 inn, 1 tavern); a village inn is smaller than an urban one. Ports raise fishmongers etc.

### 2.2 Civic, religious, security (all `[E]` except Ross-sourced rows)

| Building | Threshold / support | Notes |
|---|---|---|
| Chapel | 100-300 | hamlet/village shrine; manor chapel |
| Parish church | 400 per place of worship [R]; real English parishes ~300-1,000 | towns: 1 per ~500-1,000 (urban parishes smaller) |
| Collegiate/great church | 5,000+ | |
| Cathedral | 1 per diocese (seat city 5,000+; typically 10k+) | bishop's seat; 1 per 20-100k diocese pop |
| Monastery/abbey | 1 per 4,000-8,000 regional; towns of 3,000+ host friary (1-4 orders) | friars cluster in 5,000+ towns |
| Convent | ~half the monastery rate | |
| Guardhouse/watch post | 1 officer per 150 [R]; 1 watch post per ~600-1,000 pop or per ward | |
| "1 central + N district stations" | central station at civic centre when pop > 3,000; + 1 district post per 800-1,500 people or per ward/gate cluster; a gate post at every gate | design rule `[E]` |
| Garrison | fortress 1 soldier per 20-50 civilians in frontier towns; castle-town garrison 20-200 | `[E]` |
| Active castle | 1 per 50,000 regional [R] | |
| Courthouse / moot hall | town 2,000+ | manorial court in villages |
| Jail / gaol | 1,500+ (lockup room); dedicated jail 3,000+ | |
| Town hall / guildhall | 2,000+ (charter towns) | |
| Market hall / market cross | weekly market 500-1,500; permanent hall 3,000+ | market square at any chartered town |
| Hospital / almshouse | 1 per 3,000-5,000 (St John, leper house outside walls) | lepers beyond gates |
| School | song school at parish/cathedral 2,000+; grammar 5,000+ | |
| University | 1 per 27.3M pop [R]; sited in cities 8-12k [R] | |
| Bathhouse | 1 per 1,900 (bathers SV) [R] | |
| Granary | 1 per 2,000-4,000; ports/capital more | |
| Mill | 1 water mill per ~300-600 rural pop; town 1 per 2,000 | |
| Warehouse | trade hubs 1 per 500 | |
| Customs house | port/frontier town 3,000+ or toll bridge | |
| Mint / bank | capital or 20,000+ | |

Central-place link [W]: low-order goods (bakery) everywhere; high-order (jewellery, bookbinding SV 3,000, booksellers 6,300) only in larger tiers; each tier bundles the lower tier's functions.

---

## 3. Entertainment and leisure

Mostly `[E]` rules of thumb; taverns/bathers/inns from Ross [R].

| Venue | Support / rule | Notes |
|---|---|---|
| Tavern / restaurant | 1 per 400 [R] | tavern-per-pop is far denser than inns; ale-houses in Tudor towns often 1 per 100-200 `[E]` |
| Inn | 1 per 2,000 [R] | along roads/gates; coaching inn on high roads |
| Wine-seller / beer-seller | 900 / 1,400 [R] | |
| Bathhouse (stews) | 1 per 1,900 [R] | often doubled as brothel in late medieval towns `[E]` |
| Brothel (licensed stews) | 1 per 3,000-5,000; ports/garrison x2-3 | near bridges, edge or outside walls, ports, army |
| Gambling den | 1 per 3,000-6,000; ports/garrison x2 | back rooms of taverns |
| Theatre / playhouse | permanent: 15,000+ (Elizabethan London ~200k had several); inn-yard stages 3,000+; strolling players in all market towns | `[E]` |
| Arena / amphitheatre | Roman/late-antique style: 5,000+ per 10k seats; fantasy gladiator pit 10,000+ | |
| Tilting yard / lists | castle-towns, capitals | |
| Park / garden | private gardens for rich; public greens/commons 1 per ward; bowling alley 5,000+ | |
| Festival ground | market square / commons / outside-gate fairground; large fairs at hubs (Champagne fairs, 6 per year) | |
| Guild hall | 1 per major guild; guilds present when pop >= 2,000-3,000 (craft guilds ~ 1 per 5-10 trades) | town hall merges at <5,000 |
| Fair / market | weekly market for every chartered town; annual fair for 5,000+ and crossroads | |

---

## 4. Economic profiles

Rule: multiply the Ross SV table by a role modifier (SV x multiplier^-1), e.g. in a port fishmongers x2 density (SV x 0.5). `[E]` multipliers, the Ross advice (port = more fishmongers; adjust local SV to prominent crafts) is `[R]`.

| Role | Dominant sectors | Density x | Extra buildings | Export goods |
|---|---|---|---|---|
| Farming (village/market town) | grain, livestock | bakers/millers x1, smiths x1, inns x0.5 | mills, granary, barns, tithe barn, village green, manor | grain, wool, cheese, hides |
| Mining | ore, smelting | smiths x3, masons x1.5, taverns x2, bathers x0.5, carpenters x2 | mine heads, smelter, forge-halls, assay office, shanty housing | iron, copper, silver, lead, salt, stone, coal |
| Fishing | fish, boats | fishmongers x4, ropemakers x4, coopers x2, chandlers x2, taverns x1.5 | drying racks, smokehouses, net lofts, slip, fish market, small quay | dried/salted fish, oil, fish-meal, sailcloth |
| Trade hub (crossroads, river) | merchants, banking | mercers x2, moneylenders x3, inns x3, warehouses x3, scribes x2 | market hall, customs house, caravanserai/fondaco, weigh-house, fair ground | re-exports (spice, cloth, wine, salt, furs) |
| Port | shipping | inns x2, taverns x2, fishmongers x2, ropemakers x4, sailmakers, chandlers x2, brothels x2 | quays, docks, shipyard, customs, warehouses, lighthouse, crane | timber, wine, salt, wool, cloth, grain |
| Manufacturing / crafts | cloth, metal, leather | weavers x3, dyers/bleachers x3, tanners x2, tailors x1.5 | fulling mills, dye works, tenter fields, guild halls | cloth, leather, metalwork, glass, ceramics, paper |
| Religious / pilgrimage | cult, hostels | clergy x4 (1 per 10-20), inns x3, scribes/copyists x3, candle (chandlers) x3 | cathedral/abbey, hospitals, pilgrim hospices, relic market, scriptorium | candles, books, relics, wax, wine (monastic) |
| Military / fortress | garrison | smiths x2, armourers x5, saddlers x3, taverns x2, brothels x2, bakers x1.5 | barracks, armoury, stables, parade ground, citadel, watch posts x3 | arms, horses |
| Administrative capital | court, law | lawyers x3 (650 -> ~200), scribes x3, jewelers x2, tailors x2, nobles x3 (1 per 70) | palace, courthouse, mint, archive, town houses of nobles, hospital | services, luxury goods (consumes more than it exports) |
| University town | students | copyists x3, booksellers x3, taverns x2, inns x1.5 | colleges, libraries, lecture halls | manuscripts, graduates |

Role-to-export-to-building map (for place/production tables):

| Export | Implies buildings |
|---|---|
| Grain/flour | mills, granaries, bakers, barns |
| Wool/cloth | sheep fairs, fulling mill, dye works, weavers' halls, tenter yards (open ground) |
| Hides/leather | tanneries (downstream), fell-mongers, cobblers/saddlers |
| Salt/fish | saltpans, smokehouses, drying yards, barrel works |
| Iron/steel | smelter, forges, charcoal yards, smithies, cutlers |
| Timber | sawpits, ship yards, wood yards |
| Wine | cellars, coopers, wine wharf |
| Stone | quarry, masons, lime kilns |
| Salt/spice/luxury | warehouses, customs, moneylenders |

---

## 5. Ports

Ship-draught data is thin in the sources found; depths below are `[E]` from general maritime-archaeology knowledge. Cogs had flat bottoms and could settle on the harbour bed on a falling tide [W search hit, Kogge]. A Dutch IJssel cog was found in ~3.5 m (2 fathom) of river water [W search hit]. Large ships (carracks) were often too big to go alongside and anchored offshore, served by lighters [W search hit].

| Class | Pop. served | Trade volume | Depth at berth (m) `[E]` | Typical vessels | Facilities |
|---|---|---|---|---|---|
| Fishing landing / beach | 50-500 | local | 0-1 (beach), 1-2 | open boats, 5-12 m | beach, hard, drying racks, net lofts, shrine |
| Small harbour / river quay | 500-3,000 | regional coasting | 1.5-3 | barges, small cogs, 20-60 t | timber quay/pier, 1-3 warehouses, slip, small crane (hand), beacon/lantern |
| Commercial port | 3,000-20,000 | national/Hanse | 3-5 | cogs, hulks, 100-250 t | stone quays 100-500 m, 5-20 warehouses, treadwheel crane, customs house, shipyard (1-2), sailmakers, ropewalk, harbour chain |
| Major deep-water port | 20,000+ | international | 5-8+ (dredged), anchorage 8-12 | carracks/galleons 300-1,000 t, galleys | moles/breakwaters, multiple basins, several cranes, 20-100 warehouses, arsenal/yard (several), lighthouse, customs + toll house, merchant colony quarters (fondaci), lazaretto |
| Naval base / arsenal | any | state | 5-10+ | war galleys, galleons | arsenal/dry docks/slips, ropewalk, gun foundry, victualling yard, naval hospital, barracks, boom chain, fortified entrance |

Scaling rules `[E]`:
- Quay length (m) ~ 0.05 * pop for commercial ports; major ports 0.03-0.05 * pop.
- Warehouses ~ 1 per 500 pop in trade hubs; piers: 1 per 1,000 pop for small harbours.
- Shipyard: 1 per 5,000 in ports; lighthouse 1 per major port and 1 per dangerous coast every ~50-100 km.
- Port classes bias Ross SVs (see 4): ropemakers (1,900), fishmongers (1,200), chandlers (700), coopers (700) halve or better.
- Siting: river mouths, sheltered bays, estuaries, tidal docks need quay walls on firm ground; silted harbours push quays downstream over time `[E]`.
- Harbour defences: chain/boom + two flanking towers; mole-end tower.

### 5.1 How ports were laid out

| Setting | Layout | Src |
|---|---|---|
| River port | A continuous quay wall (timber, later stone) on the town bank only, built out into the river in stages. Ships moor **alongside** the quay, parallel to the current, often two abreast; few or no long piers. Small cut-in docks (hithes/inlets) for berthing. Cranes stand at quay ends. Open-fronted warehouses line the quay across a quay street; the quayside also works as a market. | [W] Roman London port, Bristol cranes 1577, Chester inlets, London hithes |
| Bridge | Seagoing ships stop below the first bridge (the "pool"); only barges go above it. The quay stops short of the bridge abutments and keeps the bridgehead road clear. | `[E]` (London Pool) |
| Sea harbour | A sheltered basin: natural bay improved with one or two moles/breakwaters leaving a narrow entrance (e.g. a 270 × 150 m basin with a 90 m mouth). Main quays line the inner shore, backed by warehouses; a few short jetties inside the basin; lighthouse or tower at the mole head; big ships wait at anchor outside in the roads. | [W] ancient port structures, Crete moles |
| Fishing / landing | Boats hauled up on a beach or hard, one jetty, net racks; no quay wall. | `[E]` |
| Shipyards | Slipways on open beach or bank outside the main basin, usually at the downstream end. | `[E]` |

Sources: thehistoryoflondon.co.uk/the-port-of-roman-london, museums.bristol.gov.uk (narratives irn 2811), ostia-antica.org/harbours/crete-moles.htm, ancientportsantiques.com "Ancient Port Structures".

---

## 6. Walls and fortifications

Sources: [W] Town wall page; Vitruvius; Southampton; Bastide page; Roman castra page.

| Type | Era | Material | Height / thickness | Notes |
|---|---|---|---|---|
| Palisade + ditch | any, frontier/early | timber, earth | 3-5 m / 0.5 m; ditch 2-4 m | cheap; rebuilt every 10-20 years `[E]`; "simple palisades or earthworks" [W] |
| Earthwork rampart | 800-1200 | earth + timber facing | 3-8 m / 6-15 m base | `[E]` |
| Stone curtain wall | 1100-1500 | stone, rubble core, limestone mortar [W] | 6-12 m high; medieval Europe ~2 m (very thick ~2.5 m) [W]; Roman ~10 m high, 1.5-2.5 m thick; Servian 6-10 m high, 3.6-4 m thick [W] | Philo: 4.5 m resists ancient siege engines [W] |
| Concentric (double wall / inner + outer) | 1250-1500 | stone | outer 6-9 m, inner 10-14 m | Constantinople, Carcassonne (68 ha [W]) |
| Bastion / star fort | 1500-1700 | earth-backed brick/stone, low | 5-10 m, ramparts 15-30 m deep | angle bastions every ~200-300 m `[E]`; after gunpowder |
| Chinese rammed-earth/brick | 1000-1600 | rammed earth, brick facing | Ming prefectural 5-10 m top, 10-20 m base [W] | |

Tower and gate numbers:

| Item | Value | Src |
|---|---|---|
| Tower interval | <= one bowshot (~ Vitruvius); practical 30-60 m between towers (flanking fire, arrow range ~ 100-200 m effective) | [W] Vitruvius, `[E]` metres |
| Typical stone wall tower spacing | 60-100 m (Southampton: 2 km wall, 29 towers, 8 gates -> ~70 m avg) | [W] |
| Plain-wall 200 ft spacing | ~60 m | [W] search hit |
| Gates | Southampton 8, Cardiff 5, Beaumaris 3 | [W] |
| Gate count rule | 2-3 gates small town (<=3,000); 4 (<=10,000), 6-8 (<=30,000), 8-12 big city; Roman camp 4 main (2-6 variable) [W] | `[E]` fit |
| Wall length | perimeter of a circle of area A: L = 3.54 * sqrt(A); a 50 ha town -> ~2.5 km; 25 ha -> ~1.8 km; 1 tower per 70 m | `[E]` geometry |
| Water barrier | rivers/coast form part of enceinte [W] | |
| Roman intervallum | clear strip inside wall ~ sqrt(area)/16 [W] | |
| Camp barrack block | 30-100 m x 7-15 m [W] | |

Triggers `[E]` synthesis plus [R]: walls only if "politically important and/or frequently threatened" [R]; additional triggers: charter/murage rights, wealth (cost ~ 100-300 x annual income of a town), recent raid history, border/coast, frontier or monsters (more isolated settlements huddle behind walls [R]), cities > 8,000 usually have them in contested lands. Cities that grew built a new wall further out and kept the older one visible [W].
Suburbs [W]: Vorstädte (suburbs) often hold poorer residents and noxious trades; sometimes got their own walls. Bristol c.1300: 55 ha walled, 130 ha settled.
Population rule: walled-share of settled area falls from ~100% (small/new) to ~40% (old, growing) `[W/E]`.
Bastides [W]: founded unwalled under 1229 Treaty of Paris; walls added later by tax or labour; many unwalled ones destroyed at start of the Hundred Years' War.
Gunpowder `[E]`: after c. 1500 add bastions, lower thicker walls, glacis; older medieval towers get gun-ports or are cut down.

---

## 7. Housing

Mostly `[E]`; Bastide lot [W]; Hippodamian block [W]; Tudor wealth shares [W].

| Wealth class | House type | Footprint (m2, ground) | Storeys | Typical materials | Persons / hhd |
|---|---|---|---|---|---|
| Destitute | hovel / lean-to / shared room | 10-20 | 1 | wattle-daub, turf, thatch, scrap | 3-6 (plus lodgers) |
| Poor (labourer, wage earner) | cottage, one/two rooms | 20-40 | 1-1.5 | wattle & daub; timber frame; thatch; peasant stone (rubble) where stone cheap | 4-6 |
| Peasant farmer | longhouse / farmhouse | 40-80 (longhouse 12-25 m x 5-6 m) | 1 | timber/cruck, stone in uplands; byre at one end | 5-7 |
| Artisan | burgage townhouse, narrow, 1 shop room | 30-60 plot-frontage 4-6 m | 2-3 | timber frame, jettied upper storeys | 4-6 + apprentices |
| Merchant | burgage house + hall + warehouse/yard | 60-150 on plot 6-12 m x 25-60 m | 3-4 | timber frame / brick / stone ground floor | 6-10 + staff |
| Gentry / patrician | town mansion, courtyard | 150-500 | 2-4 | stone, brick, tile roof | 10-25 |
| Noble / palace | palace / castle residence | 500-5,000+ | 2-5 | dressed stone, slate/lead | 30-300 |

Reference lots [W]: bastide lot 8 x 24 m (192 m2), main streets 6-10 m, alleys 5-6 m (some 2-2.5 m), square 50-55 m side, 10 to ~3,000 lots; a surviving 5-bay medieval house with ~11 m frontage on 1.5 plots [W search hit]; Hippodamian neighbourhood blocks ~2,400 m2 with two-storey houses [W]. English medieval house: three-unit open-hall plan, jettied wings at first floor, many townhouses trading from two storeys [W search hit].

Materials by resource `[E]`:

| Local resource | Wall material | Roof |
|---|---|---|
| Woodland | timber frame + wattle/daub or brick infill | thatch -> tile (city fire regs after fires) |
| Clay plain | brick (fired late medieval; Low Countries early) | tile |
| Limestone/sandstone/upland | rubble/ashlar stone | slate or stone slabs |
| Treeless/desert | mud brick, rammed earth | flat roofs |
| Fire-prone dense cities | stone/brick party walls and tile roofs required for wealthy; poor keep thatch | |
Rule: wealth > resource: stone ground floor with timber above is the mid-wealth hybrid; fire laws push thatch -> tile in cities > 5,000.

Wealth-class shares (population, urban; tunable by role) `[E]` bracketing the Tudor evidence [W]:

| Class | Share | Evidence |
|---|---|---|
| Elite (nobility, great merchants, patricians) | 1-3% | Colchester 1523-5: 9 taxpayers at >= 100 pounds (<1%) held ~30% of taxable wealth [W]; Ross: 1 noble household per 200 (0.5%) [R] |
| Wealthy/upper (merchants, guild masters, clergy, lawyers) | 8-12% | |
| Middling (journeymen, shopkeepers, craftsmen) | 30-40% | |
| Poor labourers/servants | 45-50% | Colchester: 49% of taxpayers assessed on wages [W] (not all poor) |
| Destitute/vagrant/beggars | 5-10% | |
Clergy: 1 per 40 [R] (2.5%); watchmen 1 per 150 [R].

---

## 8. Layout and morphology

### 8.1 Pattern catalogue

| Pattern | Occurs when | Geometric signature | Examples/src |
|---|---|---|---|
| Organic / radial | grew without plan around a church, castle or market over centuries; flat or gently sloped | irregular blocks, radial roads converging on market/gate, ring road along old wall, tight crooked alleys 2-4 m | most medieval towns `[E]`; Sjoberg's pre-industrial epicentre with elite district [W summary] |
| Grid / planned | colonial/new foundations, military, reorganised after fire | orthogonal blocks, uniform plots; bastide plots 8 x 24 m, streets 6-10 m, square 50-55 m [W]; Hippodamian ~2,400 m2 blocks with sacred/public/private zones [W] | Bastides ~700 founded 1222-1372 [W]; Hippodamian cities |
| Roman castrum (rectangle) | military origin, later city | rectangle ~ 3:2, 4 gates, cardo + decumanus axes crossing at forum, rectangular insulae | 2-6 gates [W] |
| Linear / street village | along a road, river, or dyke | single street (width 15-30 m triangular green), long thin plots | `[E]` |
| Concentric / ring | walls re-built outward in rings, or concentric defence | successive arcs of walls/roads, old wall = ring street, newest at outside | Burgess (CBD > transition > working-class > middle-class > commuter) [W]; Cologne, Paris-like growth `[E]` |
| River-split | town on both banks, bridge(s) | bridge head markets; one bank higher; island ("Cite") citadel | Paris, Prague, Florence `[E]` |
| Hilltop / acropolis | defensible high ground, rock/mountain | spiral/contoured roads; upper citadel, lower town on terraces | Carcassonne (68 ha) [W], Greek acropolis |
| Castle-town | town founded below a lord's castle | castle at high end; main street leads from castle gate to market; burgage plots on both sides | `[E]` Conwy/Beaumaris type |
| Port/waterfront | coastal | crescent wrapped around harbour; quay street parallel to shore | `[E]` |
| Multi-nuclei | large cities merging districts | several centres (cathedral, castle, port, market), each with local street fans | Harris-Ullman `[E]` |

Christaller [W]: network of towns is a hex lattice (k = 3, 4, 7).
Large population centres arise "from traffic": coasts, navigable rivers, overland routes; larger arteries -> larger towns; cities where several large arteries converge [R].

### 8.2 How terrain shapes the street net `[E]`

| Feature | Rule |
|---|---|
| River | town at ford/bridge/head of navigation; first bridge at the narrowest stable crossing; streets funnel to the bridge; later bridges every ~1-3 km; mills on weirs; waterfront on the outer bend (cut bank) for deep water, inner bend for landing |
| Slope | streets run along contours; cross streets as steps or switchbacks at > 8-10% grade; stairs at > 15%; main street follows the ridge; terraces at 2-5 m steps |
| Hill | acropolis/castle on summit, market on the lower shoulder, walls follow contour (irregular outline) |
| Coast | harbour in lee of headland; waterfront street; fishing quarter at the beach end; warehouses behind quay; tanneries/shambles at stream mouth downstream |
| Marsh | causeways, piles, dykes; linear development along dyke |
| Mountains / pass | linear town in valley floor, tolls and gate at narrow neck; walls across valley ("letzi") [W] |
| Island | citadel/cathedral on island; bridges |

### 8.3 Wealth geography

| Rule | Detail | Src |
|---|---|---|
| Centre | market square, parish church/cathedral, guildhall, merchants' houses (Colchester/Coventry: central wards wealthiest, wealth falls toward suburbs, outer wards held few merchants) | [W] search hit, `[E]` |
| High ground / upwind / upstream | elites, clergy, palaces (clean air, water) | `[E]` |
| Downstream/downwind | tanneries, dyers, butchers/shambles, slaughterhouses, fullers, glue-boiling, privies, lime kilns (Ross SV tanner 2,000, butchers 1,200, bleachers 2,100); smelters/forges downwind | `[E]` |
| Outside walls | suburbs (Vorstädte) with poor, noxious trades, lepers' hospital, fairgrounds, brothels, new-arrivals, gallows | [W] Town wall page |
| Ward by trade | trades cluster by street (cf. Sjoberg quarters by occupation/ethnicity [W summary]) | |
| Gates | inns, stables, farriers, saddlers (Ross saddler 1,000), customs | `[E]` |
| Waterfront | warehouses, merchants (rich), taverns/brothels (poor sailors) | `[E]` |
| Plot size gradient | merchants hold wide frontage near the market; labourers' small plots on the periphery | `[E]` |
| Alleys and courts | poor infill in back-lots of burgage plots (narrow courts) as density rises | `[E]` |

Density gradient: centre peak, falling to ~half at the edge; walled cities infill gardens first, then raise storeys; suburbs outside walls grow ribbon-like along roads and can equal or exceed the walled area (Bristol 55 ha inside / 130 ha total [W]).

---

## 9. Generator algorithm hints (summary)

1. Pick realm pop -> largest city = sqrt(pop) * (2d4 + 10) [R]; chain of cities; towns = cities * 2d8 [R].
2. City tier -> area = k * pop^0.71 (k 0.05-0.12) [W].
3. Role -> SV multipliers (section 4); counts = pop / (SV * mult) [R]; probability for <1.
4. Civic buildings from section 2.2; watch = pop/150 [R].
5. Walls if pop >= 2,500 and threat/wealth/politics; perimeter = 3.54 * sqrt(A) m; towers each ~60-70 m; gates by size (section 6).
6. Layout by origin/terrain (section 8); place church/market at centre, rich upstream/high, noxious trades downstream/downwind outside; poor to outer ring and suburbs.
7. Housing by wealth class (section 7); material from local resource and wealth.
8. Ports per class (section 5) if on coast/navigable river.

## 10. Gaps and cautions

- Per-hectare densities, civic-building thresholds, house footprints, port depths, wealth shares and role multipliers are `[E]`: reasonable defaults but not tied to a fetched source. Validate against Kostof "The City Shaped", Keene's Winchester/Bristol surveys, Hulton "Coventry and its People", and port archaeology before treating as historical fact.
- The 173-city dataset (S2 Appendix of the PLOS paper, https://pmc.ncbi.nlm.nih.gov/articles/PMC5051806) has actual areas and populations to calibrate section 1 densities.
- Hoyt (sectors of high-rent along transport lines) and Harris-Ullman (multiple nuclei) are summarised only from general knowledge; they are for industrial cities, so use only as layout flavour (wealthy sectors radiate along a river or road; noxious industry along rail/water).
- Ross's SV list is French (Paris 1292) and tilts to a luxury-craft city; scale for non-French cultures with the 4d4-10 local variance rule [R].
