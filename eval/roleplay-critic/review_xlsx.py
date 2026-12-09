"""Round-trip the eval labels through a spreadsheet, so a Korean teacher can review them in Excel or Google Sheets.

    python eval/roleplay-critic/review_xlsx.py export [review.xlsx]   cases.json -> review.xlsx
    python eval/roleplay-critic/review_xlsx.py import  review.xlsx    review.xlsx -> cases.json (labels + review status)

In the sheet the reviewer edits the label columns (yellow) directly if a label is wrong, and picks a verdict:
  approve  the label and correction are right as they are
  edited   I changed the label columns in this row
  remove   this message is ambiguous or unrealistic; leave it out of the eval
Rows with no verdict stay "draft". Needs openpyxl (pip install openpyxl).
"""
import json
import sys
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

HERE = Path(__file__).resolve().parent
CASES = HERE / "cases.json"
SCENARIOS = HERE.parent.parent / "server" / "roleplay" / "scenarios.json"

ISSUE_TYPES = {
    "particle": "wrong or missing particle (은/는, 이/가, 을/를, 에/에서 ...)",
    "conjugation": "wrong verb/adjective form or contraction",
    "grammar": "other grammar (tense, connector, word order)",
    "spelling_spacing": "spelling or 띄어쓰기",
    "speech_level": "wrong speech level (반말 / 해요체 / 하십시오체) for this relationship",
    "honorific": "missing or misused -(으)시- or honorific word (드시다, 성함, 연세 ...), incl. honouring yourself",
    "humble_form": "missing humble form to a superior (저/제, 드리다, 여쭤보다, 뵙다)",
    "address_term": "wrong 호칭 or pronoun (당신, 너, name + 씨 to a senior, 아줌마 ...)",
    "directness": "too blunt: refusal, complaint, command or disagreement without cushioning",
    "set_phrase": "wrong ritual phrase (수고하세요 to a boss, 미안해요 vs 죄송합니다 ...)",
    "word_choice": "wrong or odd word",
    "naturalness": "grammatical and polite but a native speaker wouldn't say it",
}
GRAM = {"grammar", "particle", "conjugation", "spelling_spacing"}
SOC = {"speech_level", "honorific", "humble_form", "address_term", "directness", "set_phrase"}

COLS = [  # (header, width, editable)
    ("ID", 8, False), ("Scenario", 26, False), ("Who is speaking to whom", 34, False),
    ("Previous line (character)", 36, False), ("Learner's message", 40, False),
    ("Has a problem? (yes/no)", 12, True), ("Problem types (comma-separated)", 22, True), ("Severity (none/minor/major)", 12, True),
    ("Problem words (separate with |)", 22, True), ("Reference correction", 44, True), ("Why (English)", 44, True),
    ("YOUR VERDICT", 14, None), ("Comment", 30, None), ("Reviewer", 14, None),
]
SPEECH = {"haeyo": "해요체", "haeyo_hon": "해요체 + honorifics", "hapsyo": "하십시오체", "banmal": "반말 (agreed)"}


def export(path):
    data = json.loads(CASES.read_text("utf-8"))
    scen = {s["id"]: s for s in json.loads(SCENARIOS.read_text("utf-8"))}
    wb = Workbook()
    ws = wb.active
    ws.title = "Review"
    ws.append([c[0] for c in COLS])
    yellow, green = PatternFill("solid", fgColor="FFF6D5"), PatternFill("solid", fgColor="E3F4E1")
    for i, (h, w, edit) in enumerate(COLS, 1):
        cell = ws.cell(1, i)
        cell.font = Font(bold=True)
        cell.alignment = Alignment(wrap_text=True, vertical="top")
        cell.fill = yellow if edit else green if edit is None else PatternFill()
        ws.column_dimensions[cell.column_letter].width = w
    for c in data["cases"]:
        s, g, r = scen[c["scenario_id"]], c["gold"], c.get("review", {})
        verdict = {"approved": "approve", "fixed": "edited", "removed": "remove"}.get(r.get("status"), "")
        ws.append([
            c["id"], f'{s["title"]} ({s["title_ko"]})',
            f'{s["user_role"]["en"]} → {s["agent"]["role_en"]} ({s["agent"]["role_ko"]}); {SPEECH.get(s["speech_level"], s["speech_level"])}',
            c["context"][-1]["text"] if c["context"] else "", c["learner_text"],
            "yes" if g["has_issue"] else "no", ", ".join(g["issue_types"]), g["severity"], " | ".join(g["spans"]),
            g["reference"], g["note"], verdict, r.get("comment", ""), r.get("reviewer", ""),
        ])
    for row in ws.iter_rows(min_row=2):
        for cell in row:
            cell.alignment = Alignment(wrap_text=True, vertical="top")
    n = ws.max_row
    for col, options in (("F", "yes,no"), ("H", "none,minor,major"), ("L", "approve,edited,remove")):
        dv = DataValidation(type="list", formula1=f'"{options}"', allow_blank=True)
        ws.add_data_validation(dv)
        dv.add(f"{col}2:{col}{n}")
    ws.freeze_panes = "F2"
    ws.auto_filter.ref = f"A1:N{n}"

    help_ = wb.create_sheet("How to review")
    help_.column_dimensions["A"].width = 22
    help_.column_dimensions["B"].width = 100
    rows = [
        ("What this is", "Learner messages from Korean role-play scenarios, each labelled with what (if anything) is wrong and a model correction. The labels were drafted by an AI and need a Korean teacher's check before the scores mean anything."),
        ("For each row", "Read the situation, the previous line and the learner's message. Is the label right? Would you accept the reference correction from a student?"),
        ("If it's right", "Set YOUR VERDICT to approve."),
        ("If it's wrong", "Fix the yellow cells in that row (has a problem, types, severity, problem words, correction, why) and set YOUR VERDICT to edited."),
        ("If it's unclear", "If natives would disagree, or the message is unrealistic, set YOUR VERDICT to remove and say why in Comment."),
        ("Correct messages", "Rows marked 'no' should be messages you'd accept from a learner at this level, even if you might phrase them differently."),
        ("Problem types", "Use one or more of the codes below, comma-separated."),
    ] + [(k, v) for k, v in ISSUE_TYPES.items()]
    for k, v in rows:
        help_.append([k, v])
    for row in help_.iter_rows():
        row[0].font = Font(bold=True)
        row[1].alignment = Alignment(wrap_text=True, vertical="top")
    wb.save(path)
    print(f"Wrote {path} ({len(data['cases'])} cases)")


def import_(path):
    data = json.loads(CASES.read_text("utf-8"))
    by_id = {c["id"]: c for c in data["cases"]}
    ws = load_workbook(path, data_only=True)["Review"]
    counts, problems = {}, []
    for row in ws.iter_rows(min_row=2, values_only=True):
        if not row or not row[0] or row[0] not in by_id:
            continue
        cid, *_ = row
        has, types, sev, spans, ref, why, verdict, comment, reviewer = (row[i] for i in range(5, 14))
        c = by_id[cid]
        types = [t.strip() for t in str(types or "").replace(";", ",").split(",") if t.strip()]
        bad = [t for t in types if t not in ISSUE_TYPES]
        if bad:
            problems.append(f"{cid}: unknown problem type {bad}")
            continue
        has = str(has or "").strip().lower().startswith("y")
        if has and not types:
            problems.append(f"{cid}: marked as having a problem but no problem type given")
            continue
        sev = str(sev or "").strip().lower() or ("minor" if has else "none")
        c["gold"].update({
            "has_issue": has, "issue_types": types if has else [],
            "grammatical": not (set(types) & GRAM) if has else True,
            "socially_appropriate": not (set(types) & SOC) if has else True,
            "severity": sev if has else "none",
            "spans": [s.strip() for s in str(spans or "").split("|") if s.strip()] if has else [],
            "reference": str(ref or "") if has else "", "note": str(why or ""),
        })
        status = {"approve": "approved", "edited": "fixed", "remove": "removed"}.get(str(verdict or "").strip().lower(), "draft")
        c["review"] = {"status": status, "reviewer": str(reviewer or ""), "comment": str(comment or "")}
        counts[status] = counts.get(status, 0) + 1
    CASES.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", "utf-8")
    print("Updated cases.json:", ", ".join(f"{v} {k}" for k, v in sorted(counts.items())))
    for p in problems:
        print("Skipped", p)


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in ("export", "import"):
        sys.exit(__doc__)
    if sys.argv[1] == "export":
        export(sys.argv[2] if len(sys.argv) > 2 else "review.xlsx")
    else:
        if len(sys.argv) < 3:
            sys.exit("Give the reviewed .xlsx file: review_xlsx.py import review.xlsx")
        import_(sys.argv[2])
