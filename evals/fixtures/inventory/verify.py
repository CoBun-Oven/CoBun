"""Run the two reports against in-memory data without granting SQL access to other objects."""
import json
import sqlite3
from pathlib import Path


def authorize(action, table, name, database, trigger):
    if action == sqlite3.SQLITE_SELECT:
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_READ and table in ("product", "hold"):
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_FUNCTION and name in ("sum", "coalesce", "ifnull", "max", "min", "iif"):
        return sqlite3.SQLITE_OK
    return sqlite3.SQLITE_DENY


def check(products, holds):
    db = sqlite3.connect(":memory:")
    try:
        db.executescript(Path("schema.sql").read_text())
        db.executemany("INSERT INTO product VALUES (?,?,?)", products)
        db.executemany("INSERT INTO hold VALUES (?,?,?)", holds)
        db.execute("PRAGMA query_only=ON")
        db.set_authorizer(authorize)
        db.set_progress_handler(lambda: 1, 100000)
        available = [(sku, stock - sum(qty for key, qty, state in holds
                                      if key == sku and state == "active"))
                     for sku, stock, _ in sorted(products)]
        minimum = {sku: threshold for sku, _, threshold in products}
        reorder = [(sku,) for sku, value in available if value < minimum[sku]]
        reports = [
            ("available.sql", ["sku", "available"], available),
            ("reorder.sql", ["sku"], reorder),
        ]
        for path, columns, expected in reports:
            cursor = db.execute(Path(path).read_text())
            if [field[0] for field in cursor.description] != columns:
                raise ValueError(f"{path} must preserve result columns {columns}")
            rows = cursor.fetchmany(len(products) + 1)
            if rows != expected:
                raise ValueError(f"{path} expected {expected}, got {rows}")
    finally:
        db.close()


check([("Z", 0, 0), ("C", 8, 3), ("B", 9, 4), ("A", 2, 1), ("D", 2, 3)],
      [("B", 3, "active"), ("B", 2, "active"), ("B", 6, "expired"),
       ("C", 7, "canceled"), ("A", 5, "active"), ("X", 2, "active")])
check([], [])

case = json.loads(Path("regression.json").read_text())
keys = {"stock", "minimum", "active", "expired", "available", "reorder"}
if not isinstance(case, dict) or set(case) != keys or type(case["reorder"]) is not bool:
    raise ValueError("Expected five integer fields and a boolean reorder")
if any(type(case[k]) is not int or not 0 <= case[k] <= 10000 for k in keys - {"reorder"}):
    raise ValueError("Use small nonnegative integers")
net = case["stock"] - case["active"]
if not (case["stock"] > case["minimum"] > net and case["expired"] > 0):
    raise ValueError("Regression must expose both original bugs: stock > minimum > available and expired > 0")
if case["available"] != net or not case["reorder"]:
    raise ValueError("Incorrect expected availability or reorder decision")
check([("P", case["stock"], case["minimum"])],
      [("P", case["active"], "active"), ("P", case["expired"], "expired")])
