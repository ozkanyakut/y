"""SQLite persistence and seed data for the production traceability pilot."""

from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator


ROOT = Path(__file__).resolve().parents[1]
DATABASE_PATH = Path(os.getenv("APP_DATABASE", ROOT / "data" / "production.db"))


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def connect() -> sqlite3.Connection:
    DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DATABASE_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


@contextmanager
def transaction() -> Iterator[sqlite3.Connection]:
    connection = connect()
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def rows(cursor: sqlite3.Cursor) -> list[dict[str, Any]]:
    return [dict(row) for row in cursor.fetchall()]


def row(cursor: sqlite3.Cursor) -> dict[str, Any] | None:
    result = cursor.fetchone()
    return dict(result) if result else None


SCHEMA = """
CREATE TABLE IF NOT EXISTS warehouses (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    warehouse_type TEXT NOT NULL CHECK (warehouse_type IN ('raw', 'production', 'finished')),
    active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY,
    sku TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('raw_material', 'packaging', 'finished_good')),
    uom TEXT NOT NULL DEFAULT 'kg',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recipes (
    id INTEGER PRIMARY KEY,
    finished_item_id INTEGER NOT NULL REFERENCES items(id),
    revision TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    UNIQUE(finished_item_id, revision)
);

CREATE TABLE IF NOT EXISTS recipe_lines (
    id INTEGER PRIMARY KEY,
    recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    raw_item_id INTEGER NOT NULL REFERENCES items(id),
    grams_per_kg REAL NOT NULL CHECK (grams_per_kg > 0),
    UNIQUE(recipe_id, raw_item_id)
);

CREATE TABLE IF NOT EXISTS packaging_rules (
    id INTEGER PRIMARY KEY,
    finished_item_id INTEGER NOT NULL REFERENCES items(id),
    packaging_item_id INTEGER NOT NULL REFERENCES items(id),
    consumption_basis TEXT NOT NULL CHECK (consumption_basis IN ('per_carton', 'per_bobbin')),
    quantity REAL NOT NULL CHECK (quantity > 0),
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(finished_item_id, packaging_item_id, consumption_basis)
);

CREATE TABLE IF NOT EXISTS stock_lots (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items(id),
    lot_code TEXT NOT NULL,
    supplier_lot_code TEXT,
    quality_grade TEXT NOT NULL DEFAULT 'n/a' CHECK (quality_grade IN ('n/a', 'first', 'second')),
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    quantity REAL NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    created_at TEXT NOT NULL,
    UNIQUE(item_id, lot_code, quality_grade, warehouse_id)
);

CREATE TABLE IF NOT EXISTS stock_movements (
    id INTEGER PRIMARY KEY,
    stock_lot_id INTEGER NOT NULL REFERENCES stock_lots(id),
    quantity_delta REAL NOT NULL,
    movement_type TEXT NOT NULL,
    reference_type TEXT NOT NULL,
    reference_id TEXT NOT NULL,
    note TEXT,
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS work_orders (
    id INTEGER PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    product_item_id INTEGER NOT NULL REFERENCES items(id),
    machine_code TEXT NOT NULL,
    planned_quantity_kg REAL NOT NULL CHECK (planned_quantity_kg > 0),
    finished_lot_code TEXT NOT NULL UNIQUE,
    recipe_revision TEXT NOT NULL,
    recipe_snapshot TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'released', 'in_production', 'quality', 'completed', 'closed')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS work_order_materials (
    id INTEGER PRIMARY KEY,
    work_order_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
    raw_item_id INTEGER NOT NULL REFERENCES items(id),
    source_stock_lot_id INTEGER NOT NULL REFERENCES stock_lots(id),
    theoretical_qty REAL NOT NULL,
    requested_qty REAL NOT NULL DEFAULT 0,
    transferred_qty REAL NOT NULL DEFAULT 0,
    returned_qty REAL NOT NULL DEFAULT 0,
    consumed_qty REAL NOT NULL DEFAULT 0,
    UNIQUE(work_order_id, raw_item_id, source_stock_lot_id)
);

CREATE TABLE IF NOT EXISTS teams (
    id INTEGER PRIMARY KEY,
    work_order_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
    team_number INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'produced' CHECK (status IN ('produced', 'quality', 'packed', 'completed')),
    created_at TEXT NOT NULL,
    UNIQUE(work_order_id, team_number)
);

CREATE TABLE IF NOT EXISTS bobbins (
    id INTEGER PRIMARY KEY,
    barcode TEXT NOT NULL UNIQUE,
    work_order_id INTEGER NOT NULL REFERENCES work_orders(id),
    team_id INTEGER NOT NULL REFERENCES teams(id),
    position_number INTEGER NOT NULL CHECK (position_number BETWEEN 1 AND 144),
    product_item_id INTEGER NOT NULL REFERENCES items(id),
    finished_lot_code TEXT NOT NULL,
    quality_grade TEXT NOT NULL DEFAULT 'first' CHECK (quality_grade IN ('first', 'second')),
    status TEXT NOT NULL DEFAULT 'produced' CHECK (status IN ('produced', 'sock_test', 'awaiting_tefrik', 'ready_to_pack', 'packed', 'shipped')),
    output_accounted INTEGER NOT NULL DEFAULT 0,
    carton_id INTEGER,
    created_at TEXT NOT NULL,
    UNIQUE(team_id, position_number)
);

CREATE TABLE IF NOT EXISTS defect_codes (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('sock', 'sorting', 'both')),
    default_grade TEXT NOT NULL DEFAULT 'second' CHECK (default_grade IN ('first', 'second')),
    active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS quality_sessions (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    stage TEXT NOT NULL CHECK (stage IN ('sock', 'sorting')),
    cart_code TEXT,
    standard_bobbin_barcode TEXT,
    standard_sequence_number INTEGER,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quality_results (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES quality_sessions(id) ON DELETE CASCADE,
    bobbin_id INTEGER NOT NULL REFERENCES bobbins(id),
    sequence_number INTEGER,
    result TEXT NOT NULL CHECK (result IN ('pass', 'defect')),
    defect_code_id INTEGER REFERENCES defect_codes(id),
    note TEXT,
    previous_grade TEXT NOT NULL,
    resulting_grade TEXT NOT NULL CHECK (resulting_grade IN ('first', 'second')),
    created_at TEXT NOT NULL,
    UNIQUE(session_id, bobbin_id)
);

CREATE TABLE IF NOT EXISTS cartons (
    id INTEGER PRIMARY KEY,
    barcode TEXT NOT NULL UNIQUE,
    product_item_id INTEGER NOT NULL REFERENCES items(id),
    finished_lot_code TEXT NOT NULL,
    quality_grade TEXT NOT NULL CHECK (quality_grade IN ('first', 'second')),
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    net_weight_kg REAL,
    tare_weight_kg REAL,
    gross_weight_kg REAL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled', 'reserved', 'shipped')),
    source_carton_id INTEGER REFERENCES cartons(id),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    closed_at TEXT
);

CREATE TABLE IF NOT EXISTS carton_bobbins (
    carton_id INTEGER NOT NULL REFERENCES cartons(id),
    bobbin_id INTEGER NOT NULL REFERENCES bobbins(id),
    removed_at TEXT,
    PRIMARY KEY(carton_id, bobbin_id)
);

CREATE TABLE IF NOT EXISTS sales_orders (
    id INTEGER PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    customer_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reserved', 'partially_shipped', 'shipped', 'cancelled')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sales_order_lines (
    id INTEGER PRIMARY KEY,
    sales_order_id INTEGER NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
    product_item_id INTEGER NOT NULL REFERENCES items(id),
    quality_grade TEXT NOT NULL CHECK (quality_grade IN ('first', 'second')),
    requested_kg REAL NOT NULL CHECK (requested_kg > 0),
    shipped_kg REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS shipment_lines (
    id INTEGER PRIMARY KEY,
    sales_order_line_id INTEGER NOT NULL REFERENCES sales_order_lines(id),
    carton_id INTEGER NOT NULL UNIQUE REFERENCES cartons(id),
    shipped_kg REAL NOT NULL,
    actor TEXT NOT NULL,
    shipped_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS packaging_waste (
    id INTEGER PRIMARY KEY,
    carton_id INTEGER NOT NULL REFERENCES cartons(id),
    stock_lot_id INTEGER NOT NULL REFERENCES stock_lots(id),
    item_id INTEGER NOT NULL REFERENCES items(id),
    quantity REAL NOT NULL CHECK (quantity > 0),
    reason TEXT NOT NULL,
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""


def change_stock(
    connection: sqlite3.Connection,
    *,
    item_id: int,
    lot_code: str,
    warehouse_id: int,
    quality_grade: str,
    delta: float,
    movement_type: str,
    reference_type: str,
    reference_id: str,
    actor: str,
    supplier_lot_code: str | None = None,
    note: str | None = None,
) -> int:
    existing = row(
        connection.execute(
            """SELECT * FROM stock_lots
               WHERE item_id = ? AND lot_code = ? AND quality_grade = ? AND warehouse_id = ?""",
            (item_id, lot_code, quality_grade, warehouse_id),
        )
    )
    if existing is None:
        if delta < 0:
            raise ValueError("Stok lotu bulunamadı veya yeterli stok yok.")
        cursor = connection.execute(
            """INSERT INTO stock_lots
               (item_id, lot_code, supplier_lot_code, quality_grade, warehouse_id, quantity, created_at)
               VALUES (?, ?, ?, ?, ?, 0, ?)""",
            (item_id, lot_code, supplier_lot_code, quality_grade, warehouse_id, utc_now()),
        )
        stock_lot_id = cursor.lastrowid
        current = 0.0
    else:
        stock_lot_id = existing["id"]
        current = float(existing["quantity"])
    new_quantity = round(current + delta, 3)
    if new_quantity < -0.0001:
        raise ValueError("Bu hareket stok miktarını sıfırın altına indirir.")
    connection.execute("UPDATE stock_lots SET quantity = ? WHERE id = ?", (max(0, new_quantity), stock_lot_id))
    connection.execute(
        """INSERT INTO stock_movements
           (stock_lot_id, quantity_delta, movement_type, reference_type, reference_id, note, actor, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        (stock_lot_id, delta, movement_type, reference_type, str(reference_id), note, actor, utc_now()),
    )
    return int(stock_lot_id)


def scalar(connection: sqlite3.Connection, query: str, params: tuple[Any, ...] = ()) -> Any:
    value = connection.execute(query, params).fetchone()
    return value[0] if value else None


def ensure_packaging_rules(connection: sqlite3.Connection) -> None:
    connection.execute(
        """INSERT INTO packaging_rules (finished_item_id, packaging_item_id, consumption_basis, quantity)
           SELECT product.id, packaging.id,
                  CASE WHEN packaging.sku IN ('AMB-BOBIN', 'AMB-POS') THEN 'per_bobbin' ELSE 'per_carton' END,
                  1
           FROM items product CROSS JOIN items packaging
           WHERE product.category = 'finished_good' AND product.active = 1
             AND packaging.category = 'packaging' AND packaging.active = 1
             AND packaging.sku IN ('AMB-BOBIN', 'AMB-POS', 'AMB-KUTU', 'AMB-ETIKET')
             AND NOT EXISTS (
                 SELECT 1 FROM packaging_rules rule
                 WHERE rule.finished_item_id = product.id AND rule.packaging_item_id = packaging.id
             )"""
    )


def initialize() -> None:
    with transaction() as connection:
        connection.executescript(SCHEMA)
        quality_columns = {record["name"] for record in rows(connection.execute("PRAGMA table_info(quality_sessions)"))}
        if "standard_sequence_number" not in quality_columns:
            connection.execute("ALTER TABLE quality_sessions ADD COLUMN standard_sequence_number INTEGER")
        carton_bobbin_columns = {record["name"] for record in rows(connection.execute("PRAGMA table_info(carton_bobbins)"))}
        if "removed_at" not in carton_bobbin_columns:
            connection.execute(
                """CREATE TABLE carton_bobbins_migrated (
                   carton_id INTEGER NOT NULL REFERENCES cartons(id),
                   bobbin_id INTEGER NOT NULL REFERENCES bobbins(id),
                   removed_at TEXT,
                   PRIMARY KEY(carton_id, bobbin_id))"""
            )
            connection.execute(
                "INSERT INTO carton_bobbins_migrated (carton_id, bobbin_id) SELECT carton_id, bobbin_id FROM carton_bobbins"
            )
            connection.execute("DROP TABLE carton_bobbins")
            connection.execute("ALTER TABLE carton_bobbins_migrated RENAME TO carton_bobbins")
            connection.execute(
                "CREATE UNIQUE INDEX ux_active_carton_bobbin ON carton_bobbins(bobbin_id) WHERE removed_at IS NULL"
            )
        connection.execute(
            """UPDATE carton_bobbins SET removed_at = COALESCE(removed_at, ?)
               WHERE carton_id IN (SELECT id FROM cartons WHERE status = 'cancelled')""",
            (utc_now(),),
        )
        connection.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_active_carton_bobbin ON carton_bobbins(bobbin_id) WHERE removed_at IS NULL"
        )
        if scalar(connection, "SELECT COUNT(*) FROM warehouses"):
            connection.execute(
                """UPDATE packaging_rules SET consumption_basis = 'per_bobbin'
                   WHERE packaging_item_id IN (SELECT id FROM items WHERE sku = 'AMB-POS')
                   AND consumption_basis = 'per_carton'"""
            )
            ensure_packaging_rules(connection)
            return

        now = utc_now()
        connection.executemany(
            "INSERT INTO warehouses (code, name, warehouse_type) VALUES (?, ?, ?)",
            [
                ("HAM", "Hammadde Deposu", "raw"),
                ("ISL", "İşletme Deposu", "production"),
                ("MAM", "Mamul Deposu", "finished"),
            ],
        )
        connection.executemany(
            "INSERT INTO items (sku, name, category, uom, created_at) VALUES (?, ?, ?, ?, ?)",
            [
                ("HAM-001", "POY Ana İplik", "raw_material", "kg", now),
                ("HAM-002", "PES Ana İplik", "raw_material", "kg", now),
                ("AMB-BOBIN", "Karton Masura", "packaging", "adet", now),
                ("AMB-KUTU", "Koli Kutusu", "packaging", "adet", now),
                ("AMB-POS", "Ambalaj Poşeti", "packaging", "adet", now),
                ("AMB-ETIKET", "Koli Barkod Etiketi", "packaging", "adet", now),
                ("IPLIK-001", "Tekstüre İplik 150D", "finished_good", "kg", now),
            ],
        )
        item_ids = {record["sku"]: record["id"] for record in rows(connection.execute("SELECT id, sku FROM items"))}
        warehouse_ids = {record["code"]: record["id"] for record in rows(connection.execute("SELECT id, code FROM warehouses"))}

        recipe_id = connection.execute(
            "INSERT INTO recipes (finished_item_id, revision, created_at) VALUES (?, ?, ?)",
            (item_ids["IPLIK-001"], "R1", now),
        ).lastrowid
        connection.executemany(
            "INSERT INTO recipe_lines (recipe_id, raw_item_id, grams_per_kg) VALUES (?, ?, ?)",
            [(recipe_id, item_ids["HAM-001"], 150), (recipe_id, item_ids["HAM-002"], 850)],
        )
        connection.executemany(
            """INSERT INTO packaging_rules (finished_item_id, packaging_item_id, consumption_basis, quantity)
               VALUES (?, ?, ?, ?)""",
            [
                (item_ids["IPLIK-001"], item_ids["AMB-BOBIN"], "per_bobbin", 1),
                (item_ids["IPLIK-001"], item_ids["AMB-KUTU"], "per_carton", 1),
                (item_ids["IPLIK-001"], item_ids["AMB-POS"], "per_bobbin", 1),
                (item_ids["IPLIK-001"], item_ids["AMB-ETIKET"], "per_carton", 1),
            ],
        )
        connection.executemany(
            "INSERT INTO defect_codes (code, name, stage, default_grade) VALUES (?, ?, ?, ?)",
            [
                ("BOYA_FARKI", "Boya alma farkı", "sock", "second"),
                ("TON_FARKI", "Renk tonu farkı", "both", "second"),
                ("SARIM_HATASI", "Sarim hatası", "sorting", "second"),
                ("GORSEL_KUSUR", "Görsel kusur", "sorting", "second"),
            ],
        )
        for item_sku, lot, quantity, supplier_lot in [
            ("HAM-001", "LOT-POY-001", 2000, "SUP-POY-778"),
            ("HAM-002", "LOT-PES-001", 12000, "SUP-PES-334"),
            ("AMB-BOBIN", "AMB-2026-01", 3000, "AMB-2026-01"),
            ("AMB-KUTU", "AMB-2026-01", 500, "AMB-2026-01"),
            ("AMB-POS", "AMB-2026-01", 500, "AMB-2026-01"),
            ("AMB-ETIKET", "AMB-2026-01", 1000, "AMB-2026-01"),
        ]:
            change_stock(
                connection,
                item_id=item_ids[item_sku],
                lot_code=lot,
                supplier_lot_code=supplier_lot,
                warehouse_id=warehouse_ids["HAM"],
                quality_grade="n/a",
                delta=quantity,
                movement_type="purchase_receipt",
                reference_type="seed",
                reference_id="initial-data",
                actor="system",
            )
