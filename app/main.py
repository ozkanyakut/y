"""Web application for yarn production, traceability, inventory, and shipment."""

from __future__ import annotations

import html
import json
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .db import ROOT, change_stock, connect, ensure_packaging_rules, initialize, row, rows, scalar, transaction, utc_now


APP_DIR = Path(__file__).resolve().parent
app = FastAPI(title="İplik İzlenebilirlik", version="0.1.0")
app.mount("/static", StaticFiles(directory=APP_DIR / "static"), name="static")


class Payload(BaseModel):
    data: dict[str, Any] = Field(default_factory=dict)


def error(message: str, status_code: int = 400) -> None:
    raise HTTPException(status_code=status_code, detail=message)


def get_item(connection, sku: str) -> dict[str, Any]:
    result = row(connection.execute("SELECT * FROM items WHERE sku = ? AND active = 1", (sku.strip().upper(),)))
    if not result:
        error(f"'{sku}' stok kartı bulunamadı.", 404)
    return result


def get_warehouse(connection, code: str) -> dict[str, Any]:
    result = row(connection.execute("SELECT * FROM warehouses WHERE code = ? AND active = 1", (code.strip().upper(),)))
    if not result:
        error(f"'{code}' depo kodu bulunamadı.", 404)
    return result


def get_work_order(connection, work_order_id: int) -> dict[str, Any]:
    result = row(connection.execute("SELECT * FROM work_orders WHERE id = ?", (work_order_id,)))
    if not result:
        error("İş emri bulunamadı.", 404)
    return result


def get_carton(connection, barcode: str) -> dict[str, Any]:
    result = row(connection.execute("SELECT * FROM cartons WHERE barcode = ?", (barcode.strip().upper(),)))
    if not result:
        error("Koli bulunamadı.", 404)
    return result


def next_code(connection, prefix: str) -> str:
    serial = int(scalar(connection, "SELECT COUNT(*) FROM work_orders") or 0) + 1
    if prefix == "SO":
        serial = int(scalar(connection, "SELECT COUNT(*) FROM sales_orders") or 0) + 1
    elif prefix == "QS":
        serial = int(scalar(connection, "SELECT COUNT(*) FROM quality_sessions") or 0) + 1
    elif prefix == "C":
        serial = int(scalar(connection, "SELECT COUNT(*) FROM cartons") or 0) + 1
    return f"{prefix}-{datetime.now().strftime('%Y%m%d')}-{serial:05d}"


def json_response(data: Any) -> dict[str, Any]:
    return {"ok": True, "data": data}


def active_recipe(connection, item_id: int) -> dict[str, Any]:
    recipe = row(
        connection.execute(
            """SELECT * FROM recipes WHERE finished_item_id = ? AND active = 1
               ORDER BY id DESC LIMIT 1""",
            (item_id,),
        )
    )
    if not recipe:
        error("Bu mamul için aktif reçete bulunamadı.")
    lines = rows(
        connection.execute(
            """SELECT rl.*, i.sku, i.name FROM recipe_lines rl
               JOIN items i ON i.id = rl.raw_item_id WHERE rl.recipe_id = ?""",
            (recipe["id"],),
        )
    )
    return {**recipe, "lines": lines}


def find_stock_lot(connection, stock_lot_id: int) -> dict[str, Any]:
    result = row(
        connection.execute(
            """SELECT sl.*, i.sku, i.name, w.code AS warehouse_code
               FROM stock_lots sl JOIN items i ON i.id = sl.item_id
               JOIN warehouses w ON w.id = sl.warehouse_id WHERE sl.id = ?""",
            (stock_lot_id,),
        )
    )
    if not result:
        error("Seçilen stok lotu bulunamadı.", 404)
    return result


def packaging_source(connection, item_id: int, needed: float) -> dict[str, Any]:
    result = row(
        connection.execute(
            """SELECT sl.* FROM stock_lots sl JOIN warehouses w ON w.id = sl.warehouse_id
               WHERE sl.item_id = ? AND w.warehouse_type = 'raw' AND sl.quantity >= ?
               ORDER BY sl.created_at LIMIT 1""",
            (item_id, needed),
        )
    )
    if not result:
        item = row(connection.execute("SELECT sku, name FROM items WHERE id = ?", (item_id,)))
        error(f"{item['sku']} için yeterli ambalaj stoku yok.")
    return result


def consume_packaging(
    connection, product_id: int, bobbin_count: int, reference: str, actor: str, *, include_per_bobbin: bool
) -> None:
    ensure_packaging_rules(connection)
    rules = rows(
        connection.execute(
            """SELECT pr.*, i.sku FROM packaging_rules pr
               JOIN items i ON i.id = pr.packaging_item_id
               WHERE pr.finished_item_id = ? AND pr.active = 1""",
            (product_id,),
        )
    )
    if not rules:
        error("Bu mamul için ambalaj tüketim kuralı bulunamadı.")
    for rule in rules:
        if rule["consumption_basis"] == "per_bobbin" and not include_per_bobbin and rule["sku"] != "AMB-POS":
            continue
        quantity = rule["quantity"] * (bobbin_count if rule["consumption_basis"] == "per_bobbin" else 1)
        source = packaging_source(connection, rule["packaging_item_id"], quantity)
        change_stock(
            connection,
            item_id=rule["packaging_item_id"],
            lot_code=source["lot_code"],
            warehouse_id=source["warehouse_id"],
            quality_grade="n/a",
            delta=-quantity,
            movement_type="packaging_consumption",
            reference_type="carton",
            reference_id=reference,
            actor=actor,
            note=f"{rule['sku']} ambalaj tüketimi",
        )


def consume_recipe_for_output(connection, work_order_id: int, output_kg: float, reference: str, actor: str) -> None:
    materials = rows(
        connection.execute(
            """SELECT wom.*, sl.lot_code, sl.warehouse_id AS raw_warehouse_id
               FROM work_order_materials wom
               JOIN stock_lots sl ON sl.id = wom.source_stock_lot_id
               WHERE wom.work_order_id = ?""",
            (work_order_id,),
        )
    )
    if not materials:
        error("İş emrine hammadde lotu bağlanmamış.")
    production = get_warehouse(connection, "ISL")
    for material in materials:
        planned_per_kg = material["theoretical_qty"] / get_work_order(connection, work_order_id)["planned_quantity_kg"]
        needed = round(output_kg * planned_per_kg, 3)
        production_lot = row(
            connection.execute(
                """SELECT * FROM stock_lots WHERE item_id = ? AND lot_code = ? AND warehouse_id = ?
                   AND quality_grade = 'n/a'""",
                (material["raw_item_id"], material["lot_code"], production["id"]),
            )
        )
        if not production_lot or production_lot["quantity"] + 0.0001 < needed:
            error("İşletme deposunda reçete tüketimi için yeterli hammadde yok.")
        change_stock(
            connection,
            item_id=material["raw_item_id"],
            lot_code=material["lot_code"],
            warehouse_id=production["id"],
            quality_grade="n/a",
            delta=-needed,
            movement_type="production_consumption",
            reference_type="carton",
            reference_id=reference,
            actor=actor,
        )
        connection.execute(
            "UPDATE work_order_materials SET consumed_qty = consumed_qty + ? WHERE id = ?",
            (needed, material["id"]),
        )


def all_data(connection) -> dict[str, Any]:
    items = rows(connection.execute("SELECT * FROM items ORDER BY category, sku"))
    warehouses = rows(connection.execute("SELECT * FROM warehouses ORDER BY id"))
    stock_lots = rows(
        connection.execute(
            """SELECT sl.*, i.sku, i.name AS item_name, i.category, w.code AS warehouse_code, w.name AS warehouse_name
               FROM stock_lots sl JOIN items i ON i.id = sl.item_id
               JOIN warehouses w ON w.id = sl.warehouse_id WHERE sl.quantity > 0
               ORDER BY i.sku, sl.lot_code"""
        )
    )
    recipes = rows(
        connection.execute(
            """SELECT r.*, i.sku, i.name FROM recipes r JOIN items i ON i.id = r.finished_item_id
               ORDER BY i.sku, r.id DESC"""
        )
    )
    for recipe in recipes:
        recipe["lines"] = rows(
            connection.execute(
                """SELECT rl.grams_per_kg, i.sku, i.name FROM recipe_lines rl JOIN items i ON i.id = rl.raw_item_id
                   WHERE rl.recipe_id = ?""",
                (recipe["id"],),
            )
        )
    work_orders = rows(
        connection.execute(
            """SELECT wo.*, i.sku, i.name AS product_name,
               (SELECT COUNT(*) FROM teams t WHERE t.work_order_id = wo.id) AS team_count,
               (SELECT COUNT(*) FROM bobbins b WHERE b.work_order_id = wo.id) AS bobbin_count
               FROM work_orders wo JOIN items i ON i.id = wo.product_item_id ORDER BY wo.id DESC"""
        )
    )
    cartons = rows(
        connection.execute(
            """SELECT c.*, i.sku, i.name AS product_name, w.code AS warehouse_code,
               (SELECT COUNT(*) FROM carton_bobbins cb WHERE cb.carton_id = c.id AND cb.removed_at IS NULL) AS bobbin_count
               FROM cartons c JOIN items i ON i.id = c.product_item_id JOIN warehouses w ON w.id = c.warehouse_id
               ORDER BY c.id DESC"""
        )
    )
    orders = rows(
        connection.execute("SELECT * FROM sales_orders ORDER BY id DESC"))
    for order_record in orders:
        order_record["lines"] = rows(
            connection.execute(
                """SELECT sol.*, i.sku, i.name AS product_name FROM sales_order_lines sol
                   JOIN items i ON i.id = sol.product_item_id WHERE sol.sales_order_id = ?""",
                (order_record["id"],),
            )
        )
    summary = {
        "work_orders": scalar(connection, "SELECT COUNT(*) FROM work_orders WHERE status NOT IN ('closed')"),
        "open_cartons": scalar(connection, "SELECT COUNT(*) FROM cartons WHERE status IN ('open', 'closed', 'reserved')"),
        "ready_bobbins": scalar(connection, "SELECT COUNT(*) FROM bobbins WHERE status = 'ready_to_pack'"),
        "finished_kg": round(float(scalar(connection, "SELECT COALESCE(SUM(quantity), 0) FROM stock_lots sl JOIN warehouses w ON w.id = sl.warehouse_id WHERE w.warehouse_type = 'finished'") or 0), 3),
    }
    return {
        "summary": summary,
        "items": items,
        "warehouses": warehouses,
        "stockLots": stock_lots,
        "recipes": recipes,
        "workOrders": work_orders,
        "cartons": cartons,
        "orders": orders,
        "defectCodes": rows(connection.execute("SELECT * FROM defect_codes ORDER BY stage, code")),
    }


@app.on_event("startup")
def start() -> None:
    initialize()


@app.get("/", response_class=HTMLResponse)
def home() -> FileResponse:
    return FileResponse(APP_DIR / "static" / "index.html", headers={"Cache-Control": "no-store"})


@app.get("/api/bootstrap")
def bootstrap() -> dict[str, Any]:
    with connect() as connection:
        return json_response(all_data(connection))


@app.get("/api/reports/stock")
def stock_report() -> dict[str, Any]:
    with transaction() as connection:
        return json_response(rows(connection.execute(
            """SELECT m.created_at, i.sku, i.name, sl.lot_code, w.name AS warehouse,
                      m.movement_type, m.quantity_delta, i.uom, m.reference_id, m.actor, m.note
               FROM stock_movements m JOIN stock_lots sl ON sl.id = m.stock_lot_id
               JOIN items i ON i.id = sl.item_id JOIN warehouses w ON w.id = sl.warehouse_id
               ORDER BY m.id DESC"""
        )))


@app.get("/api/reports/quality")
def quality_report() -> dict[str, Any]:
    with transaction() as connection:
        return json_response(rows(connection.execute(
            """SELECT r.created_at, s.code, s.stage, wo.number, t.team_number, b.barcode,
                      s.cart_code, s.standard_bobbin_barcode, s.standard_sequence_number,
                      r.sequence_number, r.result, d.code AS defect_code, d.name AS defect_name,
                      r.resulting_grade, s.created_by, r.note
               FROM quality_results r JOIN quality_sessions s ON s.id = r.session_id
               JOIN bobbins b ON b.id = r.bobbin_id JOIN teams t ON t.id = b.team_id
               JOIN work_orders wo ON wo.id = b.work_order_id
               LEFT JOIN defect_codes d ON d.id = r.defect_code_id
               ORDER BY s.id DESC, COALESCE(r.sequence_number, r.id)"""
        )))


@app.post("/api/items")
def create_item(payload: Payload) -> dict[str, Any]:
    data = payload.data
    sku = str(data.get("sku", "")).strip().upper()
    name = str(data.get("name", "")).strip()
    category = data.get("category")
    uom = str(data.get("uom", "kg")).strip()
    if not sku or not name or category not in {"raw_material", "packaging", "finished_good"}:
        error("Stok kodu, ad ve geçerli stok türü zorunludur.")
    try:
        with transaction() as connection:
            connection.execute(
                "INSERT INTO items (sku, name, category, uom, created_at) VALUES (?, ?, ?, ?, ?)",
                (sku, name, category, uom, utc_now()),
            )
    except Exception as exc:
        error("Stok kodu zaten kullanılıyor." if "UNIQUE" in str(exc) else str(exc))
    return json_response({"message": "Stok kartı oluşturuldu."})


@app.patch("/api/items/{item_id}")
def update_item(item_id: int, payload: Payload) -> dict[str, Any]:
    data = payload.data
    name = str(data.get("name") or "").strip()
    category = data.get("category")
    uom = str(data.get("uom") or "").strip()
    if not name or not uom or category not in {"raw_material", "packaging", "finished_good"}:
        error("Ad, birim ve geçerli stok türü zorunludur.")
    with transaction() as connection:
        item = row(connection.execute("SELECT * FROM items WHERE id = ?", (item_id,)))
        if not item:
            error("Stok kartı bulunamadı.", 404)
        if "sku" in data and data["sku"] != item["sku"]:
            error("Stok kodu değiştirilemez.")
        if (category, uom) != (item["category"], item["uom"]):
            for table, column in (
                ("stock_lots", "item_id"), ("recipes", "finished_item_id"),
                ("recipe_lines", "raw_item_id"), ("packaging_rules", "packaging_item_id"),
                ("packaging_rules", "finished_item_id"), ("sales_order_lines", "product_item_id"),
            ):
                if scalar(connection, f"SELECT 1 FROM {table} WHERE {column} = ? LIMIT 1", (item_id,)):
                    error("İşlem görmüş kartın türü veya birimi değiştirilemez. Kart adını düzenleyebilirsiniz.")
        connection.execute("UPDATE items SET name = ?, category = ?, uom = ? WHERE id = ?", (name, category, uom, item_id))
    return json_response({"message": "Stok kartı güncellendi."})


@app.post("/api/recipes")
def create_recipe(payload: Payload) -> dict[str, Any]:
    data = payload.data
    lines = data.get("lines", [])
    with transaction() as connection:
        product = get_item(connection, str(data.get("finishedSku", "")))
        if product["category"] != "finished_good":
            error("Reçete yalnız mamul stok kartı için tanımlanabilir.")
        if not lines:
            error("En az bir reçete satırı girilmelidir.")
        normalized = []
        for line_data in lines:
            raw = get_item(connection, str(line_data.get("rawSku", "")))
            grams = float(line_data.get("gramsPerKg", 0))
            if raw["category"] != "raw_material" or grams <= 0:
                error("Reçete yalnız hammadde satırlarından oluşur.")
            normalized.append((raw, grams))
        if abs(sum(item[1] for item in normalized) - 1000) > 0.01:
            error("Reçete satırları toplamı 1.000 gram olmalıdır.")
        revision = str(data.get("revision", "R1")).strip().upper()
        if not revision:
            error("Reçete sürümü zorunludur.")
        if len({raw["id"] for raw, _ in normalized}) != len(normalized):
            error("Aynı hammadde reçeteye birden fazla eklenemez.")
        if scalar(connection, "SELECT COUNT(*) FROM recipes WHERE finished_item_id = ? AND revision = ?", (product["id"], revision)):
            error("Bu mamul için aynı reçete sürümü mevcut. Yeni bir sürüm girin.")
        connection.execute("UPDATE recipes SET active = 0 WHERE finished_item_id = ?", (product["id"],))
        recipe_id = connection.execute(
            "INSERT INTO recipes (finished_item_id, revision, created_at) VALUES (?, ?, ?)",
            (product["id"], revision, utc_now()),
        ).lastrowid
        connection.executemany(
            "INSERT INTO recipe_lines (recipe_id, raw_item_id, grams_per_kg) VALUES (?, ?, ?)",
            [(recipe_id, raw["id"], grams) for raw, grams in normalized],
        )
    return json_response({"message": "Reçete kaydedildi."})


@app.post("/api/purchase-receipts")
def purchase_receipt(payload: Payload) -> dict[str, Any]:
    data = payload.data
    quantity = float(data.get("quantity", 0))
    if quantity <= 0:
        error("Miktar sıfırdan büyük olmalıdır.")
    with transaction() as connection:
        item = get_item(connection, str(data.get("itemSku", "")))
        if item["category"] == "finished_good":
            error("Satın alma kabulü mamul için kullanılamaz.")
        warehouse = get_warehouse(connection, str(data.get("warehouseCode", "HAM")))
        lot_code = str(data.get("lotCode", "")).strip().upper()
        if not lot_code:
            error("Tedarikçi lotu / iç lot numarası zorunludur.")
        change_stock(
            connection,
            item_id=item["id"],
            lot_code=lot_code,
            supplier_lot_code=str(data.get("supplierLotCode") or lot_code).strip(),
            warehouse_id=warehouse["id"],
            quality_grade="n/a",
            delta=quantity,
            movement_type="purchase_receipt",
            reference_type="purchase_receipt",
            reference_id=str(data.get("receiptNo") or f"GR-{utc_now()}"),
            actor=str(data.get("actor") or "Satın alma"),
        )
    return json_response({"message": "Satın alma kabulü stoğa işlendi."})


@app.post("/api/work-orders")
def create_work_order(payload: Payload) -> dict[str, Any]:
    data = payload.data
    planned = float(data.get("plannedQtyKg", 0))
    machine = str(data.get("machineCode", "")).strip().upper()
    allocations = data.get("materialAllocations", [])
    if planned <= 0 or not machine:
        error("Makine ve planlanan kg zorunludur.")
    with transaction() as connection:
        product = get_item(connection, str(data.get("productSku", "")))
        if product["category"] != "finished_good":
            error("İş emri mamul stok kartı için açılmalıdır.")
        recipe = active_recipe(connection, product["id"])
        allocation_by_sku = {str(entry.get("rawSku", "")).upper(): entry for entry in allocations}
        if {line["sku"] for line in recipe["lines"]} != set(allocation_by_sku):
            error("Reçetedeki her hammadde için bir hammadde lotu seçilmelidir.")
        number = next_code(connection, "IE")
        finished_lot = f"ML-{number.replace('IE-', '')}"
        snapshot = json.dumps({"revision": recipe["revision"], "lines": recipe["lines"]}, ensure_ascii=False)
        work_order_id = connection.execute(
            """INSERT INTO work_orders
               (number, product_item_id, machine_code, planned_quantity_kg, finished_lot_code, recipe_revision, recipe_snapshot, status, created_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'released', ?, ?)""",
            (number, product["id"], machine, planned, finished_lot, recipe["revision"], snapshot, str(data.get("actor") or "Üretim Şefi"), utc_now()),
        ).lastrowid
        for recipe_line in recipe["lines"]:
            allocation = allocation_by_sku[recipe_line["sku"]]
            source = find_stock_lot(connection, int(allocation.get("stockLotId", 0)))
            if source["item_id"] != recipe_line["raw_item_id"] or source["warehouse_code"] != "HAM":
                error(f"{recipe_line['sku']} için hammadde deposundaki uygun lot seçilmelidir.")
            theoretical = round(planned * recipe_line["grams_per_kg"] / 1000, 3)
            requested = float(allocation.get("requestedQty", theoretical))
            if requested < theoretical:
                error(f"{recipe_line['sku']} için talep, teorik ihtiyacın altında olamaz.")
            connection.execute(
                """INSERT INTO work_order_materials
                   (work_order_id, raw_item_id, source_stock_lot_id, theoretical_qty, requested_qty)
                   VALUES (?, ?, ?, ?, ?)""",
                (work_order_id, recipe_line["raw_item_id"], source["id"], theoretical, requested),
            )
    return json_response({"message": "İş emri ve hammadde talebi oluşturuldu.", "workOrderId": work_order_id, "number": number, "finishedLot": finished_lot})


@app.get("/api/work-orders/{work_order_id}")
def work_order_detail(work_order_id: int) -> dict[str, Any]:
    with connect() as connection:
        work_order = get_work_order(connection, work_order_id)
        work_order["materials"] = rows(
            connection.execute(
                """SELECT wom.*, i.sku, i.name, sl.lot_code, sl.quantity AS raw_remaining
                   FROM work_order_materials wom JOIN items i ON i.id = wom.raw_item_id
                   JOIN stock_lots sl ON sl.id = wom.source_stock_lot_id WHERE wom.work_order_id = ?""",
                (work_order_id,),
            )
        )
        work_order["teams"] = rows(
            connection.execute(
                """SELECT t.*, COUNT(b.id) AS bobbin_count FROM teams t LEFT JOIN bobbins b ON b.team_id = t.id
                   WHERE t.work_order_id = ? GROUP BY t.id ORDER BY t.team_number""",
                (work_order_id,),
            )
        )
        return json_response(work_order)


@app.post("/api/work-orders/{work_order_id}/transfers")
def transfer_material(work_order_id: int, payload: Payload) -> dict[str, Any]:
    data = payload.data
    amount = float(data.get("quantity", 0))
    direction = data.get("direction")
    if amount <= 0 or direction not in {"to_production", "return"}:
        error("Geçerli transfer yönü ve miktarı girilmelidir.")
    with transaction() as connection:
        get_work_order(connection, work_order_id)
        material = row(connection.execute("SELECT * FROM work_order_materials WHERE id = ? AND work_order_id = ?", (data.get("materialId"), work_order_id)))
        if not material:
            error("İş emri malzeme satırı bulunamadı.", 404)
        source = find_stock_lot(connection, material["source_stock_lot_id"])
        raw = get_warehouse(connection, "HAM")
        production = get_warehouse(connection, "ISL")
        actor = str(data.get("actor") or "Depo Sorumlusu")
        if direction == "to_production":
            change_stock(connection, item_id=material["raw_item_id"], lot_code=source["lot_code"], warehouse_id=raw["id"], quality_grade="n/a", delta=-amount, movement_type="warehouse_transfer_out", reference_type="work_order", reference_id=str(work_order_id), actor=actor)
            change_stock(connection, item_id=material["raw_item_id"], lot_code=source["lot_code"], warehouse_id=production["id"], quality_grade="n/a", delta=amount, movement_type="warehouse_transfer_in", reference_type="work_order", reference_id=str(work_order_id), actor=actor, supplier_lot_code=source["supplier_lot_code"])
            connection.execute("UPDATE work_order_materials SET transferred_qty = transferred_qty + ? WHERE id = ?", (amount, material["id"]))
        else:
            change_stock(connection, item_id=material["raw_item_id"], lot_code=source["lot_code"], warehouse_id=production["id"], quality_grade="n/a", delta=-amount, movement_type="warehouse_return_out", reference_type="work_order", reference_id=str(work_order_id), actor=actor)
            change_stock(connection, item_id=material["raw_item_id"], lot_code=source["lot_code"], warehouse_id=raw["id"], quality_grade="n/a", delta=amount, movement_type="warehouse_return_in", reference_type="work_order", reference_id=str(work_order_id), actor=actor, supplier_lot_code=source["supplier_lot_code"])
            connection.execute("UPDATE work_order_materials SET returned_qty = returned_qty + ? WHERE id = ?", (amount, material["id"]))
    return json_response({"message": "Depo transferi kaydedildi."})


@app.post("/api/work-orders/{work_order_id}/teams")
def create_team(work_order_id: int, payload: Payload) -> dict[str, Any]:
    data = payload.data
    team_number = int(data.get("teamNumber", 0))
    if team_number <= 0:
        error("Takım numarası girilmelidir.")
    with transaction() as connection:
        work_order = get_work_order(connection, work_order_id)
        if work_order["status"] in {"completed", "closed"}:
            error("Kapanmış iş emrine takım eklenemez.")
        try:
            team_id = connection.execute(
                "INSERT INTO teams (work_order_id, team_number, created_at) VALUES (?, ?, ?)",
                (work_order_id, team_number, utc_now()),
            ).lastrowid
        except Exception as exc:
            error("Bu takım numarası iş emrinde zaten var." if "UNIQUE" in str(exc) else str(exc))
        connection.executemany(
            """INSERT INTO bobbins
               (barcode, work_order_id, team_id, position_number, product_item_id, finished_lot_code, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            [
                (f"B-{work_order['number']}-{team_number:03d}-{position:03d}", work_order_id, team_id, position, work_order["product_item_id"], work_order["finished_lot_code"], utc_now())
                for position in range(1, 145)
            ],
        )
        connection.execute("UPDATE work_orders SET status = 'in_production' WHERE id = ?", (work_order_id,))
    return json_response({"message": "144 bobin etiketi oluşturuldu.", "teamId": team_id, "labelsUrl": f"/labels/team/{team_id}"})


@app.post("/api/quality/transfers")
def transfer_to_quality(payload: Payload) -> dict[str, Any]:
    data = payload.data
    destination = data.get("destination", "awaiting_tefrik")
    if destination not in {"awaiting_tefrik", "sock_test"}:
        error("Geçerli kalite aşaması seçilmelidir.")
    with transaction() as connection:
        if data.get("teamId"):
            selected = rows(connection.execute("SELECT * FROM bobbins WHERE team_id = ? ORDER BY position_number", (int(data["teamId"]),)))
        else:
            codes = list(dict.fromkeys(str(code).strip().upper() for code in data.get("barcodes", [])))
            selected = []
            for code in codes:
                bobbin = row(connection.execute("SELECT * FROM bobbins WHERE barcode = ?", (code,)))
                if not bobbin:
                    error(f"Bobin bulunamadı: {code}")
                selected.append(bobbin)
        if not selected:
            error("Takım veya bobin seçilmelidir.")
        eligible = [b for b in selected if b["carton_id"] is None and b["status"] == "produced"]
        if not data.get("teamId") and any(b["carton_id"] is not None or b["status"] not in {"produced", destination} for b in selected):
            error("Yalnız üretilmiş veya tefrik bekleyen bobinler bu işlemle transfer edilebilir.")
        connection.executemany("UPDATE bobbins SET status = ? WHERE id = ? AND status = 'produced' AND carton_id IS NULL", [(destination, b["id"]) for b in eligible])
    target = "tefrike" if destination == "awaiting_tefrik" else "çorap örmeye"
    return json_response({"message": f"{len(eligible)} bobin {target} gönderildi. {len(selected) - len(eligible)} bobin mevcut aşamasında kaldı."})


@app.get("/api/team-progress")
def team_progress() -> dict[str, Any]:
    with transaction() as connection:
        return json_response(rows(connection.execute(
            """SELECT wo.number, wo.machine_code, t.team_number, COUNT(b.id) AS total,
                      SUM(CASE WHEN b.status = 'produced' THEN 1 ELSE 0 END) AS produced,
                      SUM(CASE WHEN b.status = 'sock_test' THEN 1 ELSE 0 END) AS sock,
                      SUM(CASE WHEN b.status = 'awaiting_tefrik' THEN 1 ELSE 0 END) AS sorting,
                      SUM(CASE WHEN b.status = 'ready_to_pack' THEN 1 ELSE 0 END) AS ready,
                      SUM(CASE WHEN b.status = 'packed' AND c.status = 'open' THEN 1 ELSE 0 END) AS open_carton,
                      SUM(CASE WHEN b.status = 'packed' AND c.status IN ('closed', 'reserved') THEN 1 ELSE 0 END) AS packed,
                      SUM(CASE WHEN b.status = 'shipped' THEN 1 ELSE 0 END) AS shipped
               FROM teams t JOIN work_orders wo ON wo.id = t.work_order_id
               LEFT JOIN bobbins b ON b.team_id = t.id LEFT JOIN cartons c ON c.id = b.carton_id
               GROUP BY t.id ORDER BY wo.id DESC, t.team_number"""
        )))


@app.post("/api/quality/sessions")
def create_quality_session(payload: Payload) -> dict[str, Any]:
    data = payload.data
    stage = data.get("stage")
    if stage not in {"sock", "sorting"}:
        error("Kalite aşaması seçilmelidir.")
    if stage == "sock" and (not str(data.get("cartCode", "")).strip() or not str(data.get("standardBobbinBarcode", "")).strip()):
        error("Çorap örme için araba ve standart bobin barkodu zorunludur.")
    with transaction() as connection:
        code = next_code(connection, "QS")
        session_id = connection.execute(
            """INSERT INTO quality_sessions
               (code, stage, cart_code, standard_bobbin_barcode, standard_sequence_number, created_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (
                code,
                stage,
                str(data.get("cartCode") or "").strip().upper() or None,
                str(data.get("standardBobbinBarcode") or "").strip().upper() or None,
                int(data["standardSequenceNumber"]) if data.get("standardSequenceNumber") else None,
                str(data.get("actor") or "Kalite"),
                utc_now(),
            ),
        ).lastrowid
    return json_response({"message": "Kalite seansı açıldı.", "sessionId": session_id, "code": code})


@app.post("/api/quality/sessions/{session_id}/results")
def record_quality_results(session_id: int, payload: Payload) -> dict[str, Any]:
    data = payload.data
    result_lines = data.get("results", [])
    if not result_lines:
        error("En az bir bobin sonucu gereklidir.")
    with transaction() as connection:
        session = row(connection.execute("SELECT * FROM quality_sessions WHERE id = ?", (session_id,)))
        if not session or session["status"] != "open":
            error("Açık kalite seansı bulunamadı.", 404)
        for index, result_line in enumerate(result_lines, start=1):
            barcode = str(result_line.get("barcode", "")).strip().upper()
            bobbin = row(connection.execute("SELECT * FROM bobbins WHERE barcode = ?", (barcode,)))
            if not bobbin:
                error(f"{barcode} bobini bulunamadı.")
            if bobbin["status"] in {"packed", "shipped"}:
                error(f"{barcode} paketlenmiş veya sevk edilmiş; kalite sonucu girilemez.")
            outcome = result_line.get("result", "pass")
            if outcome not in {"pass", "defect"}:
                error("Kalite sonucu geçer veya hatalı olmalıdır.")
            defect_id = None
            resulting_grade = bobbin["quality_grade"]
            if outcome == "defect":
                defect = row(connection.execute("SELECT * FROM defect_codes WHERE code = ? AND active = 1", (str(result_line.get("defectCode", "")).upper(),)))
                if not defect:
                    error("Hatalı sonuç için aktif hata kodu seçilmelidir.")
                if defect["stage"] not in {session["stage"], "both"}:
                    error("Bu hata kodu seçilen kalite aşamasında kullanılamaz.")
                defect_id = defect["id"]
                resulting_grade = defect["default_grade"]
            next_status = "awaiting_tefrik" if session["stage"] == "sock" else "ready_to_pack"
            connection.execute(
                """INSERT INTO quality_results
                   (session_id, bobbin_id, sequence_number, result, defect_code_id, note, previous_grade, resulting_grade, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (session_id, bobbin["id"], int(result_line.get("sequenceNumber") or index) if session["stage"] == "sock" else None, outcome, defect_id, str(result_line.get("note") or "").strip() or None, bobbin["quality_grade"], resulting_grade, utc_now()),
            )
            connection.execute("UPDATE bobbins SET quality_grade = ?, status = ? WHERE id = ?", (resulting_grade, next_status, bobbin["id"]))
        connection.execute("UPDATE quality_sessions SET status = 'completed' WHERE id = ?", (session_id,))
    return json_response({"message": "Kalite sonuçları kaydedildi."})


@app.post("/api/quality/sessions/{session_id}/team-results")
def record_team_quality_result(session_id: int, payload: Payload) -> dict[str, Any]:
    """Apply one quality result to all 144 bobbins of a team in a single audit event."""
    data = payload.data
    outcome = data.get("result", "pass")
    if outcome not in {"pass", "defect"}:
        error("Takım sonucu geçer veya hatalı olmalıdır.")
    with transaction() as connection:
        session = row(connection.execute("SELECT * FROM quality_sessions WHERE id = ?", (session_id,)))
        if not session or session["status"] != "open":
            error("Açık kalite seansı bulunamadı.", 404)
        team = row(
            connection.execute(
                "SELECT * FROM teams WHERE work_order_id = ? AND team_number = ?",
                (int(data.get("workOrderId", 0)), int(data.get("teamNumber", 0))),
            )
        )
        if not team:
            error("Seçilen iş emrinde takım bulunamadı.", 404)
        defect_id = None
        resulting_grade = None
        if outcome == "defect":
            defect = row(
                connection.execute("SELECT * FROM defect_codes WHERE code = ? AND active = 1", (str(data.get("defectCode", "")).upper(),))
            )
            if not defect:
                error("Hatalı takım sonucu için aktif hata kodu seçilmelidir.")
            if defect["stage"] not in {session["stage"], "both"}:
                error("Bu hata kodu seçilen kalite aşamasında kullanılamaz.")
            defect_id = defect["id"]
            resulting_grade = defect["default_grade"]
        bobbins = rows(connection.execute("SELECT * FROM bobbins WHERE team_id = ? ORDER BY position_number", (team["id"],)))
        if len(bobbins) != 144:
            error("Takımın 144 bobini tamamlanmadan takım bazlı kalite sonucu girilemez.")
        if any(bobbin["status"] in {"packed", "shipped"} for bobbin in bobbins):
            error("Paketlenmiş veya sevk edilmiş takım için kalite sonucu girilemez.")
        next_status = "awaiting_tefrik" if session["stage"] == "sock" else "ready_to_pack"
        for sequence, bobbin in enumerate(bobbins, start=1):
            target_grade = resulting_grade or bobbin["quality_grade"]
            connection.execute(
                """INSERT INTO quality_results
                   (session_id, bobbin_id, sequence_number, result, defect_code_id, note, previous_grade, resulting_grade, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    session_id,
                    bobbin["id"],
                    sequence if session["stage"] == "sock" else None,
                    outcome,
                    defect_id,
                    str(data.get("note") or "Takım bazlı kalite sonucu").strip(),
                    bobbin["quality_grade"],
                    target_grade,
                    utc_now(),
                ),
            )
            connection.execute("UPDATE bobbins SET quality_grade = ?, status = ? WHERE id = ?", (target_grade, next_status, bobbin["id"]))
        connection.execute("UPDATE quality_sessions SET status = 'completed' WHERE id = ?", (session_id,))
    return json_response({"message": "Takımın 144 bobinine kalite sonucu uygulandı."})


@app.post("/api/cartons")
def create_carton(payload: Payload) -> dict[str, Any]:
    data = payload.data
    grade = data.get("qualityGrade")
    if grade not in {"first", "second"}:
        error("Koli kalite sınıfı seçilmelidir.")
    with transaction() as connection:
        product = get_item(connection, str(data.get("productSku", "")))
        if product["category"] != "finished_good":
            error("Koli yalnız mamul için açılabilir.")
        finished_lot = str(data.get("finishedLot", "")).strip().upper()
        owner = row(connection.execute("SELECT * FROM work_orders WHERE finished_lot_code = ? AND product_item_id = ?", (finished_lot, product["id"])))
        if not owner:
            error("Mamul lotu seçilen mamule ait değil.")
        warehouse = get_warehouse(connection, str(data.get("warehouseCode", "MAM")))
        barcode = next_code(connection, "C")
        source_barcode = str(data.get("sourceCartonBarcode") or "").strip().upper()
        source_id = get_carton(connection, source_barcode)["id"] if source_barcode else None
        carton_id = connection.execute(
            """INSERT INTO cartons
               (barcode, product_item_id, finished_lot_code, quality_grade, warehouse_id, source_carton_id, created_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (barcode, product["id"], finished_lot, grade, warehouse["id"], source_id, str(data.get("actor") or "Paketleme"), utc_now()),
        ).lastrowid
    return json_response({"message": "Açık koli oluşturuldu.", "cartonId": carton_id, "barcode": barcode})


@app.post("/api/cartons/{barcode}/bobbins")
def add_bobbins_to_carton(barcode: str, payload: Payload) -> dict[str, Any]:
    barcodes = payload.data.get("barcodes", [])
    if not barcodes:
        error("En az bir bobin barkodu okutulmalıdır.")
    with transaction() as connection:
        carton = get_carton(connection, barcode)
        if carton["status"] != "open":
            error("Yalnız açık kolilere bobin eklenebilir.")
        for bobbin_barcode in barcodes:
            bobbin = row(connection.execute("SELECT * FROM bobbins WHERE barcode = ?", (str(bobbin_barcode).strip().upper(),)))
            if not bobbin:
                error(f"{bobbin_barcode} bobini bulunamadı.")
            if bobbin["carton_id"] is not None or bobbin["status"] != "ready_to_pack":
                error(f"{bobbin['barcode']} koliye eklenemez; tefrik sonucu veya koli durumu uygun değil.")
            if (bobbin["product_item_id"], bobbin["finished_lot_code"], bobbin["quality_grade"]) != (carton["product_item_id"], carton["finished_lot_code"], carton["quality_grade"]):
                error("Koliye farklı stok kodu, mamul lotu veya kalite sınıfında bobin eklenemez.")
            connection.execute("INSERT INTO carton_bobbins (carton_id, bobbin_id) VALUES (?, ?)", (carton["id"], bobbin["id"]))
            connection.execute("UPDATE bobbins SET carton_id = ?, status = 'packed' WHERE id = ?", (carton["id"], bobbin["id"]))
    return json_response({"message": "Bobinler koliye eklendi."})


@app.post("/api/cartons/{barcode}/close")
def close_carton(barcode: str, payload: Payload) -> dict[str, Any]:
    data = payload.data
    net = float(data.get("netWeightKg", 0))
    tare = float(data.get("tareWeightKg", 0))
    gross = float(data.get("grossWeightKg", net + tare))
    if net <= 0 or tare < 0 or gross < net:
        error("Geçerli dara, net ve brüt ağırlık girilmelidir.")
    with transaction() as connection:
        carton = get_carton(connection, barcode)
        if carton["status"] != "open":
            error("Yalnız açık koli kapatılabilir.")
        contents = rows(
            connection.execute(
                """SELECT b.* FROM carton_bobbins cb JOIN bobbins b ON b.id = cb.bobbin_id
                   WHERE cb.carton_id = ? AND cb.removed_at IS NULL""",
                (carton["id"],),
            )
        )
        if not contents:
            error("Boş koli kapatılamaz.")
        accounted = {record["output_accounted"] for record in contents}
        if len(accounted) > 1:
            error("İlk kez tartılacak ve daha önce tartılmış bobinler aynı koliye karıştırılamaz.")
        actor = str(data.get("actor") or "Paketleme")
        if accounted == {0}:
            consume_recipe_for_output(connection, contents[0]["work_order_id"], net, carton["barcode"], actor)
        consume_packaging(
            connection,
            carton["product_item_id"],
            len(contents),
            carton["barcode"],
            actor,
            include_per_bobbin=accounted == {0},
        )
        change_stock(
            connection,
            item_id=carton["product_item_id"],
            lot_code=carton["finished_lot_code"],
            warehouse_id=carton["warehouse_id"],
            quality_grade=carton["quality_grade"],
            delta=net,
            movement_type="finished_receipt" if accounted == {0} else "repack_receipt",
            reference_type="carton",
            reference_id=carton["barcode"],
            actor=actor,
        )
        connection.execute(
            """UPDATE cartons SET net_weight_kg = ?, tare_weight_kg = ?, gross_weight_kg = ?, status = 'closed', closed_at = ?
               WHERE id = ?""",
            (net, tare, gross, utc_now(), carton["id"]),
        )
        connection.execute("UPDATE bobbins SET output_accounted = 1, status = 'packed' WHERE carton_id = ?", (carton["id"],))
        connection.execute("UPDATE work_orders SET status = 'quality' WHERE id = ?", (contents[0]["work_order_id"],))
    return json_response({"message": "Koli kapatıldı, mamul ve ambalaj hareketleri kaydedildi.", "labelUrl": f"/labels/carton/{carton['barcode']}"})


@app.post("/api/cartons/{barcode}/cancel")
def cancel_carton(barcode: str, payload: Payload) -> dict[str, Any]:
    data = payload.data
    with transaction() as connection:
        carton = get_carton(connection, barcode)
        if carton["status"] != "closed":
            error("Yalnız kapatılmış ve sevk edilmemiş koli bozulabilir.")
        actor = str(data.get("actor") or "Paketleme")
        reason = str(data.get("reason") or "Koli bozma")
        change_stock(
            connection,
            item_id=carton["product_item_id"],
            lot_code=carton["finished_lot_code"],
            warehouse_id=carton["warehouse_id"],
            quality_grade=carton["quality_grade"],
            delta=-float(carton["net_weight_kg"]),
            movement_type="repack_unpack",
            reference_type="carton",
            reference_id=carton["barcode"],
            actor=actor,
            note=f"Ambalaj firesi: {reason}",
        )
        packaging_moves = rows(
            connection.execute(
                """SELECT sm.stock_lot_id, sl.item_id, -sm.quantity_delta AS quantity
                   FROM stock_movements sm JOIN stock_lots sl ON sl.id = sm.stock_lot_id
                   WHERE sm.reference_type = 'carton' AND sm.reference_id = ?
                     AND sm.movement_type = 'packaging_consumption'""",
                (carton["barcode"],),
            )
        )
        for movement in packaging_moves:
            pack_rule = scalar(
                connection,
                """SELECT COUNT(*) FROM packaging_rules
                   WHERE finished_item_id = ? AND packaging_item_id = ?
                   AND (consumption_basis = 'per_carton' OR packaging_item_id IN (SELECT id FROM items WHERE sku = 'AMB-POS'))""",
                (carton["product_item_id"], movement["item_id"]),
            )
            if pack_rule:
                connection.execute(
                    """INSERT INTO packaging_waste
                       (carton_id, stock_lot_id, item_id, quantity, reason, actor, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    (carton["id"], movement["stock_lot_id"], movement["item_id"], movement["quantity"], reason, actor, utc_now()),
                )
        connection.execute("UPDATE cartons SET status = 'cancelled' WHERE id = ?", (carton["id"],))
        connection.execute("UPDATE carton_bobbins SET removed_at = ? WHERE carton_id = ? AND removed_at IS NULL", (utc_now(), carton["id"]))
        connection.execute("UPDATE bobbins SET carton_id = NULL, status = 'ready_to_pack' WHERE carton_id = ?", (carton["id"],))
    return json_response({"message": "Koli iptal edildi; eski ambalaj ambalaj firesi olarak kayda geçti. Bobinler yeniden kolilemeye açıldı."})


@app.post("/api/sales-orders")
def create_sales_order(payload: Payload) -> dict[str, Any]:
    data = payload.data
    order_lines = data.get("lines", [])
    if not str(data.get("customerName", "")).strip() or not order_lines:
        error("Müşteri ve en az bir sipariş satırı zorunludur.")
    with transaction() as connection:
        number = next_code(connection, "SO")
        order_id = connection.execute(
            "INSERT INTO sales_orders (number, customer_name, created_by, created_at) VALUES (?, ?, ?, ?)",
            (number, str(data["customerName"]).strip(), str(data.get("actor") or "Pazarlama"), utc_now()),
        ).lastrowid
        for line_data in order_lines:
            product = get_item(connection, str(line_data.get("productSku", "")))
            grade = line_data.get("qualityGrade")
            amount = float(line_data.get("requestedKg", 0))
            if product["category"] != "finished_good" or grade not in {"first", "second"} or amount <= 0:
                error("Sipariş satırında geçerli mamul, kalite sınıfı ve kg girilmelidir.")
            connection.execute(
                "INSERT INTO sales_order_lines (sales_order_id, product_item_id, quality_grade, requested_kg) VALUES (?, ?, ?, ?)",
                (order_id, product["id"], grade, amount),
            )
    return json_response({"message": "Satış siparişi oluşturuldu.", "orderId": order_id, "number": number})


@app.post("/api/sales-order-lines/{line_id}/ship")
def ship_cartons(line_id: int, payload: Payload) -> dict[str, Any]:
    carton_barcodes = payload.data.get("cartonBarcodes", [])
    if not carton_barcodes:
        error("En az bir koli barkodu okutulmalıdır.")
    with transaction() as connection:
        line = row(
            connection.execute(
                """SELECT sol.*, so.id AS order_id FROM sales_order_lines sol
                   JOIN sales_orders so ON so.id = sol.sales_order_id WHERE sol.id = ?""",
                (line_id,),
            )
        )
        if not line:
            error("Sipariş satırı bulunamadı.", 404)
        actor = str(payload.data.get("actor") or "Sevkiyat")
        shipped = 0.0
        for carton_barcode in carton_barcodes:
            carton = get_carton(connection, str(carton_barcode))
            if carton["status"] != "closed":
                error(f"{carton['barcode']} koli sevke uygun değil.")
            if carton["product_item_id"] != line["product_item_id"] or carton["quality_grade"] != line["quality_grade"]:
                error("Okutulan koli sipariş satırının stok kodu veya kalite sınıfıyla uyuşmuyor.")
            change_stock(connection, item_id=carton["product_item_id"], lot_code=carton["finished_lot_code"], warehouse_id=carton["warehouse_id"], quality_grade=carton["quality_grade"], delta=-float(carton["net_weight_kg"]), movement_type="shipment", reference_type="sales_order_line", reference_id=str(line_id), actor=actor)
            connection.execute("INSERT INTO shipment_lines (sales_order_line_id, carton_id, shipped_kg, actor, shipped_at) VALUES (?, ?, ?, ?, ?)", (line_id, carton["id"], carton["net_weight_kg"], actor, utc_now()))
            connection.execute("UPDATE cartons SET status = 'shipped' WHERE id = ?", (carton["id"],))
            connection.execute("UPDATE bobbins SET status = 'shipped' WHERE carton_id = ?", (carton["id"],))
            shipped += float(carton["net_weight_kg"])
        connection.execute("UPDATE sales_order_lines SET shipped_kg = shipped_kg + ? WHERE id = ?", (shipped, line_id))
        total = scalar(connection, "SELECT SUM(requested_kg) FROM sales_order_lines WHERE sales_order_id = ?", (line["order_id"],))
        shipped_total = scalar(connection, "SELECT SUM(shipped_kg) FROM sales_order_lines WHERE sales_order_id = ?", (line["order_id"],))
        order_status = "shipped" if float(shipped_total or 0) >= float(total or 0) else "partially_shipped"
        connection.execute("UPDATE sales_orders SET status = ? WHERE id = ?", (order_status, line["order_id"]))
    return json_response({"message": "Sevkiyat kaydedildi."})


@app.post("/api/defect-codes")
def create_defect_code(payload: Payload) -> dict[str, Any]:
    data = payload.data
    code = str(data.get("code", "")).strip().upper()
    name = str(data.get("name", "")).strip()
    stage = data.get("stage")
    if not code or not name or stage not in {"sock", "sorting", "both"}:
        error("Kod, ad ve aşama zorunludur.")
    try:
        with transaction() as connection:
            connection.execute("INSERT INTO defect_codes (code, name, stage, default_grade) VALUES (?, ?, ?, ?)", (code, name, stage, data.get("defaultGrade", "second")))
    except Exception as exc:
        error("Bu hata kodu zaten var." if "UNIQUE" in str(exc) else str(exc))
    return json_response({"message": "Hata kodu eklendi."})


CODE39 = {
    "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn", "4": "nnnwwnnnw",
    "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw", "8": "wnnwnnwnn", "9": "nnwwnnwnn",
    "A": "wnnnnwnnw", "B": "nnwnnwnnw", "C": "wnwnnwnnn", "D": "nnnnwwnnw", "E": "wnnnwwnnn",
    "F": "nnwnwwnnn", "G": "nnnnnwwnw", "H": "wnnnnwwnn", "I": "nnwnnwwnn", "J": "nnnnwwwnn",
    "K": "wnnnnnnww", "L": "nnwnnnnww", "M": "wnwnnnnw n".replace(" ", ""), "N": "nnnnwnnww", "O": "wnnnwnnwn",
    "P": "nnwnwnnwn", "Q": "nnnnnnwww", "R": "wnnnnnwwn", "S": "nnwnnnwwn", "T": "nnnnwnwwn",
    "U": "wwnnnnnnw", "V": "nwwnnnnnw", "W": "wwwnnnnnn", "X": "nwnnwnnnw", "Y": "wwnnwnnnn",
    "Z": "nwwnwnnnn", "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn", "*": "nwnnwnwnn",
}


def code39_svg(value: str) -> str:
    encoded = f"*{value.upper()}*"
    if any(character not in CODE39 for character in encoded):
        return ""
    x = 10
    bars: list[str] = []
    for character in encoded:
        for index, width_type in enumerate(CODE39[character]):
            width = 3 if width_type == "w" else 1
            if index % 2 == 0:
                bars.append(f'<rect x="{x}" y="4" width="{width}" height="56" fill="#111"/>')
            x += width
        x += 2
    return f'<svg class="barcode" viewBox="0 0 {x + 10} 78" role="img" aria-label="{html.escape(value)}">{"".join(bars)}<text x="{(x + 10) / 2}" y="74" text-anchor="middle" font-size="10">{html.escape(value)}</text></svg>'


def label_page(title: str, labels: list[dict[str, str]]) -> HTMLResponse:
    cards = "".join(
        f'<article class="label"><h2>{html.escape(label["title"])}</h2>{code39_svg(label["barcode"])}<p>{html.escape(label.get("detail", ""))}</p></article>'
        for label in labels
    )
    return HTMLResponse(
        f"""<!doctype html><html lang=\"tr\"><head><meta charset=\"utf-8\"><title>{html.escape(title)}</title>
        <style>body{{font-family:Arial;margin:12px}}.sheet{{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}}.label{{border:1px solid #111;padding:8px;break-inside:avoid;min-height:106px}}h1{{font-size:18px}}h2{{font-size:12px;margin:0 0 6px}}p{{font-size:10px;margin:3px 0}}.barcode{{width:100%;height:65px}}@media print{{body{{margin:0}}h1{{display:none}}.sheet{{gap:2px}}.label{{border:1px solid #222}}}}</style></head>
        <body><h1>{html.escape(title)}</h1><section class=\"sheet\">{cards}</section></body></html>"""
    )


@app.get("/labels/team/{team_id}", response_class=HTMLResponse)
def team_labels(team_id: int) -> HTMLResponse:
    with connect() as connection:
        team = row(connection.execute("SELECT t.*, wo.number, wo.finished_lot_code FROM teams t JOIN work_orders wo ON wo.id = t.work_order_id WHERE t.id = ?", (team_id,)))
        if not team:
            error("Takım bulunamadı.", 404)
        bobbins = rows(connection.execute("SELECT barcode, position_number FROM bobbins WHERE team_id = ? ORDER BY position_number", (team_id,)))
        return label_page(
            f"{team['number']} — Takım {team['team_number']} bobin etiketleri",
            [{"barcode": bobbin["barcode"], "title": f"Takım {team['team_number']} / Pozisyon {bobbin['position_number']}", "detail": team["finished_lot_code"]} for bobbin in bobbins],
        )


@app.get("/labels/carton/{barcode}", response_class=HTMLResponse)
def carton_label(barcode: str) -> HTMLResponse:
    with connect() as connection:
        carton = row(
            connection.execute(
                """SELECT c.*, i.sku, i.name AS product_name FROM cartons c JOIN items i ON i.id = c.product_item_id WHERE c.barcode = ?""",
                (barcode.upper(),),
            )
        )
        if not carton:
            error("Koli bulunamadı.", 404)
        detail = f"{carton['sku']} | {carton['finished_lot_code']} | {'1. Kalite' if carton['quality_grade'] == 'first' else '2. Kalite'} | Net: {carton['net_weight_kg'] or 0:.3f} kg"
        return label_page("Koli etiketi", [{"barcode": carton["barcode"], "title": carton["product_name"], "detail": detail}])
