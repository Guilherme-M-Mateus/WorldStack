"""Build the WorldStack art catalog. Without --out, report counts only."""
import argparse
import html
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

AGENT = "WorldStack-asset-bank/1.0"
MET = "https://collectionapi.metmuseum.org/public/collection/v1/"
COMMONS = "https://commons.wikimedia.org/w/api.php"
KINDS = "person creature animal place weather item scene".split()

# Each phrase doubles as its seed tags unless a row specifies different tags.
QUERIES = []


def add(kind, source, phrases):
    for phrase in phrases.split("|"):
        tags, _, query = phrase.partition("=")
        QUERIES.append((kind, tags, source, query or tags))


add("person", "aic", "european human portrait=French portrait|portrait|african human portrait=African portrait|middle eastern human=Persian portrait|south asian human=Indian prince|east asian human=Japanese actor|indigenous american human=American Indian portrait|nordic human=Norwegian portrait")
add("person", "aic", "knight|soldier|archer|king|queen|noble|merchant|blacksmith|farmer|fisherman|sailor|pirate|priest|monk|nun|wizard alchemist=alchemist|astrologer|witch|scholar|physician|musician bard=musician|dancer|hunter|thief|beggar|innkeeper|shepherd|servant|jester|executioner|child|young woman|old man|portrait armour=armor portrait|robe|veil|beard|crown")
# Wikimedia rows are full-text searches limited to public-domain bitmaps (structured data P6216 = Q19652).
add("person", "wikimedia", "elf=elf illustration|elf=elves fairy tale|dwarf=dwarf fairy tale illustration|dwarf=dwarfs Snow White illustration|gnome=gnome illustration|halfling little folk=Tom Thumb illustration|giant=giant fairy tale illustration|troll=troll John Bauer|troll=troll illustration|goblin=goblin illustration|orc brute ogre=ogre illustration|fairy=fairy Arthur Rackham|fairy=fairies illustration|mermaid=mermaid illustration|centaur=centaur engraving|satyr=satyr engraving|witch=witch illustration|wizard=wizard illustration|knight=knight illustration Howard Pyle|pirate=pirate Howard Pyle")
add("creature", "wikimedia", "dragon=dragon illustration|dragon=dragon engraving|demon devil=demon engraving|angel=angel engraving Doré|ghost=ghost illustration|skeleton death=danse macabre|griffin=griffin engraving|unicorn=unicorn illustration|sea serpent=sea serpent|witch familiar=witch cat illustration|giant animal=roc bird illustration|chimera=chimera engraving|basilisk=basilisk|harpy=harpy engraving|sphinx=sphinx illustration|werewolf=werewolf|vampire=vampire illustration|kraken=kraken|hydra=hydra engraving|cyclops=cyclops engraving")
add("place", "wikimedia", "castle=castle fairy tale illustration|dungeon=dungeon engraving|tavern=tavern interior painting|enchanted forest=forest John Bauer|ruins=ruins engraving Piranesi")
add("creature", "aic", "dragon|demon|devil|angel|ghost|skeleton death=skeleton|griffin|unicorn|sea serpent|witch familiar=witches|giant animal=monster|chimera|basilisk|harpy|sphinx|werewolf|vampire")
add("animal", "aic", "horse|wolf|bear|lion|boar|deer|owl|raven|eagle|snake|dog|cat|cattle|goat")
add("place", "aic", "city|village|castle|fortress|tavern inn interior=tavern|market|harbor|temple|cathedral|monastery|ruins|tomb|crypt|cave|dungeon prison=prison|library|throne room|bridge|road|forest|mountain|valley|river|lake|coast|sea|island|desert|swamp|jungle|plains|glacier|snow field|volcano|farm|mill")
add("weather", "aic", "storm|thunder lightning=lightning|rain|snow winter=snow|winter|fog|mist|sunset|sunrise|night moonlight=moonlight|night|clouds|rainbow|shipwreck storm=shipwreck|blizzard|heat drought=drought")
add("item", "met", "sword|dagger|axe|spear|bow|shield|helmet|full armour=armor|crown|ring|necklace|amulet|goblet|bottle potion=bottle|flask potion=flask|book|scroll|manuscript|map|key|lantern|candle|chest|coins=coin portrait|musical instrument=lute|musical instrument=drum|tools=hammer|clothing=robe|food=still life fruit|drink=drinking vessel|banner|ship model")
add("scene", "aic", "battle|feast|market day=market|ritual|procession|hunt|duel|festival|funeral|travel caravan=caravan|travel|banquet|siege|wedding")
add("person", "met", "samurai|Persian prince|Indian ruler|African king|warrior|alchemist|witch|giant|satyr|centaur")
add("creature", "met", "dragon|unicorn|demon|griffin|sphinx|angel|monster|ghost")
add("weather", "met", "storm|rain|snow|moonlight|sunset|mist")
add("scene", "met", "battle|hunt|procession|festival|feast")


def fetch(url, **params):
    headers = {"User-Agent": AGENT}
    if url.startswith("https://api.artic.edu/"):
        headers["AIC-User-Agent"] = AGENT
    if params:
        url += "?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(url, headers=headers)
    for attempt in range(4):
        if url.startswith(MET):
            time.sleep(.05)
        if url.startswith(COMMONS):
            time.sleep(1)
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                return json.load(response)
        except (OSError, ValueError) as error:
            if isinstance(error, urllib.error.HTTPError):
                error.close()
            status = getattr(error, "code", 500)
            if attempt == 3 or (status < 500 and status not in (408, 429)):
                raise
            time.sleep(10 * (attempt + 1) if status == 429 else 2 ** attempt)


def clean(value):
    return " ".join(html.unescape(re.sub("<[^>]+>", " ", value or "")).split())


def tags(text):
    return list(dict.fromkeys(w for w in re.findall(r"[^\W\d_]{2,}", text.lower())
                              if w not in "the of in and or on with for from by to an at".split()))


ART = r"paint|print|drawing|illustration|watercolou?r|engraving|woodcut|etching|lithograph|ink on|oil on|ukiyo|sketch|pastel|fresco|miniature"
OBJECT = r"arms|armo[u]?r|metal|jewel|glass|ceramic|book|manuscript|weapon|instrument|costume|furniture|coin|pottery|porcelain|gold|silver|bronze|steel|wood|leather|textile"
SKIP = r"pd.algorithm|photograph|gelatin silver|albumen|daguerreotype|fragment|sherd|blank|abstract|untitled|ai.generated|midjourney|stable diffusion|dall.e"


def historic(date):
    if re.search(r"\bB\.?C\b", date, re.I):
        return True
    years = re.findall(r"\b\d{4}\b", date)
    if years:
        for start, end in re.findall(r"\b(\d{4})\s*[-–/]\s*(\d{2})\b", date):
            year = int(start[:2] + end)
            years.append(year + 100 if year < int(start) else year)
        return max(map(int, years)) < 1930
    century = re.search(r"(\d+)(?:st|nd|rd|th) century", date, re.I)
    return bool(century and int(century[1]) < 20)


def parse(source, row, kind, seed):
    license_name = "CC0"
    extra = ""
    if source == "aic":
        iid = row.get("image_id")
        if row.get("is_public_domain") is not True or not iid:
            return
        ident = row["id"]
        page = f"https://www.artic.edu/artworks/{ident}"
        base = f"https://www.artic.edu/iiif/2/{iid}/full/"
        image, thumb = (base + width + ",/0/default.jpg" for width in ("843", "200"))
        creator, date = row.get("artist_display"), row.get("date_display")
        medium = " ".join(row.get("classification_titles") or [])
        extra = " ".join(term for key in ("subject_titles", "term_titles", "style_titles")
                         for term in row.get(key) or [])
        title = row.get("title")
    elif source == "met":
        if row.get("isPublicDomain") is not True or not row.get("primaryImageSmall"):
            return
        ident = row["objectID"]
        page = f"https://www.metmuseum.org/art/collection/search/{ident}"
        # The API supplies only one reduced size. Avoid guessing CDN paths.
        image = thumb = row["primaryImageSmall"]
        creator, date = row.get("artistDisplayName"), row.get("objectDate")
        medium = " ".join(row.get(k) or "" for k in ("classification", "objectName", "medium"))
        extra = " ".join(tag["term"] for tag in row.get("tags") or [])
        if (row.get("objectEndDate") or 0) >= 1930:
            return
        title = row.get("title")
    else:
        info = row["imageinfo"][0]
        meta = info["extmetadata"]

        def field(key):
            return clean(meta.get(key, {}).get("value"))

        label = field("LicenseShortName")
        if re.search(r"cc.by|gfdl|fair.use", label, re.I):
            return
        if label == "Public domain" or re.fullmatch(r"PD[\w.-]*", label):
            license_name = "Public domain"
        elif label != "CC0":
            return
        if not raster(info.get("url", "")):
            return
        ident = row["pageid"]
        # Commons may round thumbnails to standard widths or return the original when it is small.
        image, page = info.get("thumburl", "").split("?")[0], info["descriptionurl"]
        thumb = re.sub(r"/\d+px-", "/250px-", image) if re.search(r"/\d+px-", image) else image
        creator, date = field("Artist"), field("DateTimeOriginal")
        title = row["title"].split(":", 1)[-1].rsplit(".", 1)[0].replace("_", " ")
        medium = field("ObjectType") + " " + field("Medium")
        extra = field("Categories").replace("|", " ")

    title, creator, date = map(clean, (title, creator, date))
    description = (title + " " + medium).lower()
    if not title or not historic(date) or not raster(image) or not page.startswith("https://"):
        return
    if re.search(SKIP, description) or (source == "wikimedia" and re.search(SKIP, extra.lower())):
        return
    if source != "wikimedia" and not (re.search(ART, medium.lower()) or
                                      kind == "item" and re.search(OBJECT, medium.lower())):
        return
    if re.search(r"\bcoins?\b", description) and re.fullmatch(r"(?:gold |silver |bronze )?coins?", title.lower()):
        return
    return dict(id=f"{source}:{ident}", kind=kind, tags=tags(f"{seed} {extra} {medium}")[:16],
                title=title, creator=creator, date=date, license=license_name,
                source=page, image=image, thumb=thumb)


def raster(url):
    return bool(re.match(r"https://[^?]+\.(jpg|jpeg|png|webp)(?:\?.*)?$", url, re.I))


def members(query):
    for attempt in range(4):
        result = fetch(COMMONS, action="query", format="json", formatversion=2, generator="search",
                       gsrsearch=query + " filetype:bitmap haswbstatement:P6216=Q19652", gsrnamespace=6,
                       gsrlimit=50, prop="imageinfo", iiprop="url|extmetadata", iiurlwidth=800)
        if result.get("error", {}).get("code") != "cirrussearch-too-busy-error":
            break
        time.sleep(15 * (attempt + 1))
    if "error" in result:
        raise ValueError(result["error"])
    yield from result.get("query", {}).get("pages", [])


def rows(source, query, limit):
    if source == "aic":
        fields = "id,title,artist_display,date_display,image_id,is_public_domain,classification_titles,subject_titles,term_titles,style_titles"
        yield from fetch("https://api.artic.edu/api/v1/artworks/search", q=query,
                         limit=100, fields=fields, **{"query[term][is_public_domain]": "true"})["data"]
    elif source == "met":
        ids = fetch(MET + "search", hasImages="true", q=query)["objectIDs"] or []
        for ident in ids[:limit * 4]:
            try:
                yield fetch(MET + "objects/" + str(ident))
            except urllib.error.HTTPError as error:
                if error.code != 404:
                    raise
                print("met missing", ident, file=sys.stderr)
    else:
        yield from members(query)


def collect(sources, limit):
    assets = {}
    seeds = {}
    groups = {kind: [] for kind in KINDS}
    for kind, seed, source, query in QUERIES:
        if source not in sources:
            continue
        group = []
        groups[kind].append(group)
        seen = set()
        try:
            for row in rows(source, query, limit):
                try:
                    asset = parse(source, row, kind, seed)
                except (KeyError, TypeError, IndexError, AttributeError) as error:
                    print(source, query, "invalid record", error, file=sys.stderr)
                    continue
                if not asset or asset["id"] in seen:
                    continue
                key = asset["id"]
                seen.add(key)
                if key in assets:
                    old = assets[key]
                    seeds[key] = list(dict.fromkeys(seeds[key] + tags(seed)))[:16]
                    old["tags"] = list(dict.fromkeys(seeds[key] + old["tags"]))[:16]
                else:
                    seeds[key] = tags(seed)
                    assets[key] = asset
                    group.append(asset)
                if len(seen) >= limit:
                    break
            if not seen:
                print(source, query, "no eligible results", file=sys.stderr)
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
            print(source, query, error, file=sys.stderr)
    return groups


def catalog(groups):
    # Round-robin queries within each kind, then kinds, before applying both caps.
    queues = [[group[i] for i in range(max(map(len, queries), default=0))
               for group in queries if i < len(group)] for queries in groups.values()]
    lines = {}
    size = 100
    for i in range(max(map(len, queues), default=0)):
        for queue in queues:
            if i >= len(queue):
                continue
            asset = queue[i]
            line = json.dumps(asset, ensure_ascii=False, separators=(",", ":")).encode()
            if size + len(line) + 2 < 2_500_000 and len(lines) < 4000:
                lines[asset["id"]] = line
                size += len(line) + 2
    date = time.strftime("%Y-%m-%d", time.gmtime())
    return (b'{"version":1,"generated":"' + date.encode() + b'","assets":[\n' +
            b",\n".join(lines[key] for key in sorted(lines)) + b"\n]}\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out")
    parser.add_argument("--limit-per-query", type=int, default=40)
    parser.add_argument("--sources", default="aic,met,wikimedia")
    args = parser.parse_args()
    sources = args.sources.split(",")
    if set(sources) - {"aic", "met", "wikimedia"} or args.limit_per_query < 1:
        parser.error("expected aic,met,wikimedia or a subset and a positive limit")
    data = catalog(collect(sources, args.limit_per_query))
    assets = json.loads(data)["assets"]
    if args.out and assets:
        with open(args.out, "wb") as output:
            output.write(data)
    for kind in KINDS:
        print(kind, sum(a["kind"] == kind for a in assets))
    print("total", len(assets), "bytes", len(data))
    return 0 if assets else 1


if __name__ == "__main__":
    sys.exit(main())
