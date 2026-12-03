"""Generates the blank Excel templates the app copies into each user's Google Drive folder
when it is linked (only the files that are missing). Usage: python3 scripts/make-templates.py templates
The file, sheet and column names stay in Portuguese: they are what the user sees in Excel."""
import sys, datetime
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

out = sys.argv[1] if len(sys.argv) > 1 else "templates"
thin = Side(style="thin", color="BFBFBF"); box = Border(left=thin, right=thin, top=thin, bottom=thin)
head = PatternFill("solid", fgColor="4F46E5"); wk = PatternFill("solid", fgColor="EEF2FF")
white = Font(bold=True, color="FFFFFF"); bold = Font(bold=True)
EUR = '#,##0.00 €'
MES = [f"Mes{m:02d}" for m in range(1, 13)]

def header(ws):
    for c in ws[1]: c.font = white; c.fill = head; c.alignment = Alignment(horizontal="center")

# Compras.xlsx: one row per brand (the app adds brand rows, with the row Total formula).
wb = Workbook(); ws = wb.active; ws.title = "Compras"
ws.append(["Descricao"] + MES + ["Total"])
header(ws)
for r in range(2, 102):  # rows pre-formatted (EUR) for the brands
    for c in range(2, 15): ws.cell(r, c).number_format = EUR
ws.column_dimensions["A"].width = 22
for c in range(2, 15): ws.column_dimensions[get_column_letter(c)].width = 12
ws.freeze_panes = "B2"
wb.save(f"{out}/Compras.xlsx")

# Vendas.xlsx: the app reads and writes the Total row (one value per month).
wb = Workbook(); ws = wb.active; ws.title = "Vendas"
ws.append(["Vendas"] + MES)
header(ws)
ws.append(["Total"] + [None] * 12)
ws["A2"].font = bold
for c in ws[2][1:]: c.number_format = EUR
ws.column_dimensions["A"].width = 16
for c in range(2, 14): ws.column_dimensions[get_column_letter(c)].width = 12
wb.save(f"{out}/Vendas.xlsx")

# Despesas.xlsx: 12 sheets (Janeiro…Dezembro), days in rows 5–35. The year (O2) is written by the app.
MONTHS = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"]
HEAD = {"A":"Semana","B":"Dia","C":"Dia sem.","D":"Viatura","E":"Material escritório","F":"Combustível","G":"Almoços",
        "H":"Jantares","I":"Refeições gerais","J":"Estadias","K":"Observações","L":"Parques","M":"Portagens","N":"Outros","O":"Total"}
wb = Workbook(); wb.remove(wb.active)
for mi, name in enumerate(MONTHS):
    ws = wb.create_sheet(name)
    ws["A1"] = "Mapa de despesas — " + name; ws["A1"].font = Font(bold=True, size=14)
    ws["N2"] = "Ano"; ws["N2"].font = bold
    if mi > 0: ws["O2"] = "=Janeiro!O2"
    for col, txt in HEAD.items():
        c = ws[f"{col}4"]; c.value = txt; c.font = white; c.fill = head; c.border = box
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for r in range(5, 36):
        for col in "ABCDEFGHIJKLMNO":
            ws[f"{col}{r}"].border = box
        for col in "DEFGHIJLMNO": ws[f"{col}{r}"].number_format = EUR
        ws[f"O{r}"] = f"=SUM(D{r}:J{r})+SUM(L{r}:N{r})"
    ws["C37"] = "Total"; ws["C37"].font = bold
    for col in "DEFGHIJLMNO":
        ws[f"{col}37"] = f"=SUM({col}5:{col}35)"; ws[f"{col}37"].font = bold; ws[f"{col}37"].number_format = EUR
    ws.column_dimensions["K"].width = 24
    for col in "DEFGHIJLMNO": ws.column_dimensions[col].width = 12
    ws.freeze_panes = "D5"
wb.save(f"{out}/Despesas.xlsx")

# Combustiveis.xlsx: header + example row (rows starting with "Ex.:" are kept by the app).
wb = Workbook(); ws = wb.active; ws.title = "Combustíveis"
ws.append(["Nº Cartão", "Data", "Hora", "Posto", "Zona", "Nome", "Kms", "Preço", "Produto", "Quantidade (L)"])
header(ws)
ws.append(["Ex.: 1234", "2026-01-05", "08:30", "Posto Exemplo", "Lisboa", "Nome", 12345, 60.00, "Gasóleo", 36.5])
for i, w in enumerate([12, 12, 8, 18, 12, 16, 10, 10, 12, 14], start=1): ws.column_dimensions[get_column_letter(i)].width = w
wb.save(f"{out}/Combustiveis.xlsx")
print("ok")
