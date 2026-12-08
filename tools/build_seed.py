#!/usr/bin/env python3
"""Build seed/*.json and public/assets/* from the source Excel workbooks.

Run this only when the Excel sources change; the generated seed files are what
`npm run db:seed` loads into Postgres.

  python3 tools/build_seed.py --dictionary dictionary.xlsx \
      --topik1 TOPIK1_Vocab_Flashcards_Sentences_1-836.xlsx TOPIK1_..._837-1671.xlsx \
      --topik2 TOPIK2_Vocab_Part1_1-888.xlsx TOPIK2_Vocab_Part2_889-1776.xlsx TOPIK2_Vocab_Part3_1777-2662.xlsx \
      --grammar grammar.json --questions questions.json --question-images DIR
"""
import argparse, json, os, re, shutil
import openpyxl

ap = argparse.ArgumentParser()
ap.add_argument("--dictionary", required=True)
ap.add_argument("--topik1", nargs="+", required=True)
ap.add_argument("--topik2", nargs="+", required=True)
ap.add_argument("--grammar", required=True)
ap.add_argument("--questions", required=True)
ap.add_argument("--question-images", required=True, help="folder holding 35L1.webp, 36R5.webp ...")
ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), ".."))
a = ap.parse_args()

SEED = os.path.join(a.out, "seed")
ASSETS = os.path.join(a.out, "public", "assets")
os.makedirs(SEED, exist_ok=True)


def rows(ws):
    it = ws.iter_rows(values_only=True)
    hdr = next(it)
    for r in it:
        if any(v is not None for v in r):
            yield dict(zip(hdr, r))


def s(v):
    return None if v is None else str(v).strip() or None


def dump(name, data):
    with open(os.path.join(SEED, name), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(f"seed/{name}: {len(data)}")


# ---------------------------------------------------------------- dictionary
wb = openpyxl.load_workbook(a.dictionary, read_only=True)
roots = [dict(key=s(r["key"]), hangul=s(r["hangul"]), hanja=s(r["hanja"]), gloss=s(r["gloss_en"]),
              homophone_order=int(r["homophone_order"] or 0), standalone=r["standalone"] == "Y",
              alt=[x.strip() for x in str(r["alt_spellings"]).split(",")] if r["alt_spellings"] else [],
              see=s(r["see_root"]))
         for r in rows(wb["Roots"]) if r["status"] == "published"]
words = [dict(key=s(r["key"]), hangul=s(r["hangul"]), meaning=s(r["meaning_en"]), level=s(r["topik_level"]),
              list_no=int(r["list_no"]) if r["list_no"] is not None else None, hada=r["hada"] == "Y",
              parent=s(r["parent_key"]), show_literal=r["show_literal"] == "Y", note=s(r["note"]))
         for r in rows(wb["Words"]) if r["status"] == "published"]
parts = [dict(word=s(r["word_key"]), pos=int(r["position"]), surface=s(r["surface"]), root=s(r["root_key"]),
              origin=s(r["origin"]), hanja=s(r["hanja"]), gloss=s(r["gloss_en"]), ending=r["ending"] == "Y")
         for r in rows(wb["Parts"])]
lists = [dict(root=s(r["root_key"]), word=s(r["word_key"]), sort=int(r["sort_order"])) for r in rows(wb["Lists"])]
phrases = [dict(word=s(r["word_key"]), sort=int(r["sort_order"]), ko=s(r["text_ko"]), en=s(r["text_en"]),
                example=r["example"] == "Y") for r in rows(wb["Phrases"])]
dump("roots.json", roots); dump("words.json", words); dump("word_parts.json", parts)
dump("root_words.json", lists); dump("phrases.json", phrases)

# ------------------------------------------------- TOPIK vocab + card images
vocab = []
for level, files, folder in (("I", a.topik1, ""), ("II", a.topik2, "2")):
    for fn in files:
        ws = openpyxl.load_workbook(fn)["Flashcards"]
        hdr = [c.value for c in ws[1]]
        col = {h: i for i, h in enumerate(hdr)}
        pics = {}
        for im in ws._images:
            fr = im.anchor._from
            pics[(fr.row + 1, fr.col)] = im
        for rn, r in enumerate(ws.iter_rows(min_row=2, values_only=True), start=2):
            if r[0] is None:
                continue
            no = int(r[0])
            e = dict(level=level, list_no=no, hangul=s(r[col["한글 (Korean)"]]), meaning=s(r[col["English"]]),
                     example_ko=s(r[col["예문 (Example sentence)"]]) if "예문 (Example sentence)" in col else None,
                     example_en=s(r[col["Translation"]]) if "Translation" in col else None,
                     card_image=None, scene_image=None)
            for kind, h in (("card", "Flashcard"), ("scene", "Scene")):
                im = pics.get((rn, col.get(h, -1)))
                if not im:
                    continue
                rel = f"assets/{kind}s{folder}/{no:04d}.{im.format or 'png'}"
                os.makedirs(os.path.dirname(os.path.join(a.out, "public", rel)), exist_ok=True)
                with open(os.path.join(a.out, "public", rel), "wb") as f:
                    f.write(im._data())
                e[f"{kind}_image"] = rel
            vocab.append(e)
        print(f"{os.path.basename(fn)}: {ws.max_row - 1} rows, {len(pics)} images")
dump("vocab.json", vocab)

# ------------------------------------------------------------------ grammar
G = json.load(open(a.grammar, encoding="utf-8"))
dump("grammar.json", [dict(level=g["lv"], pattern=g["p"], meaning=g["m"], category=g["cat"], note=g.get("note"),
                           sources=g.get("src", []),
                           examples=[dict(ko=x["ko"], en=x.get("en"), rom=x.get("rom"), written=bool(x.get("w")))
                                     for x in g["ex"]]) for g in G])

# ---------------------------------------------------------------- questions
Q = json.load(open(a.questions, encoding="utf-8"))
qdir = os.path.join(ASSETS, "questions")
os.makedirs(qdir, exist_ok=True)
missing = []
out = []
for q in Q:
    img = None
    if q.get("img"):
        name = q["img"].split("/")[-1]
        src = os.path.join(a.question_images, name)
        if os.path.exists(src):
            shutil.copyfile(src, os.path.join(qdir, name))
            img = f"assets/questions/{name}"
        else:
            missing.append(name)
    out.append(dict(id=q["id"], exam=q["ex"], section=q["s"], number=q["n"], block=q["b"], qtype=q["t"],
                    topic=q["tp"], theme=q["th"], instruction=q["h"] or None, passage=q["p"] or None,
                    stem=q["st"] or None, options=q["o"], answer=q["a"], written_answer=q["wa"],
                    model_answer=q["m"], ocr=bool(q["ocr"]), image=img))
dump("questions.json", out)
if missing:
    print("WARNING: question images not found:", ", ".join(missing))
