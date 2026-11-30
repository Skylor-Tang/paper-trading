"""真实行情数据源。

股票 / ETF / 指数：腾讯行情接口（实时，约 3 秒延迟）
基金净值：天天基金（东方财富）
全部为公开免费接口，无需密钥。
"""
import json
import os
import re
import threading
import time

import requests
import urllib3

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36")
EM_REFERER = {"Referer": "https://fund.eastmoney.com/"}
QUOTE_TTL = 5  # 行情缓存秒数，避免高频刷新打爆接口

HERE = os.path.dirname(os.path.abspath(__file__))
INDEX_CODES = {
    "sh000001": "上证指数",
    "sz399001": "深证成指",
    "sz399006": "创业板指",
    "sh000300": "沪深300",
    "sh000688": "科创50",
    "sh000016": "上证50",
    "sz399905": "中证500",
}

_qcache = {}
_qlock = threading.Lock()
_fund_names = {}
_fund_lock = threading.Lock()


def _f(v, default=0.0):
    try:
        if v in (None, "", "-", "--", "nan"):
            return default
        return float(v)
    except (TypeError, ValueError):
        return default


def _get(url, timeout=10, headers=None, encoding=None):
    r = requests.get(url, headers={**{"User-Agent": UA}, **(headers or {})},
                     timeout=timeout, verify=False)
    r.raise_for_status()
    if encoding:
        r.encoding = encoding
    return r.text


def kind_of(symbol, code, name=""):
    if symbol in INDEX_CODES:
        return "index"
    if symbol.startswith("f"):
        return "fund"
    if code[:2] in ("51", "56", "58", "50", "52", "15", "16", "18"):
        return "etf"
    return "stock"


# ---------------------------------------------------------------- 腾讯实时行情
def _fetch_tencent(symbols):
    out = {}
    if not symbols:
        return out
    url = "https://qt.gtimg.cn/q=" + ",".join(symbols)
    try:
        text = _get(url, timeout=10, encoding="gbk")
    except Exception as exc:  # 单次失败不影响整体
        return {"__error__": str(exc)}
    for line in text.splitlines():
        m = re.match(r'v_(\w+)="(.*)";?', line.strip())
        if not m:
            continue
        symbol, raw = m.group(1), m.group(2)
        p = raw.split("~")
        if len(p) < 35:
            continue
        code = p[2]
        name = p[1]
        prev = _f(p[4])
        price = _f(p[3], prev)
        chg = _f(p[31], price - prev)
        chg_pct = _f(p[32], (chg / prev * 100) if prev else 0.0)
        kind = kind_of(symbol, code, name)
        out[symbol] = {
            "symbol": symbol,
            "code": code,
            "name": name or INDEX_CODES.get(symbol, code),
            "kind": kind,
            "price": round(price, 3),
            "prev_close": round(prev, 3),
            "open": round(_f(p[5], prev), 3),
            "high": round(_f(p[33], price), 3),
            "low": round(_f(p[34], price), 3),
            "vol": _f(p[6]),
            "amount": _f(p[37]) * 10000,
            "chg": round(chg, 3),
            "chg_pct": round(chg_pct, 2),
            "turnover": _f(p[38]),
            "pe": _f(p[39]),
            "pb": _f(p[46]),
            "float_mcap": _f(p[44]),
            "mcap": _f(p[45]),
            "quote_time": p[30] if len(p) > 30 else "",
            "limit_pct": 0.20 if code.startswith(("300", "301", "688", "689")) else 0.10,
            "trade_unit": 200 if code.startswith(("688", "689")) else 100,
            "currency": "CNY",
        }
    return out


def get_quotes(symbols):
    """批量取行情，返回 {symbol: quote}。带 5 秒内存缓存。"""
    symbols = [s for s in dict.fromkeys(symbols) if s]
    now = time.time()
    result = {}
    missing = []
    with _qlock:
        for s in symbols:
            hit = _qcache.get(s)
            if hit and now - hit[0] < QUOTE_TTL:
                result[s] = hit[1]
            elif s.startswith("f"):
                pass
            else:
                missing.append(s)
    if missing:
        for i in range(0, len(missing), 50):
            batch = missing[i:i + 50]
            data = _fetch_tencent(batch)
            if "__error__" not in data:
                ts = time.time()
                with _qlock:
                    for s, q in data.items():
                        _qcache[s] = (ts, q)
                        result[s] = q
    # 基金净值单独走
    for s in symbols:
        if s.startswith("f") and s not in result:
            q = get_fund_quote(s[1:])
            if q:
                result[s] = q
    return result


def get_quote(symbol):
    return get_quotes([symbol]).get(symbol)


# ---------------------------------------------------------------- 涨跌幅榜
def rank(direct="down", count=10):
    """腾讯榜单接口只保证返回「前 100 名」，顺序不稳定，这里取全量后本地排序。"""
    url = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList"
    params = {"board_code": "aStock", "sort_type": "priceChange",
              "direct": direct, "offset": 0, "count": 100}
    try:
        data = json.loads(_get(url + "?" + "&".join(f"{k}={v}" for k, v in params.items()), timeout=12))
        items = data.get("data", {}).get("rank_list", []) or []
    except Exception:
        return []
    out = []
    for it in items:
        code = it.get("code", "")
        out.append({
            "symbol": code,
            "code": code[2:],
            "name": it.get("name", ""),
            "chg_pct": _f(it.get("zdf")),
            "price": 0.0,
            "turnover": _f(it.get("hsl")),
            "pe": _f(it.get("pe_ttm")),
        })
    out.sort(key=lambda x: x["chg_pct"], reverse=(direct == "down"))
    out = out[:count]
    quotes = get_quotes([o["symbol"] for o in out]) if out else {}
    for o in out:
        q = quotes.get(o["symbol"])
        if q:
            o["price"] = q["price"]
    return out


# ---------------------------------------------------------------- K线
def kline(symbol, days=120):
    """日K线，前复权（fqt=1）。东方财富失败时回退到腾讯不复权数据。"""
    if symbol.startswith("f"):
        return fund_nav_history(symbol[1:], days)
    days = int(days)
    rows = []
    try:
        secid = ("1." if symbol.startswith("sh") else "0.") + symbol[2:]
        params = ("secid=" + secid +
                  "&fields1=f1,f2,f3,f4,f5,f6"
                  "&fields2=f51,f52,f53,f54,f55,f56,f57"
                  f"&klt=101&fqt=1&end=20500101&lmt={days}")
        data = json.loads(_get("https://push2his.eastmoney.com/api/qt/stock/kline/get?" + params,
                               timeout=12))
        for line in (data.get("data") or {}).get("klines", []):
            p = line.split(",")
            if len(p) < 6:
                continue
            rows.append({
                "date": p[0], "open": _f(p[1]), "close": _f(p[2]),
                "high": _f(p[3]), "low": _f(p[4]), "volume": _f(p[5]),
            })
        if rows:
            return rows
    except Exception:
        pass

    # 回退：腾讯日K
    url = ("https://web.ifzq.gtimg.cn/appstock/app/kline/kline"
           f"?param={symbol},day,,,{days}")
    try:
        data = json.loads(_get(url, timeout=12))
        node = data.get("data", {}).get(symbol, {})
        raw = node.get("day") or node.get("qfqday") or []
    except Exception:
        return []
    for r in raw:
        if len(r) < 6:
            continue
        rows.append({
            "date": r[0], "open": _f(r[1]), "close": _f(r[2]),
            "high": _f(r[3]), "low": _f(r[4]), "volume": _f(r[5]),
        })
    return rows


# ---------------------------------------------------------------- 基金
def fund_nav_history(code, days=120):
    url = ("https://api.fund.eastmoney.com/f10/lsjz"
           f"?fundCode={code}&pageIndex=1&pageSize={int(days)}")
    try:
        data = json.loads(_get(url, timeout=12, headers=EM_REFERER))
        items = data.get("Data", {}).get("LSJZList") or []
    except Exception:
        return []
    rows = []
    for it in items:
        rows.append({
            "date": it.get("FSRQ", ""),
            "open": _f(it.get("DWJZ")),
            "close": _f(it.get("DWJZ")),
            "high": _f(it.get("DWJZ")),
            "low": _f(it.get("DWJZ")),
            "volume": 0,
            "chg_pct": _f(it.get("JZZZL")),
        })
    rows.reverse()  # 接口按日期倒序返回，翻成正序
    return rows


def get_fund_quote(code):
    """基金用「最新公布净值」当作可成交价格，符合真实的未知价原则。"""
    rows = fund_nav_history(code, 3)
    if not rows:
        return None
    latest = rows[-1]
    prev = rows[-2]["close"] if len(rows) > 1 else latest["close"]
    chg = latest["close"] - prev
    name = fund_name(code)
    return {
        "symbol": "f" + code,
        "code": code,
        "name": name or code,
        "kind": "fund",
        "price": round(latest["close"], 4),
        "prev_close": round(prev, 4),
        "open": round(latest["close"], 4),
        "high": round(latest["close"], 4),
        "low": round(latest["close"], 4),
        "vol": 0,
        "amount": 0,
        "chg": round(chg, 4),
        "chg_pct": round(chg / prev * 100, 2) if prev else 0.0,
        "turnover": 0,
        "pe": 0,
        "pb": 0,
        "float_mcap": 0,
        "mcap": 0,
        "nav_date": latest["date"],
        "quote_time": latest["date"],
        "limit_pct": 0,
        "trade_unit": 1,
        "currency": "CNY",
    }


def fund_name(code):
    global _fund_names
    with _fund_lock:
        if not _fund_names:
            try:
                path = os.path.join(HERE, "fundcodes.json")
                if os.path.exists(path):
                    with open(path, "r", encoding="utf-8") as fh:
                        _fund_names = json.load(fh)
            except Exception:
                _fund_names = {}
    return _fund_names.get(code)


def ensure_fund_index():
    """首次启动时下载全量基金代码表（约 3MB），缓存到本地供名称查询。"""
    global _fund_names
    path = os.path.join(HERE, "fundcodes.json")
    if not os.path.exists(path):
        text = _get("https://fund.eastmoney.com/js/fundcode_search.js", timeout=40)
        start = text.find("[[")
        end = text.rfind("]]")
        rows = json.loads(text[start:end + 2])
        names = {r[0]: r[2] for r in rows if len(r) > 2}
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(names, fh, ensure_ascii=False)
    with open(path, "r", encoding="utf-8") as fh:
        _fund_names = json.load(fh)


def fund_search(keyword, limit=12):
    url = "https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx"
    try:
        data = json.loads(_get(f"{url}?m=1&key={keyword}", timeout=10, headers=EM_REFERER))
        items = data.get("Datas") or []
    except Exception:
        return []
    out = []
    for it in items:
        base = it.get("FundBaseInfo") or {}
        out.append({
            "code": it.get("CODE", ""),
            "name": (base.get("SHORTNAME") or it.get("NAME", "")).strip(),
            "type": base.get("FTYPE", ""),
        })
    return out[:limit]


def stock_search(keyword, limit=12):
    """腾讯搜索：支持代码、中文、拼音首字母。"""
    try:
        text = _get(f"https://smartbox.gtimg.cn/s3/?v=2&q={keyword}&t=all", timeout=10)
    except Exception:
        return []
    out = []
    for line in text.splitlines():
        if "~" not in line:
            continue
        m = re.match(r'v_hint="(.*)"', line.strip())
        if not m:
            continue
        parts = m.group(1).split("~")
        if len(parts) < 4:
            continue
        market_code, code, name = parts[0], parts[1], parts[2]
        if market_code not in ("sh", "sz", "bj"):
            continue
        symbol = market_code + code
        out.append({
            "symbol": symbol,
            "code": code,
            "name": name,
            "kind": kind_of(symbol, code, name),
        })
    return out[:limit]


def search(keyword, limit=12):
    out = stock_search(keyword, limit)
    if len(out) < limit and not keyword.isdigit():
        out.extend({"symbol": "f" + f["code"], **f} for f in fund_search(keyword, limit - len(out)))
    elif keyword.isdigit() and len(keyword) == 6:
        f = get_fund_quote(keyword)
        if f and f.get("name") and f["name"] != keyword:
            out.append({"symbol": f["symbol"], "code": f["code"], "name": f["name"], "kind": "fund"})
    return out[:limit]
