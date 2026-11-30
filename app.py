"""模拟盘训练营 —— 后端服务与撮合引擎。"""
import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, date
from typing import Optional
from zoneinfo import ZoneInfo

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import market

SH = ZoneInfo("Asia/Shanghai")
HERE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("PT_DB", os.path.join(HERE, "data.db"))
STATIC = os.path.join(HERE, "static")

INIT_CASH = 1_000_000.0
COMMISSION_RATE = 0.00025
COMMISSION_MIN = 5.0
STAMP_TAX = 0.0005
TRANSFER_FEE = 0.00001
FUND_BUY_FEE = 0.0015
MIN_FEE_NOTE = "佣金万2.5（最低5元）＋过户费万0.1"

DEFAULT_WATCHLIST = [
    ("sh600519", "贵州茅台", "stock"),
    ("sz300750", "宁德时代", "stock"),
    ("sh600036", "招商银行", "stock"),
    ("sz002594", "比亚迪", "stock"),
    ("sh510300", "沪深300ETF", "etf"),
    ("sh513100", "纳指ETF", "etf"),
    ("sh518880", "黄金ETF", "etf"),
    ("f110022", "易方达消费行业股票", "fund"),
    ("f012414", "招商中证白酒指数(LOF)C", "fund"),
]

DB_LOCK = threading.Lock()


def db():
    con = sqlite3.connect(DB_PATH, timeout=15)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    return con


@contextmanager
def tx():
    with DB_LOCK:
        con = db()
        try:
            yield con
            con.commit()
        finally:
            con.close()


def init_db():
    con = db()
    con.executescript("""
    CREATE TABLE IF NOT EXISTS account(
        id INTEGER PRIMARY KEY CHECK (id = 1),
        cash REAL NOT NULL,
        created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS positions(
        symbol TEXT PRIMARY KEY,
        name TEXT,
        kind TEXT,
        qty REAL NOT NULL DEFAULT 0,
        cost REAL NOT NULL DEFAULT 0,
        locked_qty REAL NOT NULL DEFAULT 0,
        locked_date TEXT,
        opened_at TEXT
    );
    CREATE TABLE IF NOT EXISTS trades(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        date TEXT NOT NULL,
        symbol TEXT NOT NULL,
        name TEXT,
        kind TEXT,
        side TEXT,
        price REAL,
        qty REAL,
        gross REAL,
        fee REAL,
        realized REAL,
        note TEXT
    );
    CREATE TABLE IF NOT EXISTS watchlist(
        symbol TEXT PRIMARY KEY,
        name TEXT,
        kind TEXT,
        sort INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS snapshots(
        date TEXT PRIMARY KEY,
        total REAL, cash REAL, mv REAL
    );
    CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
    """)
    con.commit()
    row = con.execute("SELECT * FROM account WHERE id=1").fetchone()
    if not row:
        con.execute("INSERT INTO account(id, cash, created_at) VALUES(1, ?, ?)",
                    (INIT_CASH, datetime.now(SH).isoformat(timespec="seconds")))
        con.executemany(
            "INSERT OR IGNORE INTO watchlist(symbol, name, kind, sort) VALUES(?,?,?,?)",
            [(s, n, k, i) for i, (s, n, k) in enumerate(DEFAULT_WATCHLIST)])
        con.commit()
    con.close()


def today():
    return datetime.now(SH).date()


def now_str():
    return datetime.now(SH).strftime("%Y-%m-%d %H:%M:%S")


def market_status():
    now = datetime.now(SH)
    wd, mins = now.weekday(), now.hour * 60 + now.minute
    opened = wd < 5 and (570 <= mins < 690 or 780 <= mins < 900)
    return {
        "open": opened,
        "label": "交易中" if opened else "已收盘",
        "now": now.strftime("%Y-%m-%d %H:%M:%S"),
        "phase": _session_phase(now),
    }


def _session_phase(now):
    wd, mins = now.weekday(), now.hour * 60 + now.minute
    if wd >= 5:
        return "周末休市"
    if mins < 570:
        return "未开盘"
    if mins < 690:
        return "早盘"
    if mins < 780:
        return "午间休市"
    if mins < 900:
        return "午盘"
    return "已收盘"


# ---------------------------------------------------------------- 持仓工具
def _reset_lock(con, pos_row):
    """跨交易日自动解冻 T+1 锁定。"""
    td = today().isoformat()
    if pos_row and pos_row["locked_date"] != td:
        con.execute("UPDATE positions SET locked_qty=0, locked_date=? WHERE symbol=?", (td, pos_row["symbol"]))
        return 0.0
    return pos_row["locked_qty"] if pos_row else 0.0


def _fee_of(kind, price, qty, side, holding_days=None):
    gross = price * qty
    if kind == "fund":
        if side == "buy":
            net = gross / (1 + FUND_BUY_FEE)
            return gross - net, net
        rate = 0.015 if (holding_days or 0) < 7 else (0.005 if (holding_days or 0) < 30 else 0.0)
        return gross * rate, gross
    commission = max(gross * COMMISSION_RATE, COMMISSION_MIN)
    transfer = gross * TRANSFER_FEE
    stamp = gross * STAMP_TAX if side == "sell" else 0.0
    return commission + transfer + stamp, gross


def _validate_price(q, side, kind):
    if kind == "fund":
        return
    prev = q.get("prev_close") or 0
    if not prev:
        return
    limit = q.get("limit_pct") or 0.10
    up, down = prev * (1 + limit), prev * (1 - limit)
    if side == "buy" and q["price"] >= up - 1e-6:
        raise HTTPException(400, f"已经涨停（涨停价 {up:.2f}），现在买不进去。真实交易里涨停板上排队也未必成交。")
    if side == "sell" and q["price"] <= down + 1e-6:
        raise HTTPException(400, f"已经跌停（跌停价 {down:.2f}），现在卖不出去。这就是「跌停卖不掉」的风险。")


class TradeReq(BaseModel):
    symbol: str
    side: str
    qty: float
    price: Optional[float] = None


app = FastAPI(title="模拟盘训练营")
init_db()


@app.get("/api/health")
def health():
    return {"ok": True, "time": now_str(), "db": DB_PATH}


@app.get("/api/overview")
def overview():
    status = market_status()
    idx_symbols = ["sh000001", "sz399001", "sz399006", "sh000300", "sh000688"]
    indices = list(market.get_quotes(idx_symbols).values())
    wl = []
    con = db()
    try:
        rows = con.execute("SELECT * FROM watchlist ORDER BY sort").fetchall()
    finally:
        con.close()
    quotes = market.get_quotes([r["symbol"] for r in rows])
    for r in rows:
        q = quotes.get(r["symbol"])
        if q:
            wl.append(q)
    return {
        "status": status,
        "indices": indices,
        "watchlist": wl,
        "rank_up": market.rank("down", 10),
        "rank_down": market.rank("up", 10),
    }


@app.get("/api/quote")
def quote(symbol: str = Query(...)):
    q = market.get_quote(symbol)
    if not q:
        raise HTTPException(404, "没有找到这个标的，请检查代码")
    return q


@app.get("/api/kline")
def kline(symbol: str = Query(...), days: int = 120):
    return {"symbol": symbol, "rows": market.kline(symbol, min(max(days, 30), 400))}


@app.get("/api/search")
def search(q: str = Query(..., min_length=1)):
    return market.search(q.strip(), 12)


@app.get("/api/watchlist")
def watchlist_get():
    con = db()
    try:
        return [dict(r) for r in con.execute("SELECT * FROM watchlist ORDER BY sort").fetchall()]
    finally:
        con.close()


class WatchReq(BaseModel):
    symbol: str
    name: str
    kind: str


@app.post("/api/watchlist")
def watchlist_add(req: WatchReq):
    if req.symbol.startswith("f"):
        real = market.get_fund_quote(req.symbol[1:])
        name, kind = (real["name"], "fund") if real else (req.name, "fund")
    else:
        q = market.get_quote(req.symbol)
        if not q:
            raise HTTPException(404, "没有找到该标的")
        name, kind = q["name"], q["kind"]
    with tx() as con:
        mx = con.execute("SELECT COALESCE(MAX(sort),0) m FROM watchlist").fetchone()["m"]
        con.execute("INSERT OR REPLACE INTO watchlist(symbol,name,kind,sort) VALUES(?,?,?,?)",
                    (req.symbol, name, kind, mx + 1))
    return {"ok": True, "name": name}


@app.delete("/api/watchlist/{symbol}")
def watchlist_del(symbol: str):
    with tx() as con:
        con.execute("DELETE FROM watchlist WHERE symbol=?", (symbol,))
    return {"ok": True}


# ---------------------------------------------------------------- 账户
def _account_payload(con):
    acc = con.execute("SELECT * FROM account WHERE id=1").fetchone()
    rows = con.execute("SELECT * FROM positions").fetchall()
    symbols = [r["symbol"] for r in rows]
    quotes = market.get_quotes(symbols)
    positions, mv, cost_mv = [], 0.0, 0.0
    for r in rows:
        td = today().isoformat()
        locked = 0.0 if r["locked_date"] != td else r["locked_qty"]
        q = quotes.get(r["symbol"])
        price = q["price"] if q else r["cost"]
        value = price * r["qty"]
        mv += value
        cost_mv += r["cost"] * r["qty"]
        pnl = value - r["cost"] * r["qty"]
        positions.append({
            "symbol": r["symbol"], "name": r["name"], "kind": r["kind"],
            "qty": r["qty"], "cost": r["cost"], "price": price,
            "market_value": round(value, 2),
            "pnl": round(pnl, 2),
            "pnl_pct": round(pnl / (r["cost"] * r["qty"]) * 100, 2) if r["cost"] and r["qty"] else 0.0,
            "sellable_qty": r["qty"] - locked,
            "today_pct": q["chg_pct"] if q else 0.0,
            "nav_date": q.get("nav_date") if q else None,
        })
    positions.sort(key=lambda p: -p["market_value"])
    cash = acc["cash"]
    total = cash + mv
    profit = total - INIT_CASH
    trades = con.execute("SELECT * FROM trades ORDER BY id DESC").fetchall()
    snapshots = con.execute("SELECT * FROM snapshots ORDER BY date").fetchall()
    return {
        "cash": round(cash, 2),
        "market_value": round(mv, 2),
        "total_asset": round(total, 2),
        "init_cash": INIT_CASH,
        "profit": round(profit, 2),
        "profit_pct": round(profit / INIT_CASH * 100, 2),
        "cost_value": round(cost_mv, 2),
        "positions": positions,
        "trades": [dict(t) for t in trades],
        "snapshots": [dict(s) for s in snapshots],
        "holding_days": (today() - date.fromisoformat(acc["created_at"][:10])).days,
    }


def _snapshot(con, payload):
    con.execute("INSERT OR REPLACE INTO snapshots(date,total,cash,mv) VALUES(?,?,?,?)",
                (today().isoformat(), payload["total_asset"], payload["cash"], payload["market_value"]))


@app.get("/api/account")
def account():
    con = db()
    try:
        # 跨日解冻
        for r in con.execute("SELECT * FROM positions").fetchall():
            _reset_lock(con, r)
        con.commit()
        p = _account_payload(con)
        _snapshot(con, p)
        con.commit()
        return p
    finally:
        con.close()


@app.post("/api/trade")
def trade(req: TradeReq):
    symbol, side, qty = req.symbol.strip(), req.side, req.qty
    if side not in ("buy", "sell"):
        raise HTTPException(400, "交易方向不对")
    if qty <= 0:
        raise HTTPException(400, "数量必须大于 0")

    q = market.get_quote(symbol)
    if not q:
        raise HTTPException(404, "没有找到该标的")
    price = float(req.price) if req.price else q["price"]
    if price <= 0:
        raise HTTPException(400, "该标的当前无法交易（停牌或净值异常）")
    kind = q["kind"]
    if kind == "index":
        raise HTTPException(400, "指数不能直接买卖，可以买对应的 ETF，比如沪深300ETF（510300）")
    if kind != "fund":
        qty = int(qty)
        unit = q.get("trade_unit") or 100
        if qty % unit != 0:
            raise HTTPException(400, f"A股必须按「手」下单，{unit} 股为一手，你输入的 {qty} 股不是整数倍")
    _validate_price(q, side, kind)

    with tx() as con:
        for r in con.execute("SELECT * FROM positions").fetchall():
            _reset_lock(con, r)
        acc = con.execute("SELECT * FROM account WHERE id=1").fetchone()
        cash = acc["cash"]
        pos = con.execute("SELECT * FROM positions WHERE symbol=?", (symbol,)).fetchone()
        td = today().isoformat()
        ts = now_str()
        note = ""

        if side == "buy":
            # 申购费为内扣：买入同样要额外付出这笔费用
            fee, _net = _fee_of(kind, price, qty, "buy")
            need = price * qty + fee
            if need > cash + 1e-6:
                raise HTTPException(
                    400, f"可用资金不足：这笔需要 {need:,.2f} 元，你只有 {cash:,.2f} 元")
            if pos:
                new_qty = pos["qty"] + qty
                new_cost = (pos["cost"] * pos["qty"] + price * qty + fee) / new_qty
                con.execute("UPDATE positions SET qty=?, cost=?, locked_qty=locked_qty+?, locked_date=? WHERE symbol=?",
                            (new_qty, new_cost, qty, td, symbol))
            else:
                con.execute(
                    "INSERT INTO positions(symbol,name,kind,qty,cost,locked_qty,locked_date,opened_at)"
                    " VALUES(?,?,?,?,?,?,?,?)",
                    (symbol, q["name"], kind, qty, price + (fee / qty if qty else 0), qty, td, td))
            con.execute("UPDATE account SET cash=cash-? WHERE id=1", (need,))
            note = "按最新价成交"

        else:
            if not pos or pos["qty"] <= 0:
                raise HTTPException(400, "你还没有这个标的的持仓")
            locked = pos["locked_qty"] if pos["locked_date"] == td else 0.0
            sellable = pos["qty"] - locked
            if qty > sellable + 1e-8:
                if sellable <= 0:
                    raise HTTPException(400, "A股实行 T+1：今天买入的份额明天才能卖，先拿住别急")
                raise HTTPException(400, f"可卖数量不足：今天最多卖 {sellable:g} 股（T+1 限制）")
            if qty > pos["qty"] + 1e-8:
                raise HTTPException(400, f"持仓只有 {pos['qty']:g} 股，卖不了这么多")
            opened = pos["opened_at"] or td
            holding_days = (today() - date.fromisoformat(opened)).days
            fee, _ = _fee_of(kind, price, qty, "sell", holding_days)
            proceeds = price * qty - fee
            realized = (price - pos["cost"]) * qty - fee
            con.execute("UPDATE account SET cash=cash+? WHERE id=1", (proceeds,))
            remain = pos["qty"] - qty
            if remain <= 1e-8:
                con.execute("DELETE FROM positions WHERE symbol=?", (symbol,))
            else:
                con.execute("UPDATE positions SET qty=?, locked_qty=? WHERE symbol=?",
                            (remain, max(0.0, locked - qty), symbol))
            note = "按最新价成交"

        con.execute(
            "INSERT INTO trades(ts,date,symbol,name,kind,side,price,qty,gross,fee,realized,note)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (ts, td, symbol, q["name"], kind, side, price, qty,
             round(price * qty, 2), round(fee, 2), round(realized if side == "sell" else 0, 2), note))
        payload = _account_payload(con)
        _snapshot(con, payload)
        return payload


@app.post("/api/reset")
def reset_account():
    with tx() as con:
        con.execute("DELETE FROM positions")
        con.execute("DELETE FROM trades")
        con.execute("DELETE FROM snapshots")
        con.execute("UPDATE account SET cash=?, created_at=? WHERE id=1",
                     (INIT_CASH, datetime.now(SH).isoformat(timespec="seconds")))
    return {"ok": True}


# ---------------------------------------------------------------- 静态页面
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/")
def index():
    return FileResponse(os.path.join(STATIC, "index.html"))


@app.get("/favicon.ico")
def favicon():
    return FileResponse(os.path.join(STATIC, "favicon.svg"))


@app.on_event("startup")
def _startup():
    import threading

    def _load():
        try:
            market.ensure_fund_index()
        except Exception:
            pass

    threading.Thread(target=_load, daemon=True).start()
