/* ============================================================
   模拟盘训练营 —— 前端
   ============================================================ */

/* ---------------- 工具 ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const nf = (v, d = 2) => (v === null || v === undefined || isNaN(v))
  ? '--' : Number(v).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
const cls = v => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
const sgn = v => (v > 0 ? '+' : '');
const fmtPx = (v, kind) => nf(v, kind === 'fund' ? 4 : (v < 10 ? 3 : 2));
const fmtBig = v => {
  if (!v) return '--';
  if (v >= 1e8) return nf(v / 1e8, 2) + ' 亿';
  if (v >= 1e4) return nf(v / 1e4, 2) + ' 万';
  return nf(v, 0);
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const API = {
  async get(u) {
    const r = await fetch(u);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || '请求失败');
    return d;
  },
  async post(u, body) {
    const r = await fetch(u, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || '请求失败');
    return d;
  },
  async del(u) {
    const r = await fetch(u, { method: 'DELETE' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || '请求失败');
    return d;
  }
};

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = esc(msg);
  $('#toastWrap').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 2600);
  setTimeout(() => el.remove(), 3000);
}

/* ---------------- 费用模拟（与后端一致，用于下单前预估） */
const RATE = { commission: 0.00025, min: 5, stamp: 0.0005, transfer: 0.00001, fundBuy: 0.0015 };
function calcFee(kind, price, qty, side, holdingDays = 999) {
  const gross = price * qty;
  if (kind === 'fund') {
    if (side === 'buy') return gross - gross / (1 + RATE.fundBuy);
    const r = holdingDays < 7 ? 0.015 : holdingDays < 30 ? 0.005 : 0;
    return gross * r;
  }
  return Math.max(gross * RATE.commission, RATE.min) + gross * RATE.transfer + (side === 'sell' ? gross * RATE.stamp : 0);
}

/* ---------------- 状态 ---------------- */
const S = {
  view: 'market',
  overview: null,
  account: null,
  sel: null,          // 交易页选中的 symbol
  selQuote: null,
  kline: null,
  side: 'buy',
  rankTab: 'up',
  lessonOpen: -1,
  dictQ: '',
  quiz: {},
  quizDone: false,
  qty: '',
  watchlist: [],
  timer: null,
  tickTimer: null
};

const NAV_TITLE = {
  market: '行情', trade: '交易', positions: '持仓', learn: '学习', history: '交易记录'
};

/* ============================================================
   图表
   ============================================================ */
function setupCanvas(canvas, height) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || canvas.parentElement.clientWidth || 600;
  canvas.width = w * dpr;
  canvas.height = height * dpr;
  canvas.style.height = height + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h: height };
}

function drawKline(canvas, rows, kind) {
  if (!rows || !rows.length) {
    canvas.style.display = 'none';
    return;
  }
  canvas.style.display = 'block';
  const { ctx, w, h } = setupCanvas(canvas, 300);
  ctx.clearRect(0, 0, w, h);

  const padR = 58, padT = 12, padB = 26, padL = 6;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const volH = plotH * 0.16;
  const priceH = plotH - volH - 8;

  const hi = Math.max(...rows.map(r => r.high || r.close));
  const lo = Math.min(...rows.map(r => r.low || r.close));
  const pad = (hi - lo) * 0.08 || hi * 0.01;
  const top = hi + pad, bot = lo - pad;
  const y = p => padT + (top - p) / (top - bot) * priceH;

  // 网格
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.fillStyle = '#7b8a9a';
  ctx.font = '10px -apple-system, sans-serif';
  ctx.textAlign = 'left';
  for (let i = 0; i <= 4; i++) {
    const py = padT + (priceH / 4) * i;
    ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(w - padR, py); ctx.stroke();
    const val = top - (top - bot) / 4 * i;
    ctx.fillText(val.toFixed(val < 10 ? 3 : 2), w - padR + 6, py + 3);
  }

  const n = rows.length;
  const cw = plotW / n;
  const bw = Math.max(1, Math.min(11, cw * 0.62));
  const maxVol = Math.max(...rows.map(r => r.volume || 0)) || 1;

  // 成交量
  rows.forEach((r, i) => {
    if (!r.volume) return;
    const vh = (r.volume / maxVol) * volH;
    const x = padL + i * cw + cw / 2;
    const up = r.close >= r.open;
    ctx.fillStyle = up ? 'rgba(246,70,93,0.45)' : 'rgba(46,189,133,0.45)';
    ctx.fillRect(x - bw / 2, padT + priceH + 8 + (volH - vh), bw, vh);
  });

  // 蜡烛
  rows.forEach((r, i) => {
    const x = padL + i * cw + cw / 2;
    const up = r.close >= r.open;
    const color = up ? '#f6465d' : '#2ebd85';
    ctx.strokeStyle = color;
    ctx.fillStyle = up ? '#f6465d' : '#2ebd85';
    ctx.beginPath();
    ctx.moveTo(x, y(r.high));
    ctx.lineTo(x, y(r.low));
    ctx.stroke();
    const yo = y(r.open), yc = y(r.close);
    const bh = Math.max(1, Math.abs(yc - yo));
    ctx.fillRect(x - bw / 2, Math.min(yo, yc), bw, bh);
  });

  // 均线
  const ma = (len, color) => {
    const pts = [];
    rows.forEach((r, i) => {
      if (i < len - 1) return;
      let s = 0;
      for (let k = i - len + 1; k <= i; k++) s += rows[k].close;
      pts.push([padL + i * cw + cw / 2, y(s / len)]);
    });
    if (pts.length < 2) return;
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
    ctx.stroke();
    ctx.lineWidth = 1;
  };
  ma(5, '#f0b90b');
  ma(10, '#4a9eff');
  ma(20, '#b166ff');

  // 最新价虚线
  const last = rows[rows.length - 1];
  const ly = y(last.close);
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(240,185,11,0.45)';
  ctx.beginPath(); ctx.moveTo(padL, ly); ctx.lineTo(w - padR, ly); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#f0b90b';
  ctx.fillRect(w - padR + 1, ly - 8, padR - 4, 16);
  ctx.fillStyle = '#14100a';
  ctx.fillText(last.close.toFixed(last.close < 10 ? 3 : 2), w - padR + 6, ly + 3);

  // 日期
  ctx.fillStyle = '#7b8a9a';
  ctx.textAlign = 'center';
  const steps = Math.min(6, n);
  for (let i = 0; i < steps; i++) {
    const idx = Math.floor((i / Math.max(1, steps - 1)) * (n - 1));
    ctx.fillText(rows[idx].date.slice(5), padL + idx * cw + cw / 2, h - 8);
  }

  // 图例
  ctx.textAlign = 'left';
  ctx.font = '10px -apple-system, sans-serif';
  ctx.fillStyle = '#f0b90b'; ctx.fillText('MA5', padL + 4, 12);
  ctx.fillStyle = '#4a9eff'; ctx.fillText('MA10', padL + 34, 12);
  ctx.fillStyle = '#b166ff'; ctx.fillText('MA20', padL + 72, 12);
}

function drawEquity(canvas, snaps, initCash) {
  if (!snaps || !snaps.length) {
    canvas.style.display = 'none';
    return;
  }
  canvas.style.display = 'block';
  const { ctx, w, h } = setupCanvas(canvas, 190);
  ctx.clearRect(0, 0, w, h);
  const padR = 62, padL = 6, padT = 12, padB = 20;
  const plotW = w - padL - padR, plotH = h - padT - padB;

  const vals = snaps.map(s => s.total);
  const hi = Math.max(...vals, initCash), lo = Math.min(...vals, initCash);
  const minRange = initCash * 0.012;
  let top = hi, bot = lo;
  if (top - bot < minRange) {
    const mid = (top + bot) / 2;
    top = mid + minRange / 2; bot = mid - minRange / 2;
  } else {
    const pad = (top - bot) * 0.15;
    top += pad; bot -= pad;
  }
  const x = i => padL + (plotW / Math.max(1, snaps.length - 1)) * i;
  const y = v => padT + (top - v) / (top - bot) * plotH;

  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.font = '10px -apple-system, sans-serif';
  ctx.fillStyle = '#7b8a9a';
  for (let i = 0; i <= 3; i++) {
    const py = padT + plotH / 3 * i;
    ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(w - padR, py); ctx.stroke();
    ctx.fillText(fmtBig(top - (top - bot) / 3 * i), w - padR + 6, py + 3);
  }
  // 初始资金基准线
  ctx.setLineDash([5, 5]);
  ctx.strokeStyle = 'rgba(123,138,154,0.45)';
  ctx.beginPath(); ctx.moveTo(padL, y(initCash)); ctx.lineTo(w - padR, y(initCash)); ctx.stroke();
  ctx.setLineDash([]);

  const pts = snaps.map((s, i) => [x(i), y(s.total)]);
  if (pts.length === 1) pts.push([padL + plotW, pts[0][1]]);
  const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
  grad.addColorStop(0, 'rgba(240,185,11,0.22)');
  grad.addColorStop(1, 'rgba(240,185,11,0)');
  ctx.beginPath();
  ctx.moveTo(pts[0][0], padT + plotH);
  pts.forEach(p => ctx.lineTo(p[0], p[1]));
  ctx.lineTo(pts[pts.length - 1][0], padT + plotH);
  ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();

  ctx.beginPath();
  pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
  ctx.strokeStyle = '#f0b90b';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.lineWidth = 1;

  const lastPt = pts[pts.length - 1];
  ctx.beginPath();
  ctx.arc(lastPt[0], lastPt[1], 3.5, 0, Math.PI * 2);
  ctx.fillStyle = '#f0b90b';
  ctx.fill();

  ctx.fillStyle = '#7b8a9a';
  ctx.textAlign = 'center';
  const n = snaps.length;
  const steps = Math.min(4, n);
  for (let i = 0; i < steps; i++) {
    const idx = Math.floor(i / Math.max(1, steps - 1) * (n - 1));
    ctx.fillText(snaps[idx].date.slice(5), x(idx), h - 6);
  }
}

/* ============================================================
   学习内容
   ============================================================ */
const LESSONS = [
  {
    t: '第一次看懂行情报价', s: '开高低收、涨跌幅、成交量、换手率',
    b: `<p>打开行情软件，一堆数字扑面而来。其实日常只需要盯住下面这几个。</p>
    <h4>价格四要素</h4>
    <ul>
      <li><strong>今开</strong>：当天第一笔成交价，反映隔夜情绪。</li>
      <li><strong>最高 / 最低</strong>：当天波动区间，差值除以昨收就是<strong>振幅</strong>。</li>
      <li><strong>现价</strong>：最新一笔成交价，模拟盘就按这个价给你撮合。</li>
      <li><strong>昨收</strong>：今天所有涨跌幅的基准。</li>
    </ul>
    <h4>涨跌幅怎么算</h4>
    <p>涨跌额 = 现价 − 昨收；涨跌幅 = 涨跌额 ÷ 昨收 × 100%。A 股用红色表示涨、绿色表示跌，和美股正好相反。</p>
    <h4>成交量和成交额</h4>
    <p>成交量是「多少手」，成交额是「多少钱」。同样的涨幅，成交额大说明资金是真的在进场，缩量上涨往往撑不住。</p>
    <h4>换手率</h4>
    <p>换手率 = 成交量 ÷ 流通股本。低于 1% 是冷门股，3%–7% 属于活跃，超过 15% 通常是题材炒作的尾声，风险很高。</p>
    <div class="quote-line">练习：在本应用「行情」页随便点开一只股票，把今开、最高、最低、昨收四个数字找出来，再自己算一遍涨跌幅。</div>`
  },
  {
    t: 'A 股的交易规则：T+1、涨跌停、一手', s: '为什么今天买的明天才能卖',
    b: `<p>这一节是全应用最该先看的，很多新手亏钱不是因为选错股，而是不懂规则。</p>
    <h4>T+1</h4>
    <p>今天买入的股票，<strong>最早明天才能卖</strong>。所以「今天买了今天就跌」这件事，你只能看着，没有任何办法补救。这也是为什么不要把所有钱一次性打出去。</p>
    <h4>涨跌停板</h4>
    <ul>
      <li>主板（沪市 60、深市 00）：<strong>±10%</strong></li>
      <li>创业板 30、科创板 68：<strong>±20%</strong></li>
      <li>ST 股：<strong>±5%</strong></li>
    </ul>
    <p>涨停时买不进、跌停时卖不掉，这不是软件 bug，是真实市场的流动性风险。在模拟盘里试一次「跌停卖出被拒」，印象会比看十篇文章深。</p>
    <h4>一手 = 100 股</h4>
    <p>买入必须是 100 股的整数倍（科创板 200 股起）。茅台 1400 元一股，买一手就是 14 万，这就是为什么新手更适合从 ETF 或基金开始。</p>
    <h4>交易时间</h4>
    <p>周一到周五 9:30–11:30、13:00–15:00，法定节假日休市。周末的价格是上周五的收盘价，不会变动。</p>
    <div class="quote-line">练习：在交易页买入任意股票，然后立刻尝试卖出，看看系统给你的 T+1 提示。</div>`
  },
  {
    t: '看懂 K 线与均线', s: '一根 K 线就是一个交易日的情绪',
    b: `<h4>一根 K 线讲四件事</h4>
    <p>开盘价、收盘价、最高价、最低价，浓缩成一根柱子。收盘高于开盘是<strong>阳线</strong>（红色），低于开盘是<strong>阴线</strong>（绿色）。上下的细线叫影线，代表盘中冲高或杀跌后被拉回。</p>
    <h4>均线是什么</h4>
    <p>MA5 / MA10 / MA20 分别是最近 5、10、20 个交易日的平均收盘价，把每天的价格磨平，只看趋势方向。</p>
    <ul>
      <li>价格在 MA20 上方 → 中期趋势偏强</li>
      <li>MA5 上穿 MA20 → 短期转强的信号（金叉）</li>
      <li>价格跌破 MA20 且拉不回来 → 趋势可能走坏</li>
    </ul>
    <h4>看图的正确姿势</h4>
    <p>先看月线/周线判断大方向，再看日线找买点。新手最大的问题是只盯分时图，被几根小阴线吓得割肉，或者被一根大阳线骗进去追高。</p>
    <div class="quote-line">练习：打开「交易」页点一只 ETF，看它的 120 日 K 线，试着说出现在价格在 MA20 的上方还是下方。</div>`
  },
  {
    t: '手续费是怎么吃掉收益的', s: '佣金、印花税、过户费',
    b: `<p>每笔交易都有成本，交易越频繁，成本越吓人。</p>
    <table class="tbl" style="margin:10px 0">
      <thead><tr><th>费用</th><th style="text-align:right">费率</th><th style="text-align:right">收取时机</th></tr></thead>
      <tbody>
        <tr><td>佣金</td><td style="text-align:right">万 2.5（最低 5 元）</td><td style="text-align:right">买、卖都收</td></tr>
        <tr><td>印花税</td><td style="text-align:right">0.05%</td><td style="text-align:right">只在卖出时收</td></tr>
        <tr><td>过户费</td><td style="text-align:right">万 0.1</td><td style="text-align:right">买、卖都收</td></tr>
      </tbody>
    </table>
    <p>算一笔账：10 万元买卖一个来回，佣金约 50 元、印花税 50 元、过户费 2 元，合计约 100 元，也就是 <strong>0.1%</strong>。看起来不多？如果你一个月交易 10 个来回，一年就是 12% 的成本，而沪深 300 的长期年化也就 8% 左右。</p>
    <p>更扎心的是<strong>最低 5 元</strong>：买 5000 元的股票，佣金按万 2.5 只要 1.25 元，但实际收 5 元，实际费率变成了千分之一，是名义费率的 4 倍。所以单笔金额太小很不划算。</p>
    <div class="quote-line">练习：在交易页用「费用明细」看一笔 1 万元的买入到底要花多少成本，再对比一笔 10 万元的。</div>`
  },
  {
    t: '基金是什么，净值怎么算', s: '把钱交给专业的人去打理',
    b: `<p>基金就是很多人把钱凑给基金公司，由基金经理去买一篮子股票或债券。你买到的是<strong>份额</strong>，每一份值多少钱叫<strong>净值</strong>。</p>
    <h4>净值的三条铁律</h4>
    <ul>
      <li><strong>未知价原则</strong>：今天 15:00 前申购，按<strong>今天收盘后</strong>算出的净值成交，你下单时并不知道价格。</li>
      <li><strong>一天只有一个价</strong>：基金不像股票那样盘中波动，净值每天只公布一次。</li>
      <li><strong>净值高不代表贵</strong>：净值 3 元的基金和净值 1 元的基金，涨 1% 都是涨 1%。判断贵不贵要看它持仓的股票，不是净值数字。</li>
    </ul>
    <h4>申购和赎回的费用</h4>
    <p>申购费常见 1.5%，第三方平台打折后 0.15%；赎回费按持有时间递减，通常持有不满 7 天收 1.5%（惩罚短线），满 2 年免掉。这也是为什么基金不适合炒短线。</p>
    <div class="quote-line">注意：模拟盘里的基金用的是<strong>最新公布的净值</strong>，和真实世界一样是「滞后一天」的成交价，这是正常的。</div>`
  },
  {
    t: '基金家族：货基、债基、混合、指数、ETF、QDII', s: '选错类型，比选错产品更致命',
    b: `<table class="tbl" style="margin:10px 0">
      <thead><tr><th>类型</th><th style="text-align:right">主要投什么</th><th style="text-align:right">波动</th></tr></thead>
      <tbody>
        <tr><td>货币基金</td><td style="text-align:right">存款、短期债券</td><td style="text-align:right">几乎无</td></tr>
        <tr><td>债券基金</td><td style="text-align:right">国债、企业债</td><td style="text-align:right">小</td></tr>
        <tr><td>混合基金</td><td style="text-align:right">股票 + 债券灵活配</td><td style="text-align:right">中</td></tr>
        <tr><td>股票基金</td><td style="text-align:right">80% 以上是股票</td><td style="text-align:right">大</td></tr>
        <tr><td>指数基金</td><td style="text-align:right">复制某个指数的成分股</td><td style="text-align:right">跟随指数</td></tr>
        <tr><td>ETF</td><td style="text-align:right">场内交易的指数基金</td><td style="text-align:right">跟随指数</td></tr>
        <tr><td>QDII</td><td style="text-align:right">境外资产（美股、港股）</td><td style="text-align:right">大 + 汇率</td></tr>
      </tbody>
    </table>
    <h4>ETF 和场外基金的区别</h4>
    <p>ETF 像股票一样在券商账户里<strong>实时交易</strong>，有秒级行情，手续费按佣金算；场外基金只能在支付宝/天天基金申购，按当天净值成交，T+1 确认。本应用里 ETF 用「手」买卖，场外基金用「金额」申购，就是这个道理。</p>
    <h4>新手怎么配</h4>
    <p>如果完全没经验，可以从<strong>宽基指数（沪深 300、中证 500）</strong>开始，它买了一篮子股票，天然分散，不会因为一只股票暴雷而血本无归。行业主题基金（白酒、医药、半导体）波动极大，不建议作为第一支基金。</p>`
  },
  {
    t: '定投与资产配置', s: '普通人唯一能稳定执行的策略',
    b: `<h4>为什么定投有效</h4>
    <p>定投 = 每个月固定日期、固定金额买入。跌的时候同样的钱买到更多份额，涨的时候买到更少，长期下来成本被摊低。它解决的不是「收益最大化」，而是<strong>让你不必猜顶猜底</strong>。</p>
    <h4>微笑曲线</h4>
    <p>市场下跌时坚持定投，账户会先亏；等市场回到起点，你的账户却是赚的——因为低位攒了大量便宜份额。这条「先跌后涨」的曲线叫微笑曲线，是定投最核心的逻辑。</p>
    <h4>资产配置</h4>
    <p>把鸡蛋放进不同篮子：股票型 + 债券型 + 货币基金 + 黄金/海外。不同资产涨跌不同步，组合的波动就比单一资产小。一个极简的入门组合：<strong>50% 宽基指数 + 30% 债基 + 20% 货基</strong>，每年再平衡一次。</p>
    <h4>再平衡</h4>
    <p>涨多了的卖一点，跌多了的补一点，让比例回到目标值。它本质是「强制高抛低吸」，反人性，但有效。</p>
    <div class="quote-line">练习：用模拟盘同时买入沪深300ETF 和一只债基，一个月后回来看两者走势的差异。</div>`
  },
  {
    t: '新手最容易踩的 8 个坑', s: '每一课都是真金白银换来的',
    b: `<ol>
      <li><strong>追涨杀跌</strong>：看到大涨就追，往往买在山顶；跌了就割，往往卖在地板。</li>
      <li><strong>满仓一只</strong>：一只股票暴雷，账户直接腰斩。分散是唯一免费的午餐。</li>
      <li><strong>听消息炒股</strong>：能传到你这的消息，早就在价格里了，你往往是接盘的那个。</li>
      <li><strong>频繁交易</strong>：手续费 + 印花税一年能吃掉 10% 以上，还不算判断错误的损失。</li>
      <li><strong>不设止损</strong>：亏 10% 时想「回本就卖」，结果亏到 40%。止损位要在买入前就定好。</li>
      <li><strong>加杠杆</strong>：融资融券会让亏损放大，新手强烈不建议碰。</li>
      <li><strong>用生活必需的钱</strong>：只用 3 年内用不到的闲钱，否则心态必然崩。</li>
      <li><strong>把模拟当真实</strong>：模拟盘没有真实的恐惧和贪婪，所以练习时要按真实金额、真实纪律执行，否则练了也白练。</li>
    </ol>
    <div class="quote-line">记住一句话：<strong>先学会不亏，再想怎么赚。</strong></div>`
  }
];

const DICT = [
  ['市盈率 PE', '股价 ÷ 每股收益。意思是按现在的盈利水平，多少年能回本。20 倍 PE 大约等于年化 5% 的回报预期。越高说明市场越乐观，也越贵。'],
  ['市净率 PB', '股价 ÷ 每股净资产。银行、钢铁等重资产行业常用，PB 小于 1 叫「破净」。'],
  ['换手率', '成交量 ÷ 流通股本。反映交易活跃度，过低没人气，过高往往在炒作尾声。'],
  ['成交量 / 成交额', '成交量是「多少手」，成交额是「多少钱」。放量上涨更可信，缩量上涨容易是假象。'],
  ['涨停 / 跌停', '主板 ±10%，创业板与科创板 ±20%，ST ±5%。涨停时买不进，跌停时卖不掉。'],
  ['T+1', '今天买入的股票，最早下一个交易日才能卖出。'],
  ['一手', 'A 股买入的最小单位，100 股。科创板最小 200 股。'],
  ['除权除息', '分红送股后股价会相应下调，图形上留下一个「缺口」，这不是暴跌。'],
  ['复权', '把分红送股的缺口补回去，让 K 线连续可比。看长期走势应该用前复权。'],
  ['ETF', '交易型开放式指数基金，像股票一样在券商账户实时买卖，费率低、跟踪指数。'],
  ['LOF', '上市开放式基金，既能在场内买卖，也能在场外申购赎回。'],
  ['净值', '基金每份的价格，每天收盘后计算并公布一次。净值高低不代表贵贱。'],
  ['申购 / 赎回', '场外基金的买入叫申购、卖出叫赎回，按当日净值成交，通常 T+1 确认。'],
  ['QDII', '投资境外市场的基金，除了市场风险还要承担汇率波动。'],
  ['最大回撤', '历史上从最高点跌到最低点的幅度。衡量「最坏情况下你会亏多少」。'],
  ['夏普比率', '每承担一份风险，换来多少超额收益。越高说明基金「赚钱的性价比」越好。'],
  ['定投', '定期定额买入，跌时多买、涨时少买，摊低持仓成本。'],
  ['止盈 / 止损', '提前定好目标收益率和最大亏损幅度，到点就执行，不靠临场情绪。'],
  ['蓝筹 / 白马', '市值大、业绩稳定、分红慷慨的公司，波动相对小，适合打底仓。'],
  ['题材股', '靠概念和消息驱动的股票，波动极大，来得快去得也快，新手慎碰。']
];

const QUIZ = [
  { q: '今天买入的股票，最快什么时候可以卖出？', o: ['当天下午', '下一个交易日', '一周以后'], a: 1, e: 'A 股实行 T+1，今天买入的份额明天才能卖，这也是不要满仓梭哈的原因。' },
  { q: '某股票昨收 10 元，现价 11 元，主板涨跌幅是？', o: ['+10%，已涨停', '+10%，还能买', '+1%'], a: 0, e: '(11−10)/10 = 10%，主板涨停板就是 10%，此时买单很难成交。' },
  { q: '茅台 1400 元/股，最少要花多少钱买一手？', o: ['1400 元', '14000 元', '140000 元'], a: 2, e: '一手 = 100 股，1400 × 100 = 14 万元。所以新手更适合从 ETF 开始。' },
  { q: '以下哪项费用只在卖出时收取？', o: ['佣金', '印花税', '过户费'], a: 1, e: '印花税只在卖出环节单边收取，目前税率 0.05%。' },
  { q: '基金的「未知价原则」是指？', o: ['净值永远不公布', '下单时不知道成交净值，按当日收盘净值确认', '只能在收盘后申购'], a: 1, e: '今天申购的基金，按今天收盘后计算出的净值成交，下单时看不到价格。' },
  { q: '净值 3 元的基金和净值 1 元的基金，哪个更贵？', o: ['净值 3 元的更贵', '净值 1 元的更贵', '无法直接比较，要看持仓和涨幅'], a: 2, e: '净值只是每份的价格，涨 1% 都是涨 1%，和贵不贵没有直接关系。' },
  { q: '以下哪种基金波动通常最小？', o: ['股票型基金', '货币基金', '行业指数基金'], a: 1, e: '货币基金主要投存款和短期债券，几乎不会亏损，收益也低。' },
  { q: '定投能够摊低成本，主要原因是？', o: ['跌的时候同样的钱买到更多份额', '定投有手续费折扣', '定投保证一定赚钱'], a: 0, e: '下跌时同样的金额能买到更多份额，长期摊低平均成本，但它不保证一定赚钱。' }
];

/* ============================================================
   视图
   ============================================================ */
function nav(view) {
  S.view = view;
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.nav === view));
  $('#pageTitle').textContent = NAV_TITLE[view];
  render();
}

async function render() {
  const view = $('#view');
  try {
    if (S.view === 'market') {
      if (!S.overview) S.overview = await API.get('/api/overview');
      view.innerHTML = viewMarket();
      bindMarket();
    } else if (S.view === 'trade') {
      if (!S.overview) S.overview = await API.get('/api/overview');
      if (!S.account) S.account = await API.get('/api/account');
      if (!S.sel) {
        const wl = S.overview.watchlist || [];
        S.sel = wl.length ? wl[0].symbol : 'sh510300';
      }
      if (!S.selQuote) S.selQuote = await API.get('/api/quote?symbol=' + encodeURIComponent(S.sel));
      view.innerHTML = viewTrade();
      bindTrade();
      loadKline(S.sel, $('#tradeChart'));
    } else if (S.view === 'positions') {
      S.account = await API.get('/api/account');
      view.innerHTML = viewPositions();
      bindPositions();
    } else if (S.view === 'learn') {
      view.innerHTML = viewLearn();
      bindLearn();
    } else {
      S.account = await API.get('/api/account');
      view.innerHTML = viewHistory();
    }
    updateSide();
  } catch (e) {
    view.innerHTML = `<div class="card"><div class="empty">加载失败：${esc(e.message)}<br><button class="btn" style="margin-top:14px" onclick="location.reload()">重新加载</button></div></div>`;
  }
}

function updateSide() {
  if (S.account) {
    $('#sideTotal').textContent = '¥' + nf(S.account.total_asset, 0);
    const p = S.account.profit;
    const el = $('#sidePnl');
    el.textContent = (p >= 0 ? '+' : '') + nf(p, 0);
    el.className = 'mono ' + cls(p);
  }
}

/* ---------------- 行情页 ---------------- */
function viewMarket() {
  const o = S.overview;
  const idx = (o.indices || []).slice(0, 4).map(q => `
    <div class="index-card" onclick="openSymbol('${q.symbol}')">
      <div class="nm">${esc(q.name)}</div>
      <div class="px mono ${cls(q.chg_pct)}">${nf(q.price, 2)}</div>
      <div class="ch mono ${cls(q.chg_pct)}">${sgn(q.chg)}${nf(q.chg, 2)}　${sgn(q.chg_pct)}${nf(q.chg_pct, 2)}%</div>
    </div>`).join('');

  const rankList = (S.rankTab === 'up' ? o.rank_up : o.rank_down) || [];
  const rankRows = rankList.map((r, i) => `
    <tr class="clickable" onclick="openSymbol('${r.symbol}')">
      <td><div class="nm-cell"><span class="n">${i + 1}. ${esc(r.name)}</span><span class="c">${esc(r.code)}</span></div></td>
      <td class="mono">${r.price ? fmtPx(r.price) : '--'}</td>
      <td class="mono ${cls(r.chg_pct)}">${sgn(r.chg_pct)}${nf(r.chg_pct, 2)}%</td>
    </tr>`).join('');

  const wlRows = (o.watchlist || []).map(q => `
    <tr class="clickable" onclick="openSymbol('${q.symbol}')">
      <td><div class="nm-cell"><span class="n">${esc(q.name)}</span><span class="c">${esc(q.code)}</span></div></td>
      <td class="mono ${cls(q.chg_pct)}">${fmtPx(q.price, q.kind)}</td>
      <td class="mono ${cls(q.chg_pct)}">${sgn(q.chg_pct)}${nf(q.chg_pct, 2)}%</td>
    </tr>`).join('');

  return `
  <div class="grid g4" style="margin-bottom:16px">${idx}</div>
  <div class="grid split">
    <div class="card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
        <div class="card-title" style="margin:0">沪深个股</div>
        <div class="tabs" style="width:150px">
          <button class="tab ${S.rankTab === 'up' ? 'active' : ''}" data-rank="up">涨幅榜</button>
          <button class="tab ${S.rankTab === 'down' ? 'active' : ''}" data-rank="down">跌幅榜</button>
        </div>
      </div>
      <table class="tbl">
        <thead><tr><th>名称</th><th>现价</th><th>涨跌幅</th></tr></thead>
        <tbody>${rankRows || '<tr><td colspan="3" class="empty">暂无数据</td></tr>'}</tbody>
      </table>
    </div>
    <div class="card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
        <div class="card-title" style="margin:0">我的自选</div>
        <span style="font-size:11px;color:var(--muted)">点击查看详情</span>
      </div>
      <table class="tbl">
        <thead><tr><th>名称</th><th>现价</th><th>涨跌幅</th></tr></thead>
        <tbody>${wlRows || '<tr><td colspan="3" class="empty">自选是空的，去搜索框加几个吧</td></tr>'}</tbody>
      </table>
    </div>
  </div>`;
}

function bindMarket() {
  $$('[data-rank]').forEach(b => b.onclick = () => {
    S.rankTab = b.dataset.rank;
    $('#view').innerHTML = viewMarket();
    bindMarket();
  });
}

/* ---------------- 交易页 ---------------- */
function viewTrade() {
  const o = S.overview;
  const wl = o.watchlist || [];
  const q = S.selQuote;
  const acct = S.account;
  const isFund = q && q.kind === 'fund';

  const wlRows = wl.map(item => `
    <div class="list-row ${item.symbol === S.sel ? 'active' : ''}" data-sel="${item.symbol}">
      <div>
        <div class="nm">${esc(item.name)}</div>
        <div class="cd">${esc(item.code)} · ${kindLabel(item.kind)}</div>
      </div>
      <div class="px">
        <div class="p mono ${cls(item.chg_pct)}">${fmtPx(item.price, item.kind)}</div>
        <div class="c mono ${cls(item.chg_pct)}">${sgn(item.chg_pct)}${nf(item.chg_pct, 2)}%</div>
      </div>
    </div>`).join('');

  const pos = (acct.positions || []).find(p => p.symbol === S.sel);
  const sellable = pos ? pos.sellable_qty : 0;

  return `
  <div class="trade-layout">
    <div class="card" style="padding:12px">
      <div class="card-title" style="padding:4px 6px 0">自选标的</div>
      <div style="max-height:520px;overflow-y:auto">
        ${wlRows || '<div class="empty">自选是空的</div>'}
      </div>
      <div class="hint" style="margin-top:12px">
        交易规则：A 股 T+1、100 股为一手、主板 ±10% 涨跌停。基金按最新公布净值成交。
      </div>
    </div>

    <div>
      <div class="card" style="margin-bottom:16px">
        <div class="hero">
          <div>
            <div style="display:flex;align-items:center;gap:10px">
              <span style="font-size:19px;font-weight:700">${esc(q ? q.name : '--')}</span>
              <span class="tag">${esc(q ? q.code : '')}</span>
              <span class="tag">${kindLabel(q ? q.kind : '')}</span>
            </div>
            <div class="big-price mono ${cls(q ? q.chg_pct : 0)}" style="margin-top:10px">${q ? fmtPx(q.price, q.kind) : '--'}</div>
            <div class="chg-line ${cls(q ? q.chg_pct : 0)}">
              ${sgn(q && q.chg)}${nf(q && q.chg, 3)}　${sgn(q && q.chg_pct)}${nf(q && q.chg_pct, 2)}%
            </div>
          </div>
          <div class="meta">
            <div><div class="m">今开</div><div class="v mono">${q ? fmtPx(q.open, q.kind) : '--'}</div></div>
            <div><div class="m">最高</div><div class="v mono up">${q ? fmtPx(q.high, q.kind) : '--'}</div></div>
            <div><div class="m">最低</div><div class="v mono down">${q ? fmtPx(q.low, q.kind) : '--'}</div></div>
            <div><div class="m">成交额</div><div class="v mono">${fmtBig(q && q.amount)}</div></div>
            <div><div class="m">市盈率</div><div class="v mono">${q && q.pe ? nf(q.pe, 2) : '--'}</div></div>
            <div><div class="m">${q && q.kind === 'fund' ? '净值日期' : '更新时间'}</div><div class="v mono">${q ? fmtTime(q) : '--'}</div></div>
          </div>
        </div>
        <div class="chart-box" style="margin-top:14px">
          <canvas id="tradeChart"></canvas>
        </div>
      </div>

      <div class="grid g2">
        <div class="card order-card">
          <div class="order-head">
            <button class="side-btn buy ${S.side === 'buy' ? 'active' : ''}" data-side="buy">买入</button>
            <button class="side-btn sell ${S.side === 'sell' ? 'active' : ''}" data-side="sell">卖出</button>
          </div>
          <div class="field">
            <label>${S.side === 'buy'
              ? (isFund ? '买入金额（元）' : '买入数量（股）')
              : (isFund ? '赎回份额' : '卖出数量（股）')}</label>
            <div class="qty-row">
              <input id="qtyInput" type="number" inputmode="decimal" placeholder="请输入数量"
                     value="${S.qty}" min="0" step="${isFund ? '0.01' : (q && q.trade_unit) || 100}">
            </div>
            <div class="quick">
              ${S.side === 'buy'
                ? `<button data-qf="0.25">1/4 仓</button><button data-qf="0.5">半仓</button><button data-qf="1">全仓</button>`
                : `<button data-qf="0.25">卖 1/4</button><button data-qf="0.5">卖一半</button><button data-qf="1">全部卖出</button>`}
            </div>
          </div>
          <div id="calcBox"></div>
          <button class="btn btn-block ${S.side === 'buy' ? 'btn-buy' : 'btn-sell'}" id="submitBtn" style="margin-top:16px;padding:13px">
            ${S.side === 'buy' ? '立即买入' : '立即卖出'}
          </button>
          <div class="hint">
            可用资金 <b class="mono" style="color:var(--text)">¥${nf(acct.cash, 0)}</b>
            ${pos ? `<br>持有 ${pos.qty} 股 · 可卖 <b class="mono" style="color:var(--text)">${sellable}</b> 股<br>成本价 ${fmtPx(pos.cost, pos.kind)}` : '<br>当前无持仓'}
          </div>
        </div>

        <div class="card">
          <div class="card-title">下单前想清楚这 4 件事</div>
          <div style="line-height:2;font-size:13px;color:var(--text-2)">
            <p><b style="color:var(--gold)">1.</b> 为什么买？<span style="color:var(--muted)">能一句话说清楚理由吗？</span></p>
            <p><b style="color:var(--gold)">2.</b> 打算拿多久？<span style="color:var(--muted)">短线（几天）和长线（几年）的逻辑完全不同。</span></p>
            <p><b style="color:var(--gold)">3.</b> 亏到多少认错？<span style="color:var(--muted)">提前写好止损位，而不是跌了再想。</span></p>
            <p><b style="color:var(--gold)">4.</b> 这笔钱占账户几成？<span style="color:var(--muted)">单只标的建议不超过 20%–30%。</span></p>
          </div>
          <div class="hint" style="margin-top:6px">
            模拟盘的价值在于「按真实纪律执行」。如果在这里随便满仓梭哈，练出来的只是坏习惯。
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

function kindLabel(k) {
  return { stock: '股票', etf: 'ETF', fund: '场外基金', index: '指数' }[k] || k;
}
function fmtTime(q) {
  if (!q) return '--';
  if (q.kind === 'fund') return q.nav_date || '--';
  const t = (q.quote_time || '').replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, '$2-$3 $4:$5');
  return t || '--';
}

function bindTrade() {
  $$('[data-sel]').forEach(el => el.onclick = async () => {
    S.sel = el.dataset.sel;
    S.qty = '';
    try {
      S.selQuote = await API.get('/api/quote?symbol=' + encodeURIComponent(S.sel));
      $('#view').innerHTML = viewTrade();
      bindTrade();
      loadKline(S.sel, $('#tradeChart'));
    } catch (e) { toast(e.message, 'err'); }
  });

  $$('[data-side]').forEach(b => b.onclick = () => {
    S.side = b.dataset.side;
    S.qty = '';
    $('#view').innerHTML = viewTrade();
    bindTrade();
    loadKline(S.sel, $('#tradeChart'));
  });

  const qtyEl = $('#qtyInput');
  if (qtyEl) {
    qtyEl.oninput = () => { S.qty = qtyEl.value; updateCalc(); };
  }
  $$('[data-qf]').forEach(b => b.onclick = () => {
    const f = parseFloat(b.dataset.qf);
    const q = S.selQuote;
    if (!q) return;
    if (S.side === 'buy') {
      const budget = S.account.cash * f;
      const est = budget / q.price;
      S.qty = q.kind === 'fund'
        ? (est / (1 + RATE.fundBuy)).toFixed(2)
        : String(Math.max(1, Math.floor(est / (q.trade_unit || 100))) * (q.trade_unit || 100));
    } else {
      const pos = (S.account.positions || []).find(p => p.symbol === S.sel);
      const avail = pos ? pos.sellable_qty : 0;
      S.qty = q.kind === 'fund' ? (avail * f).toFixed(2) : String(Math.floor(avail * f / 100) * 100);
    }
    const inp = $('#qtyInput');
    if (inp) inp.value = S.qty;
    updateCalc();
  });

  updateCalc();

  $('#submitBtn').onclick = async () => {
    const qty = parseFloat(S.qty);
    if (!qty || qty <= 0) return toast('请先输入数量', 'err');
    try {
      S.account = await API.post('/api/trade', { symbol: S.sel, side: S.side, qty });
      S.qty = '';
      toast(`${S.side === 'buy' ? '买入' : '卖出'}成功，已按最新价成交`, 'ok');
      S.overview = null;
      render();
    } catch (e) {
      toast(e.message, 'err');
    }
  };
}

function updateCalc() {
  const box = $('#calcBox');
  if (!box) return;
  const q = S.selQuote;
  const qty = parseFloat(S.qty) || 0;
  if (!q || qty <= 0) {
    box.innerHTML = `<div class="hint" style="margin-top:0">输入数量后自动计算费用</div>`;
    return;
  }
  const pos = (S.account.positions || []).find(p => p.symbol === S.sel);
  const holdingDays = pos && pos.opened_at ? 30 : 999;
  const gross = q.price * qty;
  const fee = calcFee(q.kind, q.price, qty, S.side, holdingDays);
  const total = S.side === 'buy' ? gross + fee : gross - fee;
  box.innerHTML = `
    <div class="calc-row"><span class="k">成交价</span><span class="v mono">${fmtPx(q.price, q.kind)}</span></div>
    <div class="calc-row"><span class="k">成交金额</span><span class="v mono">¥${nf(gross, 2)}</span></div>
    <div class="calc-row"><span class="k">手续费估算</span><span class="v mono">¥${nf(fee, 2)}</span></div>
    <div class="calc-row calc-total">
      <span class="k">${S.side === 'buy' ? '预计支出' : '预计到账'}</span>
      <span class="v ${S.side === 'buy' ? 'up' : 'down'}">¥${nf(total, 2)}</span>
    </div>`;
}

async function loadKline(symbol, canvas) {
  if (!canvas) return;
  try {
    const d = await API.get(`/api/kline?symbol=${encodeURIComponent(symbol)}&days=120`);
    drawKline(canvas, d.rows);
  } catch (e) {
    canvas.style.display = 'none';
  }
}

/* ---------------- 持仓页 ---------------- */
function viewPositions() {
  const a = S.account;
  const ps = a.positions || [];
  const rows = ps.map(p => `
    <tr class="clickable" onclick="openSymbol('${p.symbol}')">
      <td><div class="nm-cell"><span class="n">${esc(p.name)}</span><span class="c">${kindLabel(p.kind)} · 成本 ${fmtPx(p.cost, p.kind)}</span></div></td>
      <td class="mono">${p.qty}</td>
      <td class="mono ${cls(p.today_pct)}">${fmtPx(p.price, p.kind)}</td>
      <td class="mono">¥${nf(p.market_value, 0)}</td>
      <td class="mono ${cls(p.pnl)}">${sgn(p.pnl)}${nf(p.pnl, 0)}</td>
      <td class="mono ${cls(p.pnl_pct)}">${sgn(p.pnl_pct)}${nf(p.pnl_pct, 2)}%</td>
      <td class="mono">${p.sellable_qty}</td>
    </tr>`).join('');

  const total = a.total_asset || 1;
  const cashPct = (a.cash / total * 100);
  const stockPct = ps.filter(p => p.kind !== 'fund').reduce((s, p) => s + p.market_value, 0) / total * 100;
  const fundPct = ps.filter(p => p.kind === 'fund').reduce((s, p) => s + p.market_value, 0) / total * 100;

  return `
  <div class="stat-strip" style="margin-bottom:16px">
    <div class="stat"><div class="k">总资产</div><div class="v mono">¥${nf(a.total_asset, 2)}</div></div>
    <div class="stat"><div class="k">可用现金</div><div class="v mono">¥${nf(a.cash, 2)}</div></div>
    <div class="stat"><div class="k">持仓市值</div><div class="v mono">¥${nf(a.market_value, 2)}</div></div>
    <div class="stat"><div class="k">累计盈亏</div><div class="v mono ${cls(a.profit)}">${sgn(a.profit)}${nf(a.profit, 2)}</div></div>
  </div>

  <div class="grid split-14 mb">
    <div class="card">
      <div class="card-title">账户净值曲线（每访问一次记录当日快照）</div>
      <canvas id="equityChart"></canvas>
      ${(!a.snapshots || a.snapshots.length < 2) ? '<div class="hint" style="margin-top:10px">曲线从开户当天开始记录，明天再来看就能看到变化。</div>' : ''}
    </div>
    <div class="card">
      <div class="card-title">资产配置</div>
      ${bar('现金', cashPct, '#7b8a9a')}
      ${bar('股票 / ETF', stockPct, '#f6465d')}
      ${bar('场外基金', fundPct, '#f0b90b')}
      <div style="font-size:11px;color:var(--muted);line-height:1.8;margin-top:12px">
        收益率 <b class="mono ${cls(a.profit)}">${sgn(a.profit_pct)}${nf(a.profit_pct, 2)}%</b>　
        持仓成本 <b class="mono">¥${nf(a.cost_value, 0)}</b>
      </div>
    </div>
  </div>

  <div class="card" style="margin-bottom:16px">
    <div class="card-title">持仓明细</div>
    <table class="tbl">
      <thead><tr><th>标的</th><th>数量</th><th>现价</th><th>市值</th><th>盈亏</th><th>收益率</th><th>可卖</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="empty">还没有持仓。<br>去「交易」页用虚拟资金买入第一只股票或 ETF 吧。</td></tr>'}</tbody>
    </table>
  </div>

  <div class="card">
    <div class="card-title">训练成就</div>
    ${achievements(a).map(x => `
      <div class="achv ${x.on ? 'on' : 'off'}">
        <div class="ic">${x.on ? '★' : '☆'}</div>
        <div><div class="t">${x.t}</div><div class="d">${x.d}</div></div>
      </div>`).join('')}
  </div>`;
}

function bar(label, pct, color) {
  return `<div style="margin-bottom:12px">
    <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:5px">
      <span>${label}</span><span class="mono" style="color:var(--text-2)">${nf(pct, 1)}%</span>
    </div>
    <div style="height:7px;background:var(--bg);border-radius:4px;overflow:hidden">
      <div style="height:100%;width:${Math.min(100, pct)}%;background:${color};border-radius:4px"></div>
    </div>
  </div>`;
}

function achievements(a) {
  const n = (a.trades || []).length;
  const buys = (a.trades || []).filter(t => t.side === 'buy').length;
  const feeSum = (a.trades || []).reduce((s, t) => s + (t.fee || 0), 0);
  return [
    { t: '第一笔交易', d: '完成首次买入', on: buys > 0 },
    { t: '不要把鸡蛋放一个篮子', d: '同时持有 3 只以上标的', on: (a.positions || []).length >= 3 },
    { t: '仓位管理入门', d: '现金比例保持在 20% 以上', on: (a.cash / a.total_asset) >= 0.2 },
    { t: '成本意识', d: '累计手续费超过 100 元，感受摩擦成本', on: feeSum > 100 },
    { t: '交易老手', d: '完成 10 笔以上交易', on: n >= 10 },
    { t: '开始盈利', d: '累计收益率转正', on: a.profit > 0 && buys > 0 }
  ];
}

function bindPositions() {
  const c = $('#equityChart');
  if (c) drawEquity(c, S.account.snapshots, S.account.init_cash);
}

/* ---------------- 学习页 ---------------- */
function viewLearn() {
  const lessons = LESSONS.map((l, i) => `
    <div class="lesson ${S.lessonOpen === i ? 'open' : ''}" data-lesson="${i}">
      <div class="lesson-head">
        <div class="lesson-num">${String(i + 1).padStart(2, '0')}</div>
        <div>
          <div class="lesson-title">${l.t}</div>
          <div class="lesson-sub">${l.s}</div>
        </div>
        <div class="lesson-arrow">›</div>
      </div>
      <div class="lesson-body">${l.b}</div>
    </div>`).join('');

  const kw = S.dictQ.trim();
  const dict = DICT.filter(([t, d]) => !kw || t.includes(kw) || d.includes(kw));
  const dictHtml = dict.map(([t, d]) => `
    <div class="dict-item"><div class="dict-term">${t}</div><div class="dict-def">${d}</div></div>`
  ).join('') || '<div class="empty">没有匹配的术语</div>';

  const quizHtml = QUIZ.map((z, i) => {
    const picked = S.quiz[i];
    return `<div style="padding:14px 0;border-bottom:1px solid var(--border-soft)">
      <div style="font-weight:600;margin-bottom:10px">${i + 1}. ${z.q}</div>
      ${z.o.map((o, j) => {
        const sel = picked === j;
        const right = S.quizDone && j === z.a;
        const wrong = S.quizDone && sel && j !== z.a;
        return `<div class="list-row" data-quiz="${i}" data-opt="${j}"
          style="border:1px solid ${right ? 'var(--down)' : wrong ? 'var(--up)' : sel ? 'var(--border)' : 'transparent'};
          background:${right ? 'rgba(46,189,133,.08)' : wrong ? 'rgba(246,70,93,.08)' : 'transparent'}">
          <span style="font-size:13px">${String.fromCharCode(65 + j)}. ${o}</span>
        </div>`;
      }).join('')}
      ${S.quizDone ? `<div style="font-size:12px;color:var(--text-2);margin-top:8px;line-height:1.7">${z.e}</div>` : ''}
    </div>`;
  }).join('');

  return `
  <div class="grid split-13 mb">
    <div>
      <div class="card" style="margin-bottom:14px">
        <div class="card-title">新手学习路径 · 8 节课</div>
        ${lessons}
      </div>
    </div>
    <div style="position:sticky;top:76px;align-self:start">
      <div class="card" style="max-height:calc(100vh - 100px);overflow-y:auto">
        <div class="card-title">术语词典</div>
        <input id="dictInput" placeholder="搜索术语…" value="${esc(S.dictQ)}"
               style="width:100%;padding:9px 12px;background:var(--bg);border:1px solid var(--border);border-radius:9px;color:var(--text);outline:none;margin-bottom:8px">
        ${dictHtml}
      </div>
    </div>
  </div>

  <div class="card">
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">
      <div class="card-title" style="margin:0">随堂小测 · 8 题</div>
      <div>
        ${S.quizDone
          ? `<button class="btn btn-sm btn-ghost" id="quizReset">重做一遍</button>`
          : `<button class="btn btn-sm" id="quizSubmit">提交答案</button>`}
      </div>
    </div>
    ${S.quizDone ? (() => {
      const right = QUIZ.reduce((s, z, i) => s + (S.quiz[i] === z.a ? 1 : 0), 0);
      return `<div style="margin:14px 0;padding:12px 16px;border-radius:10px;background:var(--panel-2)">
        答对 <b class="up" style="font-size:18px">${right}</b> / ${QUIZ.length} 题${right === QUIZ.length ? '，满分！可以去开模拟盘了。' : '，看看下面的解析再试一次。'}
      </div>`;
    })() : ''}
    <div class="grid split">
      ${quizHtml}
    </div>
  </div>`;
}

function bindLearn() {
  $$('[data-lesson]').forEach(el => el.querySelector('.lesson-head').onclick = () => {
    S.lessonOpen = S.lessonOpen === +el.dataset.lesson ? -1 : +el.dataset.lesson;
    $('#view').innerHTML = viewLearn();
    bindLearn();
  });
  const di = $('#dictInput');
  if (di) di.oninput = () => {
    S.dictQ = di.value;
    const pos = di.selectionStart;
    $('#view').innerHTML = viewLearn();
    bindLearn();
    const n = $('#dictInput');
    n.focus(); n.setSelectionRange(pos, pos);
  };
  $$('[data-quiz]').forEach(el => el.onclick = () => {
    if (S.quizDone) return;
    S.quiz[el.dataset.quiz] = +el.dataset.opt;
    $('#view').innerHTML = viewLearn();
    bindLearn();
  });
  const sub = $('#quizSubmit');
  if (sub) sub.onclick = () => {
    if (Object.keys(S.quiz).length < QUIZ.length) return toast('还有题目没答完', 'err');
    S.quizDone = true;
    $('#view').innerHTML = viewLearn();
    bindLearn();
  };
  const rs = $('#quizReset');
  if (rs) rs.onclick = () => {
    S.quiz = {}; S.quizDone = false;
    $('#view').innerHTML = viewLearn();
    bindLearn();
  };
}

/* ---------------- 记录页 ---------------- */
function viewHistory() {
  const a = S.account;
  const ts = a.trades || [];
  const feeSum = ts.reduce((s, t) => s + (t.fee || 0), 0);
  const realized = ts.reduce((s, t) => s + (t.realized || 0), 0);
  const sells = ts.filter(t => t.side === 'sell');
  const win = sells.filter(t => t.realized > 0).length;

  const rows = ts.map(t => `
    <tr>
      <td><div class="nm-cell"><span class="n">${esc(t.name)}</span><span class="c">${esc(t.ts)}</span></div></td>
      <td><span class="tag" style="color:${t.side === 'buy' ? 'var(--up)' : 'var(--down)'}">${t.side === 'buy' ? '买入' : '卖出'}</span></td>
      <td class="mono">${fmtPx(t.price, t.kind)}</td>
      <td class="mono">${t.qty}</td>
      <td class="mono">¥${nf(t.gross, 2)}</td>
      <td class="mono" style="color:var(--muted)">¥${nf(t.fee, 2)}</td>
      <td class="mono ${cls(t.realized)}">${t.side === 'sell' ? sgn(t.realized) + nf(t.realized, 2) : '--'}</td>
    </tr>`).join('');

  return `
  <div class="stat-strip" style="margin-bottom:16px">
    <div class="stat"><div class="k">交易笔数</div><div class="v mono">${ts.length}</div></div>
    <div class="stat"><div class="k">累计手续费</div><div class="v mono">¥${nf(feeSum, 2)}</div></div>
    <div class="stat"><div class="k">已实现盈亏</div><div class="v mono ${cls(realized)}">${sgn(realized)}${nf(realized, 2)}</div></div>
    <div class="stat"><div class="k">卖出胜率</div><div class="v mono">${sells.length ? nf(win / sells.length * 100, 0) + '%' : '--'}</div></div>
  </div>

  <div class="card" style="margin-bottom:16px">
    <div class="card-title">成交流水</div>
    <table class="tbl">
      <thead><tr><th>标的 / 时间</th><th>方向</th><th>成交价</th><th>数量</th><th>金额</th><th>费用</th><th>实现盈亏</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="empty">还没有交易记录</td></tr>'}</tbody>
    </table>
  </div>

  <div class="card">
    <div class="card-title">风险提示</div>
    <div class="risk-note">
      本应用是<b>模拟交易训练工具</b>，所有资金都是虚拟的，行情数据来自公开接口，可能存在延迟或缺失。
      模拟盘无法复现真实交易中的滑点、流动性冲击与情绪压力，<b>模拟盈利不代表真实投资能盈利</b>。
      内容仅用于投资者教育，不构成任何投资建议。真实投资请使用闲钱，并自行承担风险。
    </div>
    <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
      <button class="btn btn-sm btn-ghost" id="btnReset">清空账户，重新开始（100 万）</button>
    </div>
  </div>`;
}

/* ---------------- 详情弹窗 ---------------- */
async function openSymbol(symbol) {
  const root = $('#modalRoot');
  root.innerHTML = `<div class="modal-mask"><div class="modal"><div class="modal-body"><div class="empty">加载中…</div></div></div></div>`;
  root.querySelector('.modal-mask').onclick = e => { if (e.target.classList.contains('modal-mask')) closeModal(); };
  try {
    const [q, k] = await Promise.all([
      API.get('/api/quote?symbol=' + encodeURIComponent(symbol)),
      API.get(`/api/kline?symbol=${encodeURIComponent(symbol)}&days=120`)
    ]);
    const inWatch = (S.overview?.watchlist || []).some(x => x.symbol === symbol);
    root.innerHTML = `
    <div class="modal-mask">
      <div class="modal">
        <div class="modal-head">
          <div style="display:flex;align-items:center;gap:10px">
            <span style="font-size:17px;font-weight:700">${esc(q.name)}</span>
            <span class="tag">${esc(q.code)}</span>
            <span class="tag">${kindLabel(q.kind)}</span>
          </div>
          <button class="x" onclick="closeModal()">×</button>
        </div>
        <div class="modal-body">
          <div class="hero" style="margin-bottom:16px">
            <div>
              <div class="big-price mono ${cls(q.chg_pct)}">${fmtPx(q.price, q.kind)}</div>
              <div class="chg-line ${cls(q.chg_pct)}">${sgn(q.chg)}${nf(q.chg, 3)}　${sgn(q.chg_pct)}${nf(q.chg_pct, 2)}%</div>
            </div>
            <div class="meta">
              <div><div class="m">今开</div><div class="v mono">${fmtPx(q.open, q.kind)}</div></div>
              <div><div class="m">最高</div><div class="v mono up">${fmtPx(q.high, q.kind)}</div></div>
              <div><div class="m">最低</div><div class="v mono down">${fmtPx(q.low, q.kind)}</div></div>
              <div><div class="m">昨收</div><div class="v mono">${fmtPx(q.prev_close, q.kind)}</div></div>
              <div><div class="m">成交额</div><div class="v mono">${fmtBig(q.amount)}</div></div>
              <div><div class="m">换手率</div><div class="v mono">${q.turnover ? nf(q.turnover, 2) + '%' : '--'}</div></div>
              <div><div class="m">市盈率</div><div class="v mono">${q.pe ? nf(q.pe, 2) : '--'}</div></div>
              <div><div class="m">总市值</div><div class="v mono">${fmtBig((q.mcap || 0) * 1e8)}</div></div>
              <div><div class="m">${q.kind === 'fund' ? '净值日期' : '更新'}</div><div class="v mono">${fmtTime(q)}</div></div>
            </div>
          </div>
          <canvas id="modalChart"></canvas>
          <div style="display:flex;gap:10px;margin-top:18px;flex-wrap:wrap">
            <button class="btn btn-buy" onclick="closeModal();gotoTrade('${q.symbol}')">去交易</button>
            <button class="btn" id="modalWatch">${inWatch ? '从自选移除' : '加入自选'}</button>
            ${q.kind === 'index' ? '<span style="font-size:12px;color:var(--muted);align-self:center">指数不能直接交易，可以买对应的 ETF</span>' : ''}
          </div>
        </div>
      </div>
    </div>`;
    root.querySelector('.modal-mask').onclick = e => { if (e.target.classList.contains('modal-mask')) closeModal(); };
    const c = $('#modalChart');
    if (c) drawKline(c, k.rows);
    $('#modalWatch').onclick = async () => {
      try {
        if (inWatch) {
          await API.del('/api/watchlist/' + symbol);
          toast('已从自选移除', 'ok');
        } else {
          await API.post('/api/watchlist', { symbol, name: q.name, kind: q.kind });
          toast('已加入自选', 'ok');
        }
        S.overview = null;
        closeModal();
        render();
      } catch (e) { toast(e.message, 'err'); }
    };
  } catch (e) {
    root.innerHTML = `<div class="modal-mask"><div class="modal"><div class="modal-body"><div class="empty">${esc(e.message)}<br><button class="btn" style="margin-top:12px" onclick="closeModal()">关闭</button></div></div></div></div>`;
  }
}

function closeModal() { $('#modalRoot').innerHTML = ''; }

async function gotoTrade(symbol) {
  S.sel = symbol;
  S.qty = '';
  S.side = 'buy';
  S.selQuote = null;
  nav('trade');
}

/* ---------------- 搜索 ---------------- */
function bindSearch() {
  const input = $('#searchInput');
  const box = $('#searchResult');
  let timer = null;
  input.oninput = () => {
    clearTimeout(timer);
    const kw = input.value.trim();
    if (!kw) { box.style.display = 'none'; return; }
    timer = setTimeout(async () => {
      try {
        const list = await API.get('/api/search?q=' + encodeURIComponent(kw));
        if (!list.length) {
          box.innerHTML = `<div class="sr-item" style="cursor:default;color:var(--muted)">没找到「${esc(kw)}」，试试代码或拼音首字母</div>`;
        } else {
          box.innerHTML = list.map(it => `
            <div class="sr-item" data-symbol="${it.symbol}">
              <div>
                <div class="nm">${esc(it.name)} <span class="tag">${kindLabel(it.kind)}</span></div>
                <div class="cd">${esc(it.code)}</div>
              </div>
              <div class="add">查看 →</div>
            </div>`).join('');
        }
        box.style.display = 'block';
        $$('.sr-item[data-symbol]', box).forEach(el => el.onclick = () => {
          box.style.display = 'none';
          input.value = '';
          openSymbol(el.dataset.symbol);
        });
      } catch (e) { box.style.display = 'none'; }
    }, 300);
  };
  document.addEventListener('click', e => {
    if (!e.target.closest('.search-box')) box.style.display = 'none';
  });
}

/* ---------------- 定时刷新 ---------------- */
async function tick() {
  try {
    if (S.view === 'market') {
      S.overview = await API.get('/api/overview');
      $('#view').innerHTML = viewMarket();
      bindMarket();
    } else if (S.view === 'positions') {
      S.account = await API.get('/api/account');
      $('#view').innerHTML = viewPositions();
      bindPositions();
      updateSide();
    } else if (S.view === 'trade') {
      const q = await API.get('/api/quote?symbol=' + encodeURIComponent(S.sel));
      S.selQuote = q;
      S.account = await API.get('/api/account');
      const priceEl = $('.hero .big-price');
      if (priceEl) priceEl.textContent = fmtPx(q.price, q.kind);
      updateCalc();
      updateSide();
    } else {
      S.account = await API.get('/api/account');
      updateSide();
    }
  } catch (e) { /* 静默失败 */ }
}

/* ---------------- 启动 ---------------- */
async function boot() {
  bindSearch();
  $$('.nav-item').forEach(b => b.onclick = () => nav(b.dataset.nav));
  S.view = 'market';
  try {
    const status = await API.get('/api/health');
    const st = await API.get('/api/overview');
    S.overview = st;
    S.account = await API.get('/api/account');
    updateStatus(st.status);
    render();
    if (!localStorage.getItem('pt_seen')) {
      localStorage.setItem('pt_seen', '1');
      setTimeout(() => toast('第一次来？先去「学习」看 8 节入门课，再回来用 100 万虚拟资金练手。'), 900);
    }
  } catch (e) {
    $('#view').innerHTML = `<div class="card"><div class="empty">服务启动中，稍等几秒刷新页面<br>${esc(e.message)}</div></div>`;
  }
  S.tickTimer = setInterval(tick, 15000);
  setInterval(async () => {
    try { updateStatus((await API.get('/api/overview')).status); } catch (e) { }
  }, 30000);
}

function updateStatus(s) {
  if (!s) return;
  $('#statusText').textContent = `${s.label} · ${s.phase}`;
  $('#statusDot').className = 'dot ' + (s.open ? 'live' : '');
}

$('#btnReset') && null;

document.addEventListener('click', async e => {
  if (e.target.id !== 'btnReset') return;
  if (!confirm('确定要清空账户、回到 100 万初始资金吗？所有持仓和交易记录都会被删除。')) return;
  try {
    await API.post('/api/reset');
    S.account = await API.get('/api/account');
    S.overview = null;
    toast('账户已重置', 'ok');
    render();
  } catch (err) { toast(err.message, 'err'); }
});

document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

boot();
