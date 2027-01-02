"""Write the simulated conversations to a spreadsheet, to read them or have a Korean teacher check them.
    python3 eval/simulated/review_xlsx.py [out.xlsx]      needs openpyxl
"""
import json
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

HERE = Path(__file__).resolve().parent
data = json.loads((HERE / "conversations.json").read_text("utf-8"))
people = json.loads((HERE / "personas.json").read_text("utf-8"))
scenes = {s["id"]: s for s in json.loads((HERE.parent.parent / "server/scenes/scenarios.json").read_text("utf-8"))}
persona = {p["id"]: p for p in people["personas"]}

fill = lambda c: PatternFill("solid", fgColor=c)
HEAD, LEARNER, SLIP, EDIT, TITLE = fill("2C4E9A"), fill("E8EEF9"), fill("FBE3DF"), fill("FFF6D5"), fill("DDDDDD")
wb = Workbook()


def sheet(name, cols):
    ws = wb.create_sheet(name)
    ws.append([c for c, _ in cols])
    for i, (_, w) in enumerate(cols, 1):
        c = ws.cell(1, i)
        c.font, c.fill, c.alignment = Font(bold=True, color="FFFFFF"), HEAD, Alignment(wrap_text=True, vertical="center")
        ws.column_dimensions[c.column_letter].width = w
    ws.freeze_panes = "A2"
    return ws


def style(ws, colour=None, bold=False):
    for c in ws[ws.max_row]:
        c.alignment = Alignment(wrap_text=True, vertical="top")
        if colour:
            c.fill = colour
        if bold:
            c.font = Font(bold=True)


turns = [t for c in data["conversations"] for t in c["turns"]]
slips = sum(bool(t["coach"] and t["coach"]["has_issue"]) for t in turns)
ws = wb.active
ws.title = "Read me"
ws.column_dimensions["A"].width = 110
for line in [
    "Simulated group conversations for testing the Real-life scenarios chatbot",
    "SIMULATED DATA. No real learner wrote any of this. An AI (Claude) drafted the messages, the labels and the character lines.",
    f"{len(data['conversations'])} conversations, {len(turns)} learner messages, {slips} with a deliberate mistake, {len(persona)} invented learners, {len(scenes)} scenes.",
    "Blue rows are the learner, red rows are learner messages with a mistake, white rows are example replies from the characters.",
    "For the Korean teacher: read each blue or red row. Is the Korean what a learner could really say? Is the mistake label right? Is the correction natural?",
    "Choose a verdict in the yellow column (approve, edited or remove) and write what should change in the comment. For white rows, comment only if the Korean is unnatural.",
]:
    ws.append([line])
    ws.cell(ws.max_row, 1).alignment = Alignment(wrap_text=True)
ws["A1"].font = Font(bold=True, size=14)

ws = sheet("Conversations", [("ID", 13), ("Speaker", 16), ("Speaking to", 13), ("Korean", 48), ("English", 42), ("Mistake?", 10), ("Type", 18), ("Wrong words", 20), ("Correct version", 42), ("Why", 42), ("A good reply…", 38), ("Memory question: the answer is", 24), ("Verdict", 11), ("Comment", 32)])
verdict = DataValidation(type="list", formula1='"approve,edited,remove"', allow_blank=True)
ws.add_data_validation(verdict)
for conv in data["conversations"]:
    sc, p = scenes[conv["scene_id"]], persona[conv["persona_id"]]
    name = {c["id"]: c["name"] for c in sc["cast"]} | {"all": "everyone"}
    ws.append([conv["id"], f'{sc["title"]}. Learner: {p["name"]}, TOPIK {conv["learner_level"]}. {conv["summary"]}'] + [""] * 12)
    ws.merge_cells(start_row=ws.max_row, start_column=2, end_row=ws.max_row, end_column=14)
    style(ws, TITLE, True)
    for o in sc["opening"]:
        ws.append(["", name[o["speaker"]], "", o["text"], o["en"]] + [""] * 9)
        style(ws)
    facts = {}
    for t in conv["turns"]:
        k = t["coach"]
        bad = bool(k and k["has_issue"])
        ws.append([t["id"].removeprefix("sim-"), p["name"], name[t["to"]], t["text"], t["en"], ("yes, " + k["severity"]) if bad else "no" if k else "not scored",
                   ", ".join(k["issue_types"]) if bad else "", " / ".join(k["spans"]) if bad else "", k["reference"] if bad else "", k["note"] if bad else "",
                   t["must"], facts[t["recall"]["key"]] if t["recall"] else "", "", ""])
        style(ws, SLIP if bad else LEARNER)
        for col in (13, 14):
            ws.cell(ws.max_row, col).fill = EDIT
        verdict.add(ws.cell(ws.max_row, 13))
        if t["fact"]:
            facts[t["fact"]["key"]] = t["fact"]["text"]
        for l in t["lines"]:
            ws.append(["", name[l["speaker"]], "", l["text"], l["en"]] + [""] * 9)
            style(ws)
ws.freeze_panes = "E2"

ws = sheet("Learners", [("Name (invented)", 22), ("From", 16), ("TOPIK level", 12), ("Style", 46), ("Typical mistakes (assumed)", 56), ("Conversations", 30)])
for p in people["personas"]:
    ws.append([p["name"], p["from"], p["topik_level"], p["style"], "; ".join(p["typical_slips"]), ", ".join(c["id"] for c in data["conversations"] if c["persona_id"] == p["id"])])
    style(ws)

out = sys.argv[1] if len(sys.argv) > 1 else "simulated-group-chats.xlsx"
wb.save(out)
print("Saved", out)
