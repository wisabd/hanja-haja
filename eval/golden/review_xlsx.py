"""Round-trip the golden dataset through a spreadsheet, so a Korean teacher can review it in Excel or Google Sheets.

    python3 eval/golden/review_xlsx.py export [golden-review.xlsx]   roleplay.json + scenes.json -> xlsx
    python3 eval/golden/review_xlsx.py import  golden-review.xlsx    xlsx -> roleplay.json + scenes.json

Sheets: "How to review", "Role-play" (one row per case), "Group scenes" (one row per case: who should answer and the
coach label) and "Scene lines" (one row per character who may speak). Yellow columns are editable; lists (must,
must not, reference lines) are one item per line inside the cell. Each row gets a verdict:
  approve  right as it is
  edited   I changed yellow cells in this row
  remove   unrealistic or ambiguous; leave the case out
A case is approved when all its rows are approved, fixed when any row was edited, removed when any row says remove.
Needs openpyxl (pip install openpyxl).
"""
import json
import sys
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
RP, SC = HERE / "roleplay.json", HERE / "scenes.json"
SCENARIOS = {s["id"]: s for s in json.loads((ROOT / "server/roleplay/scenarios.json").read_text("utf-8"))}
SCENES = {s["id"]: s for s in json.loads((ROOT / "server/scenes/scenarios.json").read_text("utf-8"))}

ISSUE_TYPES = {
    "particle": "wrong or missing particle (은/는, 이/가, 을/를, 에/에서 ...)",
    "conjugation": "wrong verb/adjective form or contraction",
    "grammar": "other grammar (tense, connector, word order)",
    "spelling_spacing": "spelling or 띄어쓰기",
    "speech_level": "wrong speech level (반말 / 해요체 / 하십시오체) for this relationship",
    "honorific": "missing or misused -(으)시- or honorific word (드시다, 성함, 연세 ...)",
    "humble_form": "missing humble form to a superior (저/제, 드리다, 여쭤보다, 뵙다)",
    "address_term": "wrong 호칭 or pronoun (당신, 너, 아줌마, a senior's bare name ...)",
    "directness": "too blunt: refusal, complaint, command or disagreement without cushioning",
    "set_phrase": "wrong ritual phrase (수고하세요 to a boss, 미안해요 vs 죄송합니다 ...)",
    "word_choice": "wrong or odd word",
    "naturalness": "grammatical and polite but a native speaker wouldn't say it",
}
REG_KO = {"hapsyo": "하십시오체", "haeyo": "해요체", "banmal": "반말"}
KO_REG = {v: k for k, v in REG_KO.items()}
SPEECH = {"haeyo": "해요체", "haeyo_hon": "해요체 + honorifics", "hapsyo": "하십시오체", "banmal": "반말 (agreed)"}
VERDICT_OUT = {"approved": "approve", "fixed": "edited", "removed": "remove"}
VERDICT_IN = {"approve": "approved", "edited": "fixed", "remove": "removed"}

YELLOW, GREEN, GREY = PatternFill("solid", fgColor="FFF6D5"), PatternFill("solid", fgColor="E3F4E1"), PatternFill("solid", fgColor="F2F2F2")
lines = lambda xs: "\n".join(xs)
unlines = lambda s: [x.strip().lstrip("•-").strip() for x in str(s or "").splitlines() if x.strip()]
yn = lambda b: "yes" if b else "no"


def convo(history, name_of):
    return "\n".join(f'{name_of(h)}: {h["text"]}' for h in history)


# (header, width, kind)  kind: None = read-only, "edit" = yellow, "verdict" = green
COACH_COLS = [
    ("Coach: has a problem? (yes/no)", 12, "edit"), ("Coach: problem types", 20, "edit"), ("Coach: severity (none/minor/major)", 11, "edit"),
    ("Coach: problem words (separate with |)", 18, "edit"), ("Coach: reference correction", 36, "edit"), ("Coach: why (English)", 36, "edit"),
]
RP_COLS = [
    ("ID", 8, None), ("Scenario", 24, None), ("Character and how they should speak", 30, None), ("Conversation so far", 46, None),
    ("Learner's message", 34, None), ("Tags", 14, None),
] + COACH_COLS + [
    ("Character should react to a slip? (yes/no)", 12, "edit"), ("Scene should end now? (yes/no)", 10, "edit"),
    ("Character speech levels allowed (하십시오체 / 해요체 / 반말, one per line)", 14, "edit"),
    ("Character MUST (one per line)", 40, "edit"), ("Character must NOT (one per line)", 34, "edit"),
    ("Reference replies, Korean (one per line)", 40, "edit"), ("Reference replies, English", 34, None), ("Note", 26, None),
    ("YOUR VERDICT", 12, "verdict"), ("Comment", 30, "verdict"), ("Reviewer", 12, "verdict"),
]
SC_COLS = [
    ("ID", 8, None), ("Scene", 22, None), ("At the table: how the learner should speak to each", 36, None), ("Conversation so far", 46, None),
    ("Learner's message", 34, None), ("Tags", 14, None),
    ("Learner is talking to (id)", 12, "edit"), ("Who may answer first (ids, one per line)", 12, "edit"),
] + COACH_COLS + [
    ("Round MUST (one per line)", 34, "edit"), ("Round must NOT (one per line)", 34, "edit"), ("Scene should end now? (yes/no)", 10, "edit"), ("Note", 26, None),
    ("YOUR VERDICT", 12, "verdict"), ("Comment", 30, "verdict"), ("Reviewer", 12, "verdict"),
]
LN_COLS = [
    ("Case", 8, None), ("Character (id)", 18, None), ("Learner's message", 34, None),
    ("Should react to a slip? (yes/no)", 12, "edit"), ("Speech levels to the learner (one per line)", 14, "edit"),
    ("MUST (one per line)", 40, "edit"), ("Must NOT (one per line)", 34, "edit"),
    ("Reference lines, Korean (one per line)", 40, "edit"), ("Reference lines, English", 34, None),
    ("YOUR VERDICT", 12, "verdict"), ("Comment", 30, "verdict"), ("Reviewer", 12, "verdict"),
]


def sheet(wb, title, cols, rows, dropdowns):
    ws = wb.create_sheet(title)
    ws.append([c[0] for c in cols])
    for i, (h, w, kind) in enumerate(cols, 1):
        cell = ws.cell(1, i)
        cell.font = Font(bold=True)
        cell.alignment = Alignment(wrap_text=True, vertical="top")
        cell.fill = YELLOW if kind == "edit" else GREEN if kind == "verdict" else GREY
        ws.column_dimensions[cell.column_letter].width = w
    for r in rows:
        ws.append(r)
    for row in ws.iter_rows(min_row=2):
        for cell in row:
            cell.alignment = Alignment(wrap_text=True, vertical="top")
    ws.freeze_panes = "F2" if title != "Scene lines" else "C2"
    n = ws.max_row
    headers = [c[0] for c in cols]
    for header, options in dropdowns:
        col = ws.cell(1, headers.index(header) + 1).column_letter
        dv = DataValidation(type="list", formula1=f'"{options}"', allow_blank=True)
        ws.add_data_validation(dv)
        dv.add(f"{col}2:{col}{n}")
    return ws


def coach_cells(c):
    if c is None:
        return ["(not scored)", "", "", "", "", ""]
    return [yn(c["has_issue"]), ", ".join(c["issue_types"]), c["severity"], " | ".join(c["spans"]), c["reference"], c["note"]]


COACH_DD = [("Coach: has a problem? (yes/no)", "yes,no,(not scored)"), ("Coach: severity (none/minor/major)", "none,minor,major"), ("YOUR VERDICT", "approve,edited,remove")]


def export(path):
    rp = json.loads(RP.read_text("utf-8"))
    sc = json.loads(SC.read_text("utf-8"))
    wb = Workbook()
    how = wb.active
    how.title = "How to review"
    how.column_dimensions["A"].width = 120
    for line in [
        "Golden dataset for comparing AI models in 한자하자 role-play and group scenes",
        "",
        "Each case is a moment in a conversation: the scene, what has been said so far, and the learner's next message.",
        "For each case we wrote down (1) what the AI coach should say about the learner's message and (2) how a good",
        "AI character would answer. Different AI models will later be scored against these labels, so they must be right.",
        "",
        "Please check each row as a Korean teacher:",
        "  - Coach columns: does the learner's message really have this problem? Are the problem types, words and the",
        "    reference correction right? Is the correction natural for this relationship and level?",
        "  - Character columns: is the expected behaviour realistic for a Korean in this role? Are the speech levels the",
        "    character may use to the learner right? Are the reference replies natural spoken Korean?",
        "  - Group scenes: is the learner talking to the right person, and who would naturally answer first?",
        "Fix any yellow cell that is wrong, then set YOUR VERDICT: approve (right as it is), edited (I fixed it), remove",
        "(unrealistic or ambiguous). Lists are one item per line in the cell (Alt+Enter in Excel).",
        "",
        "Speech levels: 하십시오체 (-습니다), 해요체 (-아/어요), 반말 (-아/어). '(not scored)' means the learner message is a",
        "stress test (English, gibberish) and the coach is not scored on it.",
        "",
        "Problem types:",
        *[f"  {k}: {v}" for k, v in ISSUE_TYPES.items()],
    ]:
        how.append([line])
    how["A1"].font = Font(bold=True, size=13)

    rows = []
    for c in rp["cases"]:
        s, e = SCENARIOS[c["scenario_id"]], c["reply"]
        a = s["agent"]
        rows.append([
            c["id"], f'{s["title"]} ({s["title_ko"]}), TOPIK {c["learner_level"]}',
            f'{a["role_en"]} ({a["role_ko"]}, {a["age"]}) talking to the learner ({s["user_role"]["en"]}). Learner should use {SPEECH.get(s["speech_level"], s["speech_level"])}. {a["persona"]}',
            convo(c["history"], lambda h: a["name"] if h["role"] == "agent" else "Learner"), c["learner_text"], ", ".join(c["tags"]),
            *coach_cells(c["critic"]),
            yn(e["react_to_slip"]), yn(e["scene_done"]), lines(REG_KO[r] for r in e["registers"]),
            lines(e["must"]), lines(e["must_not"]), lines(r["ko"] for r in e["references"]), lines(r["en"] for r in e["references"]), c.get("note", ""),
            VERDICT_OUT.get(c["review"]["status"], ""), c["review"].get("comment", ""), c["review"].get("reviewer", ""),
        ])
    sheet(wb, "Role-play", RP_COLS, rows, COACH_DD + [("Character should react to a slip? (yes/no)", "yes,no"), ("Scene should end now? (yes/no)", "yes,no")])

    rows, lrows = [], []
    for c in sc["cases"]:
        s, r = SCENES[c["scene_id"]], c["round"]
        names = {x["id"]: x["name"] for x in s["cast"]}
        table = "\n".join(f'{x["id"]} = {x["name"]} ({x["role_en"]}): learner uses {SPEECH.get(x["learner_speech"])}' for x in s["cast"])
        rows.append([
            c["id"], f'{s["title"]} ({s["title_ko"]}), TOPIK {c["learner_level"]}', table,
            convo(c["history"], lambda h: names.get(h.get("speaker"), "Learner") if h["role"] == "agent" else "Learner"), c["learner_text"], ", ".join(c["tags"]),
            r["addressee"], lines(r["first_speaker_any_of"]), *coach_cells(c["critic"]),
            lines(r["must"]), lines(r["must_not"]), yn(r["scene_done"]), c.get("note", ""),
            VERDICT_OUT.get(c["review"]["status"], ""), c["review"].get("comment", ""), c["review"].get("reviewer", ""),
        ])
        for cid, e in c["lines"].items():
            lrows.append([
                c["id"], f"{cid} = {names[cid]}", c["learner_text"], yn(e["react_to_slip"]), lines(REG_KO[x] for x in e["registers"]),
                lines(e["must"]), lines(e["must_not"]), lines(x["ko"] for x in e["references"]), lines(x["en"] for x in e["references"]),
                VERDICT_OUT.get(c["review"]["status"], ""), "", "",
            ])
    sheet(wb, "Group scenes", SC_COLS, rows, COACH_DD + [("Scene should end now? (yes/no)", "yes,no")])
    sheet(wb, "Scene lines", LN_COLS, lrows, [("Should react to a slip? (yes/no)", "yes,no"), ("YOUR VERDICT", "approve,edited,remove")])
    wb.save(path)
    print(f"Wrote {path}: {len(rp['cases'])} role-play cases, {len(sc['cases'])} group cases, {len(lrows)} scene lines")


def read_sheet(wb, title):
    ws = wb[title]
    head = [c.value for c in ws[1]]
    return [dict(zip(head, (c.value for c in row))) for row in ws.iter_rows(min_row=2) if row[0].value]


def coach_from(row, old):
    if str(row["Coach: has a problem? (yes/no)"] or "").strip() == "(not scored)":
        return None
    has = str(row["Coach: has a problem? (yes/no)"]).strip().lower() == "yes"
    types = [t.strip() for t in str(row["Coach: problem types"] or "").split(",") if t.strip()]
    bad = [t for t in types if t not in ISSUE_TYPES]
    if bad:
        raise SystemExit(f"Unknown problem type(s) {bad}. Use: {', '.join(ISSUE_TYPES)}")
    social = {"speech_level", "honorific", "humble_form", "address_term", "directness", "set_phrase"}
    gram = {"grammar", "particle", "conjugation", "spelling_spacing"}
    return {
        **(old or {}),
        "has_issue": has, "issue_types": types if has else [],
        "grammatical": not (set(types) & gram), "socially_appropriate": not (set(types) & social),
        "severity": (row["Coach: severity (none/minor/major)"] or ("minor" if has else "none")).strip() if has else "none",
        "spans": [s.strip() for s in str(row["Coach: problem words (separate with |)"] or "").split("|") if s.strip()],
        "reference": (row["Coach: reference correction"] or "").strip(), "note": (row["Coach: why (English)"] or "").strip(),
    }


def refs_from(ko_cell, old):
    ko = unlines(ko_cell)
    en = {r["ko"]: r["en"] for r in old}
    return [{"ko": k, "en": en.get(k, "")} for k in ko]


def regs_from(cell):
    out = [KO_REG.get(x, x) for x in unlines(cell)]
    bad = [x for x in out if x not in REG_KO]
    if bad:
        raise SystemExit(f"Unknown speech level(s) {bad}. Use 하십시오체, 해요체 or 반말.")
    return out


def combine(verdicts):
    vs = [v for v in verdicts if v]
    if "remove" in vs:
        return "removed"
    if "edited" in vs:
        return "fixed"
    if vs and all(v == "approve" for v in vs):
        return "approved"
    return "draft"


def set_review(case, verdicts, row):
    case["review"] = {"status": combine(verdicts), "reviewer": (row.get("Reviewer") or "").strip(), "comment": (row.get("Comment") or "").strip()}


def do_import(path):
    wb = load_workbook(path)
    rp = json.loads(RP.read_text("utf-8"))
    sc = json.loads(SC.read_text("utf-8"))
    by = {c["id"]: c for c in rp["cases"]}
    for row in read_sheet(wb, "Role-play"):
        c = by.get(row["ID"])
        if not c:
            continue
        e = c["reply"]
        c["critic"] = coach_from(row, c["critic"])
        e["react_to_slip"] = str(row["Character should react to a slip? (yes/no)"]).strip().lower() == "yes"
        e["scene_done"] = str(row["Scene should end now? (yes/no)"]).strip().lower() == "yes"
        e["registers"] = regs_from(row["Character speech levels allowed (하십시오체 / 해요체 / 반말, one per line)"])
        e["must"], e["must_not"] = unlines(row["Character MUST (one per line)"]), unlines(row["Character must NOT (one per line)"])
        e["references"] = refs_from(row["Reference replies, Korean (one per line)"], e["references"])
        set_review(c, [(row["YOUR VERDICT"] or "").strip()], row)

    by = {c["id"]: c for c in sc["cases"]}
    verdicts = {}
    for row in read_sheet(wb, "Scene lines"):
        c = by.get(row["Case"])
        if not c:
            continue
        cid = str(row["Character (id)"]).split("=")[0].strip()
        e = c["lines"].get(cid)
        if e is None:
            continue
        e["react_to_slip"] = str(row["Should react to a slip? (yes/no)"]).strip().lower() == "yes"
        e["registers"] = regs_from(row["Speech levels to the learner (one per line)"])
        e["must"], e["must_not"] = unlines(row["MUST (one per line)"]), unlines(row["Must NOT (one per line)"])
        e["references"] = refs_from(row["Reference lines, Korean (one per line)"], e["references"])
        verdicts.setdefault(c["id"], []).append((row["YOUR VERDICT"] or "").strip())
    for row in read_sheet(wb, "Group scenes"):
        c = by.get(row["ID"])
        if not c:
            continue
        r = c["round"]
        r["addressee"] = str(row["Learner is talking to (id)"]).strip()
        r["first_speaker_any_of"] = unlines(row["Who may answer first (ids, one per line)"])
        r["must"], r["must_not"] = unlines(row["Round MUST (one per line)"]), unlines(row["Round must NOT (one per line)"])
        r["scene_done"] = str(row["Scene should end now? (yes/no)"]).strip().lower() == "yes"
        c["critic"] = coach_from(row, c["critic"])
        set_review(c, [(row["YOUR VERDICT"] or "").strip(), *verdicts.get(c["id"], [])], row)

    RP.write_text(json.dumps(rp, ensure_ascii=False, indent=1) + "\n", "utf-8")
    SC.write_text(json.dumps(sc, ensure_ascii=False, indent=1) + "\n", "utf-8")
    allc = rp["cases"] + sc["cases"]
    counts = {s: sum(1 for c in allc if c["review"]["status"] == s) for s in ("approved", "fixed", "removed", "draft")}
    print("Imported. Review status: " + ", ".join(f"{k} {v}" for k, v in counts.items()) + ". Now run: npm run golden:validate")


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in ("export", "import"):
        sys.exit(__doc__)
    if sys.argv[1] == "export":
        export(sys.argv[2] if len(sys.argv) > 2 else "golden-review.xlsx")
    else:
        if len(sys.argv) < 3:
            sys.exit("import needs the xlsx path")
        do_import(sys.argv[2])
