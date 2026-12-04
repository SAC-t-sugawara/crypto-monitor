/* =====================================================================
   WHALE WATCH — BTC オンチェーン＆クジラ監視コンソール
   ・data/latest.json / data/history.json を読み込んで描画
   ・価格だけはブラウザから直接API取得（Pagesは静的ホスティングのため）
   ===================================================================== */
'use strict';

const DATA = { latest: null, history: [] };
const LIVE = { prices: null, pricesOk: false };

/* ------------------------------------------------------------ ユーティリティ */
const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const fmt = {
  int(v, d = 0) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    return Number(v).toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d });
  },
  sign(v, d = 2) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    return (v > 0 ? '+' : '') + Number(v).toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d });
  },
  pct(v, d = 2) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    return `${v > 0 ? '+' : ''}${Number(v).toFixed(d)}%`;
  },
  usd(v) {
    if (v === null || v === undefined) return '—';
    return '$' + Math.round(v).toLocaleString('en-US');
  },
  jpy(v) {
    if (v === null || v === undefined) return '—';
    return '¥' + Math.round(v).toLocaleString('ja-JP');
  },
  btc(v, d = 2) {
    if (v === null || v === undefined) return '—';
    return Number(v).toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d });
  },
};

const toneColor = (tone) => (tone === 'bullish' ? 'var(--bull)' : tone === 'bearish' ? 'var(--bear)' : 'var(--warn)');

/* ------------------------------------------------------------ データ取得 */
async function loadJSON(path, fallback) {
  // プレビュー（file:// で開く単一HTML）では埋め込みデータを使う
  if (window.__INLINE_DATA__) {
    const key = path.replace(/^data\//, '');
    return window.__INLINE_DATA__[key] ?? fallback;
  }
  try {
    const res = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn(`[load] ${path}:`, err.message);
    return fallback;
  }
}

function showBanner(text) {
  const el = $('banner');
  $('banner-text').textContent = text;
  el.classList.add('show');
}

/* ------------------------------------------------------------ ライブ価格 */
async function fetchLivePrices() {
  // 1) CoinGecko
  try {
    const url = 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana&vs_currencies=usd,jpy&include_24hr_change=true';
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    LIVE.prices = {
      source: 'CoinGecko',
      btc_usd: d.bitcoin?.usd,
      btc_jpy: d.bitcoin?.jpy,
      btc_chg: d.bitcoin?.usd_24h_change,
      eth_usd: d.ethereum?.usd,
      eth_chg: d.ethereum?.usd_24h_change,
      sol_usd: d.solana?.usd,
      sol_chg: d.solana?.usd_24h_change,
    };
    LIVE.pricesOk = true;
    return LIVE.prices;
  } catch (e) {
    console.warn('[prices] CoinGecko failed:', e.message);
  }
  // 2) Binance
  try {
    const syms = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
    const res = await fetch(`https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(syms))}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const arr = await res.json();
    const map = Object.fromEntries(arr.map((x) => [x.symbol, x]));
    LIVE.prices = {
      source: 'Binance',
      btc_usd: +map.BTCUSDT.lastPrice,
      btc_chg: +map.BTCUSDT.priceChangePercent,
      eth_usd: +map.ETHUSDT.lastPrice,
      eth_chg: +map.ETHUSDT.priceChangePercent,
      sol_usd: +map.SOLUSDT.lastPrice,
      sol_chg: +map.SOLUSDT.priceChangePercent,
    };
    LIVE.pricesOk = true;
    if (DATA.latest?.btc_jpy && DATA.latest?.btc_usd) {
      const rate = DATA.latest.btc_jpy / DATA.latest.btc_usd;
      LIVE.prices.btc_jpy = LIVE.prices.btc_usd * rate;
    }
    return LIVE.prices;
  } catch (e) {
    console.warn('[prices] Binance failed:', e.message);
  }
  return null;
}

/* ------------------------------------------------------------ ティッカー */
function renderTicker() {
  const p = LIVE.prices || {};
  const snap = DATA.latest || {};
  const btcUsd = p.btc_usd ?? snap.btc_usd;
  const btcJpy = p.btc_jpy ?? snap.btc_jpy;
  const btcChg = p.btc_chg ?? snap.btc_change_24h;
  const eth = p.eth_usd ?? snap.eth_usd;
  const sol = p.sol_usd ?? snap.sol_usd;
  const ethChg = p.eth_chg ?? null;
  const solChg = p.sol_chg ?? null;

  const items = [
    { sym: 'BTC / USD', px: fmt.usd(btcUsd), chg: btcChg, sub: btcJpy ? fmt.jpy(btcJpy) : '' },
    { sym: 'BTC / JPY', px: fmt.jpy(btcJpy), chg: btcChg, sub: btcUsd ? fmt.usd(btcUsd) : '' },
    { sym: 'ETH / USD', px: fmt.usd(eth), chg: ethChg, sub: '' },
    { sym: 'SOL / USD', px: fmt.usd(sol), chg: solChg, sub: '' },
    {
      sym: '手数料',
      px: `${snap.fastest_fee ?? '—'}<span style="font-size:9px;color:var(--muted-2);font-weight:500"> sat/vB</span>`,
      chg: null,
      sub: '最速',
      raw: true,
    },
    {
      sym: 'センチメント',
      px: `${snap.sentiment_score ?? '—'}<span style="font-size:9px;color:var(--muted-2);font-weight:500"> / 100</span>`,
      chg: null,
      sub: 'クジラ需給',
      raw: true,
    },
  ];

  $('ticker').innerHTML = items
    .map((it) => {
      const chgClass = it.chg == null ? '' : it.chg >= 0 ? 'up' : 'down';
      const chgTxt = it.chg == null ? (it.sub || '') : fmt.pct(it.chg);
      return `<div class="tick ${it.sym.startsWith('BTC') && LIVE.pricesOk ? 'live' : ''}" title="${it.sub}">
        <div class="sym"><i class="dot"></i>${it.sym}</div>
        <div class="px num">${it.raw ? it.px : `${it.px}`}</div>
        <div class="chg num ${chgClass}">${chgTxt}</div>
      </div>`;
    })
    .join('');

  const priceEl = $('snapshot-price');
  if (priceEl) {
    priceEl.textContent = fmt.pct(btcChg);
    priceEl.className = `num ${btcChg > 0 ? 'up' : btcChg < 0 ? 'down' : 'flat'}`;
  }
}

/* ------------------------------------------------------------ 判定・ゲージ */
function renderSnapshot(latest) {
  const a = latest.analysis || {};
  const score = latest.sentiment_score ?? 0;
  const tone = a.verdict_tone || 'neutral';
  const snapshot = $('snapshot');
  snapshot.className = `card snapshot tone-${tone}`;
  $('snapshot-score').textContent = score;
  $('snapshot-label').textContent = a.verdict_label || 'データ未取得';
  $('snapshot-headline').textContent = a.headline || '分析データがありません。';
  $('snapshot-tip').textContent = a.action_tip || '次回更新をお待ちください。';

  const impact = a.bullish_btc_impact;
  const flow = $('snapshot-flow');
  flow.textContent = impact == null ? '—' : `${fmt.sign(impact, 0)} BTC`;
  flow.className = `num ${impact > 0 ? 'up' : impact < 0 ? 'down' : 'flat'}`;

  const fee = latest.fastest_fee;
  const feeEl = $('snapshot-fee');
  feeEl.textContent = fee == null ? '—' : `${fee} sat/vB`;
  feeEl.className = `num ${fee <= 10 ? 'up' : fee >= 40 ? 'down' : 'flat'}`;
}

function renderVerdict(latest) {
  const a = latest.analysis || {};
  const score = latest.sentiment_score ?? 0;
  const card = $('verdict-card');
  card.className = `card verdict tone-${a.verdict_tone || 'neutral'}`;

  $('score').textContent = score;

  // ゲージ（半円・長さ 258）
  const LEN = 258;
  const arc = $('gauge-arc');
  arc.style.strokeDashoffset = String(LEN - (LEN * clamp(score, 0, 100)) / 100);

  const t = clamp(score, 0, 100) / 100;
  const angle = Math.PI * t;
  const cx = 100 - 82 * Math.cos(angle);
  const cy = 116 - 82 * Math.sin(angle);
  const knob = $('gauge-knob');
  knob.setAttribute('cx', cx.toFixed(1));
  knob.setAttribute('cy', cy.toFixed(1));
  knob.setAttribute('fill', score >= 65 ? 'var(--bull)' : score <= 35 ? 'var(--bear)' : 'var(--warn)');

  // 目盛り
  const ticks = $('gauge-ticks');
  if (!ticks.childNodes.length) {
    let g = '';
    for (let i = 0; i <= 10; i += 1) {
      const ang = Math.PI * (1 - i / 10);
      const x1 = 100 - 70 * Math.cos(ang);
      const y1 = 116 - 70 * Math.sin(ang);
      const x2 = 100 - 64 * Math.cos(ang);
      const y2 = 116 - 64 * Math.sin(ang);
      g += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
    }
    ticks.innerHTML = g;
  }

  const delta = a.score_delta;
  const deltaEl = $('score-delta');
  if (delta == null) {
    deltaEl.innerHTML = `<span style="color:var(--muted-2)">前日比 —</span>`;
  } else {
    const cls = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
    deltaEl.innerHTML = `前日比 <b class="${cls} num">${delta > 0 ? '+' : ''}${delta}</b>`;
  }

  $('verdict-date').textContent = latest.date || '—';
  $('verdict-label').textContent = a.verdict_label || 'ステータス未取得';
  $('headline').textContent = a.headline || '分析データがありません。';

  const tip = $('tip');
  tip.className = `tip ${a.action_tip_tone || ''}`;
  $('tip-text').innerHTML = a.action_tip || '—';

  $('part-whale').innerHTML = `${fmt.sign(a.bullish_btc_impact, 1)} <span style="font-size:9.5px;color:var(--muted-2)">BTC</span>`;
  $('part-whale').style.color = (a.bullish_btc_impact || 0) > 0 ? 'var(--bull)' : (a.bullish_btc_impact || 0) < 0 ? 'var(--bear)' : 'var(--text)';

  const mom = a.price_momentum_7d;
  $('part-mom').textContent = mom == null ? '—' : fmt.pct(mom);
  $('part-mom').style.color = mom == null ? 'var(--text)' : mom > 0 ? 'var(--bull)' : 'var(--bear)';
}

/* ------------------------------------------------------------ KPI */
function sparkline(canvas, values, color) {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 120;
  const h = 20;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const pts = values.filter((v) => v !== null && v !== undefined && !Number.isNaN(v));
  if (pts.length < 2) {
    ctx.strokeStyle = 'rgba(255,255,255,.12)';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    return;
  }
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const pad = 2;
  const coords = pts.map((v, i) => [
    (i / (pts.length - 1)) * w,
    h - pad - ((v - min) / span) * (h - pad * 2),
  ]);

  // 塗り
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, color.replace('rgb', 'rgba').replace(')', ',.32)'));
  grad.addColorStop(1, color.replace('rgb', 'rgba').replace(')', ',0)'));
  ctx.beginPath();
  ctx.moveTo(coords[0][0], h);
  coords.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.lineTo(coords[coords.length - 1][0], h);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  coords.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  ctx.lineJoin = 'round';
  ctx.stroke();

  const [lx, ly] = coords[coords.length - 1];
  ctx.beginPath();
  ctx.arc(lx, ly, 1.8, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function renderKPIs(latest, history) {
  const fee = latest.fastest_fee;
  const eco = latest.economy_fee;
  const mempool = latest.mempool_vsize_mb;
  const diff = latest.difficulty_change_est;

  $('kpi-fast').innerHTML = `${fee ?? '—'}<small>sat/vB</small>`;
  $('kpi-eco').innerHTML = `${eco ?? '—'}<small>sat/vB</small>`;
  $('kpi-mempool').innerHTML = `${fmt.int(mempool, 1)}<small>MB</small>`;
  $('kpi-diff').innerHTML = `${diff == null ? '—' : fmt.sign(diff, 2)}<small>%</small>`;

  const fastTag = $('kpi-fast-tag');
  if (fee != null && fee <= 10) { fastTag.textContent = '割安'; fastTag.className = 'kpi-tag tag-bull'; }
  else if (fee != null && fee >= 40) { fastTag.textContent = '混雑'; fastTag.className = 'kpi-tag tag-bear'; }
  else { fastTag.textContent = '平常'; fastTag.className = 'kpi-tag tag-neutral'; }

  $('kpi-mempool-tx').textContent = latest.mempool_tx_count ? `${fmt.int(latest.mempool_tx_count)} TX` : '—';
  const mt = $('kpi-mempool-tag');
  if (mempool != null && mempool <= 5) { mt.textContent = '空いている'; mt.className = 'kpi-tag tag-bull'; }
  else if (mempool != null && mempool >= 40) { mt.textContent = '滞留'; mt.className = 'kpi-tag tag-bear'; }
  else { mt.textContent = '通常'; mt.className = 'kpi-tag tag-neutral'; }

  $('kpi-diff-date').textContent = latest.difficulty_retarget_at ? `${latest.difficulty_retarget_at} 頃` : '—';
  const dt = $('kpi-diff-tag');
  if (dt && diff != null) {
    dt.className = `kpi-tag ${diff >= 0 ? 'tag-bull' : 'tag-bear'}`;
    dt.textContent = diff >= 0 ? '難易度上昇' : '難易度低下';
  }

  const h = history.slice(-30);
  sparkline($('spark-fast'), h.map((d) => d.fastest_fee), 'rgb(91,140,255)');
  sparkline($('spark-eco'), h.map((d) => d.economy_fee), 'rgb(141,154,174)');
  sparkline($('spark-mempool'), h.map((d) => d.mempool_vsize_mb), 'rgb(246,196,83)');
  sparkline($('spark-diff'), h.map((d) => d.difficulty_change_est), 'rgb(34,211,166)');
}

/* ------------------------------------------------------------ チャート */
const MODES = {
  impact: {
    label: 'クジラ需給インパクト',
    unit: 'BTC',
    note: 'プラス＝市場からの吸収（強気寄り）／マイナス＝売り圧力（弱気寄り）。累積ではなく日次の純インパクトです。',
    build: (rows) => [
      {
        label: '需給インパクト (BTC)',
        data: rows.map((d) => d.bullish_btc_impact ?? 0),
        type: 'bar',
        backgroundColor: rows.map((d) => ((d.bullish_btc_impact ?? 0) >= 0 ? 'rgba(34,211,166,.55)' : 'rgba(255,94,120,.55)')),
        borderColor: rows.map((d) => ((d.bullish_btc_impact ?? 0) >= 0 ? '#22d3a6' : '#ff5e78')),
        borderWidth: 1,
        borderRadius: 3,
        yAxisID: 'y',
      },
      {
        label: 'センチメントスコア',
        data: rows.map((d) => d.sentiment_score ?? null),
        type: 'line',
        borderColor: 'rgba(246,196,83,.9)',
        backgroundColor: 'rgba(246,196,83,.08)',
        tension: 0.35,
        pointRadius: 0,
        borderWidth: 2,
        yAxisID: 'y1',
      },
    ],
    scales: { y1: { position: 'right', min: 0, max: 100 } },
  },
  fee: {
    label: '推奨手数料',
    unit: 'sat/vB',
    note: '速い／標準／エコノミーの3本。急騰時は送金を後ろ倒しにする判断材料になります。',
    build: (rows) => [
      line('最速 (sat/vB)', rows.map((d) => d.fastest_fee), '#5b8cff', 'rgba(91,140,255,.14)'),
      line('標準 (sat/vB)', rows.map((d) => d.hour_fee ?? d.half_hour_fee), '#22d3a6', null, 1.4),
      line('エコノミー (sat/vB)', rows.map((d) => d.economy_fee), 'rgba(141,154,174,.85)', null, 1.4, [4, 3]),
    ],
  },
  mempool: {
    label: 'メンプール滞留量',
    unit: 'MB',
    note: '未確認トランザクションの総容量。山になっている期間は手数料が上がりやすい状態です。',
    build: (rows) => [
      {
        label: 'メンプール (MB)',
        data: rows.map((d) => d.mempool_vsize_mb),
        type: 'line',
        borderColor: '#f6c453',
        backgroundColor: 'rgba(246,196,83,.16)',
        fill: true,
        tension: 0.3,
        pointRadius: 0,
        borderWidth: 2,
      },
      line('平均手数料 (sat/vB)', rows.map((d) => d.fastest_fee), 'rgba(91,140,255,.8)', null, 1.4, [4, 3], 'y1'),
    ],
    scales: { y1: { position: 'right' } },
  },
  score: {
    label: 'センチメントスコア推移',
    unit: 'score',
    note: 'クジラ需給と価格モメンタムを合成した0〜100のスコア。65以上＝強気、35以下＝警戒。',
    build: (rows) => [
      {
        label: 'スコア',
        data: rows.map((d) => d.sentiment_score),
        type: 'line',
        borderColor: '#22d3a6',
        backgroundColor: (ctx) => {
          const { chart } = ctx;
          const { ctx: c, chartArea } = chart;
          if (!chartArea) return 'rgba(34,211,166,.12)';
          const g = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
          g.addColorStop(0, 'rgba(34,211,166,.34)');
          g.addColorStop(1, 'rgba(34,211,166,0)');
          return g;
        },
        fill: true,
        tension: 0.35,
        pointRadius: 0,
        borderWidth: 2.2,
      },
    ],
    scales: { y: { min: 0, max: 100 } },
    thresholds: [65, 35],
  },
};

function line(label, data, color, fill, width = 2, dash = [], axis = 'y') {
  return {
    label,
    data,
    type: 'line',
    borderColor: color,
    backgroundColor: fill || 'transparent',
    fill: !!fill,
    tension: 0.3,
    pointRadius: 0,
    borderWidth: width,
    borderDash: dash,
    yAxisID: axis,
  };
}

let chart = null;
let mode = 'impact';
let rangeDays = 90;
let visualView = 'map';

const gridStyle = { color: 'rgba(255,255,255,.055)', drawTicks: false };
const tickStyle = { color: '#7e8ba0', font: { size: 10, family: 'system-ui' }, padding: 6 };

let chartRetry = 0;
function renderChartFallback(rows) {
  const fallback = $('chart-fallback');
  const canvas = $('chart');
  const values = rows
    .map((d) => {
      if (mode === 'impact') return d.bullish_btc_impact;
      if (mode === 'fee') return d.fastest_fee;
      if (mode === 'mempool') return d.mempool_vsize_mb;
      return d.sentiment_score;
    })
    .filter((value) => value != null && !Number.isNaN(value));

  if (!values.length) return;
  const width = 1000;
  const height = 220;
  const pad = 12;
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (mode === 'impact') {
    min = Math.min(min, 0);
    max = Math.max(max, 0);
  }
  if (mode === 'score') {
    min = 0;
    max = 100;
  }
  const span = max - min || 1;
  const points = values.map((value, index) => ({
    x: pad + (index / Math.max(1, values.length - 1)) * (width - pad * 2),
    y: pad + (1 - (value - min) / span) * (height - pad * 2),
  }));
  const pointList = points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
  const areaPoints = `${points[0].x},${height} ${pointList} ${points[points.length - 1].x},${height}`;
  const last = values[values.length - 1];
  const unit = MODES[mode].unit;
  const color = mode === 'fee' ? '#5b8cff' : mode === 'mempool' ? '#f6c453' : '#22d3a6';
  const zeroY = pad + (1 - (0 - min) / span) * (height - pad * 2);
  const grids = [0.25, 0.5, 0.75]
    .map((ratio) => `<line class="chart-grid" x1="0" y1="${height * ratio}" x2="${width}" y2="${height * ratio}"/>`)
    .join('');
  const zeroLine = mode === 'impact'
    ? `<line class="chart-zero" x1="0" y1="${zeroY.toFixed(1)}" x2="${width}" y2="${zeroY.toFixed(1)}"/>`
    : '';

  fallback.innerHTML = `
    <div class="chart-fallback-head">
      <b class="num" style="color:${color}">${fmt.sign(last, mode === 'impact' ? 1 : 0)} ${unit}</b>
      <span>最新値 ／ 直近${rangeDays}日</span>
    </div>
    <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${MODES[mode].label}">
      ${grids}${zeroLine}
      <polygon class="chart-area" points="${areaPoints}" fill="${color}"/>
      <polyline class="chart-line" points="${pointList}" stroke="${color}"/>
      <circle class="chart-dot" cx="${points[points.length - 1].x}" cy="${points[points.length - 1].y}" r="5" fill="${color}"/>
    </svg>`;
  fallback.style.display = 'block';
  canvas.style.display = 'none';
  $('legend').innerHTML = `<span class="lg"><i style="background:${color}"></i>${MODES[mode].label}</span>`;
}

function buildChart() {
  const cfg = MODES[mode];
  const rows = DATA.history.slice(-rangeDays);
  if (!rows.length) return;
  renderChartFallback(rows);

  if (typeof Chart === 'undefined') {
    chartRetry += 1;
    if (chartRetry <= 25) {
      setTimeout(buildChart, 240);
    } else {
      $('chart-note').textContent = 'チャート用ライブラリを読み込めませんでした（オフラインで開いている場合はインターネット接続が必要です）。数値は左のKPIと右のクジラ一覧に表示されています。';
      $('legend').innerHTML = '';
    }
    return;
  }
  chartRetry = 0;
  $('chart-fallback').style.display = 'none';
  $('chart').style.display = 'block';

  Chart.defaults.color = '#8d9aae';
  Chart.defaults.font.family = "'Hiragino Sans','Yu Gothic UI',system-ui,sans-serif";
  Chart.defaults.font.size = 10;

  const datasets = cfg.build(rows);
  const scales = {
    x: {
      grid: { display: false },
      ticks: {
        ...tickStyle,
        maxRotation: 0,
        autoSkip: true,
        maxTicksLimit: 8,
        callback(value) {
          const label = this.getLabelForValue(value);
          return label ? label.slice(5).replace('-', '/') : '';
        },
      },
    },
    y: {
      grid: gridStyle,
      ticks: tickStyle,
      border: { display: false },
      title: { display: false },
      ...(cfg.scales?.y || {}),
    },
  };
  if (cfg.scales?.y1) {
    scales.y1 = {
      position: 'right',
      grid: { display: false },
      ticks: tickStyle,
      border: { display: false },
      ...cfg.scales.y1,
    };
  }

  const ctx = $('chart').getContext('2d');
  if (chart) chart.destroy();
  chart = new Chart(ctx, {
    type: 'bar',
    data: { labels: rows.map((d) => d.date), datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { top: 6, right: 4, bottom: 0, left: 0 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: 'rgba(11,16,24,.96)',
          borderColor: 'rgba(255,255,255,.14)',
          borderWidth: 1,
          titleColor: '#fff',
          bodyColor: '#c3cede',
          padding: 10,
          cornerRadius: 8,
          displayColors: true,
          boxWidth: 8,
          boxHeight: 8,
          usePointStyle: true,
          callbacks: {
            title: (items) => (items.length ? items[0].label : ''),
            label: (item) => {
              const v = item.parsed.y;
              if (v == null) return `${item.dataset.label}: —`;
              const d = item.datasetIndex === 1 && mode === 'impact' ? 0 : 2;
              return `${item.dataset.label}: ${v.toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
            },
          },
        },
      },
      scales,
    },
    plugins: [
      cfg.thresholds
        ? {
            id: 'thresholds',
            beforeDatasetsDraw(c) {
              const { ctx: cc, chartArea, scales: sc } = c;
              if (!chartArea) return;
              cfg.thresholds.forEach((v, i) => {
                const y = sc.y.getPixelForValue(v);
                cc.save();
                cc.strokeStyle = i === 0 ? 'rgba(34,211,166,.35)' : 'rgba(255,94,120,.3)';
                cc.setLineDash([5, 4]);
                cc.beginPath();
                cc.moveTo(chartArea.left, y);
                cc.lineTo(chartArea.right, y);
                cc.stroke();
                cc.restore();
              });
            },
          }
        : null,
    ].filter(Boolean),
  });

  // 凡例
  $('legend').innerHTML = datasets
    .map((ds) => {
      const c = Array.isArray(ds.borderColor)
        ? ds.borderColor[0]
        : typeof ds.borderColor === 'string'
          ? ds.borderColor
          : '#8d9aae';
      return `<span class="lg"><i style="background:${c}"></i>${ds.label}</span>`;
    })
    .join('');
  $('chart-note').textContent = cfg.note;
  const rangeLabel = $('chart-range-label');
  if (rangeLabel) rangeLabel.textContent = `直近${rangeDays}日`;
}

/* ------------------------------------------------------------ クジラ */
function renderWhales(latest) {
  const whales = latest.whales || [];
  const a = latest.analysis || {};
  $('whale-count').textContent = `${whales.length} アドレス監視`;

  const bull = a.bullish_votes ?? whales.filter((w) => w.signal === 'bullish').length;
  const bear = a.bearish_votes ?? whales.filter((w) => w.signal === 'bearish').length;
  const flat = Math.max(0, whales.length - bull - bear);
  const total = Math.max(1, bull + bear + flat);
  $('balance-bar').innerHTML = `
    <i class="bullish" style="width:${(bull / total) * 100}%"></i>
    <i class="neutral" style="width:${(flat / total) * 100}%"></i>
    <i class="bearish" style="width:${(bear / total) * 100}%"></i>`;
  $('balance-bull').textContent = `強気 ${bull}`;
  $('balance-neutral').textContent = `中立 ${flat}`;
  $('balance-bear').textContent = `弱気 ${bear}`;

  const maxBal = Math.max(1, ...whales.map((w) => w.balance_btc || 0));
  $('whale-list').innerHTML = whales
    .map((w) => {
      const sig = w.signal || 'flat';
      const diff = w.diff_btc ?? 0;
      const cls = sig === 'bullish' ? 'bull' : sig === 'bearish' ? 'bear' : 'flat';
      const badgeTxt = sig === 'bullish' ? '強気' : sig === 'bearish' ? '警戒' : '変化なし';
      const diffCls = diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat';
      const pct = clamp(((w.balance_btc || 0) / maxBal) * 100, 2, 100);
      const roleTxt = w.role === 'exchange' ? '取引所' : '大口保有';
      return `<div class="whale is-${cls}">
        <div class="whale-top">
          <div class="whale-name"><span>${w.name}</span><i class="role">${roleTxt}</i></div>
          <span class="badge ${cls}">${badgeTxt}</span>
        </div>
        <div class="whale-mid">
          <span class="whale-bal num">${fmt.btc(w.balance_btc, 2)}<small>BTC</small></span>
          <span class="whale-diff num ${diffCls}">${diff === 0 ? '±0' : `${fmt.sign(diff, 2)} BTC`}</span>
        </div>
        <div class="whale-track"><div class="whale-fill fill-${cls}" style="width:${pct}%"></div></div>
        <div class="whale-note">
          <span>${w.stale ? '<span class="whale-stale">※前回値（取得失敗）</span>' : (w.note || '')}</span>
          <span>${w.tx_count ? `${fmt.int(w.tx_count)} TX` : ''}</span>
        </div>
      </div>`;
    })
    .join('');
}

/* ------------------------------------------------------------ フロー内訳 */
function renderFlow(latest) {
  const a = latest.analysis || {};
  const whales = latest.whales || [];
  const ex = a.exchange_netflow_btc ?? 0;
  const hold = a.holder_netflow_btc ?? 0;
  $('flow-caption').textContent = `取引所 ${fmt.sign(ex, 1)} BTC ／ 大口 ${fmt.sign(hold, 1)} BTC`;

  const rows = [
    {
      name: '取引所ネットフロー',
      value: ex,
      hint: ex > 0 ? '取引所への入金＝売却準備の可能性' : ex < 0 ? '取引所からの出金＝長期保有へ' : '目立った移動なし',
      good: -ex,
    },
    {
      name: '大口保有者の増減',
      value: hold,
      hint: hold > 0 ? '買い増し＝強気' : hold < 0 ? '放出＝弱気' : '目立った移動なし',
      good: hold,
    },
  ];
  const maxAbs = Math.max(1, ...rows.map((r) => Math.abs(r.value)), ...whales.map((w) => Math.abs(w.diff_btc || 0)));
  rows.push(
    ...whales.map((w) => ({
      name: w.name,
      value: w.diff_btc || 0,
      hint: w.role === 'exchange' ? '取引所（入金＝売り圧力）' : '大口保有（増＝買い集め）',
      good: w.role === 'exchange' ? -(w.diff_btc || 0) : w.diff_btc || 0,
    })),
  );

  $('flow-rows').innerHTML = rows
    .map((r) => {
      const w = clamp((Math.abs(r.value) / maxAbs) * 50, 0, 50);
      const color = r.good > 0 ? 'var(--bull)' : r.good < 0 ? 'var(--bear)' : 'rgba(255,255,255,.28)';
      return `<div>
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline">
          <span style="font-size:12px;color:#c4cede">${r.name}</span>
          <span class="num" style="font-size:12px;font-weight:650;color:${color}">${fmt.sign(r.value, 2)} BTC</span>
        </div>
        <div style="position:relative;height:5px;margin-top:4px;border-radius:3px;background:rgba(255,255,255,.05)">
          <div style="position:absolute;left:50%;top:-2px;bottom:-2px;width:1px;background:rgba(255,255,255,.16)"></div>
          <div style="position:absolute;top:0;bottom:0;${r.value >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`};background:${color};border-radius:3px;opacity:.85"></div>
        </div>
        <div style="font-size:10px;color:var(--muted);margin-top:3px">${r.hint}</div>
      </div>`;
    })
    .join('');
}

function renderFlowMap(latest) {
  const whales = latest.whales || [];
  const impact = latest.analysis?.bullish_btc_impact ?? 0;
  const positions = [
    { x: 135, y: 120 },
    { x: 135, y: 385 },
    { x: 865, y: 120 },
    { x: 865, y: 385 },
    { x: 500, y: 65 },
  ];
  const market = { x: 500, y: 285 };
  const maxMove = Math.max(1, ...whales.map((whale) => Math.abs(whale.diff_btc || 0)));
  const movementColor = (isBullish) => (isBullish ? '#22d3a6' : '#ff5e78');
  const offsetPoint = (from, to, amount) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.sqrt(dx * dx + dy * dy) || 1;
    return { x: from.x + (dx / length) * amount, y: from.y + (dy / length) * amount };
  };

  const connections = whales
    .map((whale, index) => {
      const node = positions[index] || { x: 500 + (index - 2) * 145, y: 55 };
      const diff = whale.diff_btc || 0;
      if (!diff) {
        return `<path class="map-link" d="M ${market.x} ${market.y} Q ${(market.x + node.x) / 2} ${(market.y + node.y) / 2 - 20} ${node.x} ${node.y}" stroke="#718096" stroke-width="3"/>`;
      }

      const flowsTowardNode = diff > 0;
      const isBullish = whale.role === 'exchange' ? diff < 0 : diff > 0;
      const from = flowsTowardNode ? market : node;
      const to = flowsTowardNode ? node : market;
      const start = offsetPoint(from, to, from === market ? 102 : 70);
      const end = offsetPoint(to, from, to === market ? 102 : 70);
      const bend = index % 2 ? 28 : -28;
      const midpoint = { x: (start.x + end.x) / 2 + bend, y: (start.y + end.y) / 2 };
      const color = movementColor(isBullish);
      const width = 4 + (Math.abs(diff) / maxMove) * 6;
      const meaning = isBullish ? '市場から吸収（強気寄り）' : '市場へ流入（売り圧力）';
      const marker = isBullish ? 'arrow-bull' : 'arrow-bear';
      return `<path class="map-link active ${Math.abs(diff) / maxMove > 0.7 ? 'strong' : ''}"
          d="M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${midpoint.x.toFixed(1)} ${midpoint.y.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}"
          stroke="${color}" stroke-width="${width.toFixed(1)}" marker-end="url(#${marker})">
          <title>${escapeHtml(whale.name)}: ${fmt.sign(diff, 2)} BTC — ${meaning}</title>
        </path>`;
    })
    .join('');

  const nodes = whales
    .map((whale, index) => {
      const position = positions[index] || { x: 500 + (index - 2) * 145, y: 55 };
      const diff = whale.diff_btc || 0;
      const isBullish = whale.role === 'exchange' ? diff < 0 : diff > 0;
      const color = !diff ? '#64748b' : movementColor(isBullish);
      const role = whale.role === 'exchange' ? '取引所コールド' : '大口保有者';
      const shortName = whale.name.length > 17 ? `${whale.name.slice(0, 16)}…` : whale.name;
      const address = whale.address ? `${whale.address.slice(0, 7)}…${whale.address.slice(-5)}` : 'address unavailable';
      return `<g class="map-node" transform="translate(${position.x} ${position.y})">
        <circle class="node-halo" r="76" stroke="${color}"/>
        <circle r="64" stroke="${color}"/>
        <text class="node-role" y="-27" fill="${color}">${role}</text>
        <text class="node-name" y="-3">${escapeHtml(shortName)}</text>
        <text class="node-balance" y="22">${fmt.btc(whale.balance_btc, 0)} BTC</text>
        <text class="node-diff" y="46" fill="${color}">${diff ? `${fmt.sign(diff, 1)} BTC` : '変化なし'}</text>
        <text class="node-role" y="88">${escapeHtml(address)}</text>
        <title>${escapeHtml(whale.name)}（${escapeHtml(whale.address || '')}）残高 ${fmt.btc(whale.balance_btc, 2)} BTC、前日比 ${fmt.sign(diff, 2)} BTC</title>
      </g>`;
    })
    .join('');

  const impactColor = impact > 0 ? 'var(--bull)' : impact < 0 ? 'var(--bear)' : 'var(--warn)';
  const impactCaption = impact > 0 ? 'BTC の市場吸収' : impact < 0 ? 'BTC の売り圧力' : '目立った資金移動なし';
  $('flow-map').innerHTML = `
    <svg viewBox="0 0 1000 500" role="img" aria-label="監視クジラの残高変化から推定した資金フロー概念図">
      <defs>
        <marker id="arrow-bull" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth">
          <path d="M0,0 L0,6 L8,3 z" fill="#22d3a6"/>
        </marker>
        <marker id="arrow-bear" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth">
          <path d="M0,0 L0,6 L8,3 z" fill="#ff5e78"/>
        </marker>
      </defs>
      ${connections}
      <g>
        <circle class="market-pulse" cx="${market.x}" cy="${market.y}" r="112"/>
        <circle class="market-ring" cx="${market.x}" cy="${market.y}" r="102"/>
        <text class="map-market-title" x="${market.x}" y="${market.y - 42}">BTC 市場</text>
        <text class="map-market-sub" x="${market.x}" y="${market.y - 17}">取引所・流動性全体</text>
        <text class="map-market-value" x="${market.x}" y="${market.y + 24}" fill="${impactColor}">${fmt.sign(impact, 0)}</text>
        <text class="map-market-sub" x="${market.x}" y="${market.y + 49}">${impactCaption}</text>
      </g>
      ${nodes}
    </svg>`;
}

/* ------------------------------------------------------------ ニュース */
function renderNews(latest) {
  const news = latest.news || [];
  if (!news.length) {
    $('marquee').innerHTML = '<span class="news-item">ニュースを取得できませんでした</span>';
    $('news-list').innerHTML = '<div class="empty">ニュースは次回の自動更新で取得されます。</div>';
    return;
  }
  const strip = news
    .slice(0, 8)
    .map(
      (n) =>
        `<a class="news-item" href="${n.url}" target="_blank" rel="noopener"><span class="src">${n.source}</span>${escapeHtml(n.title)}<span class="sep">／</span></a>`,
    )
    .join('');
  $('marquee').innerHTML = strip + strip; // 無限ループ用に複製

  $('news-list').innerHTML = news
    .slice(0, 7)
    .map(
      (n) => `<a class="news-row" href="${n.url}" target="_blank" rel="noopener">
        <span class="n-src">${n.source}</span>
        <span class="n-title">${escapeHtml(n.title)}</span>
      </a>`,
    )
    .join('');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ------------------------------------------------------------ エクスポート */
function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function exportCSV() {
  const rows = DATA.history;
  if (!rows.length) return;
  const head = ['date', 'updated_at', 'btc_usd', 'btc_jpy', 'btc_change_24h', 'fastest_fee', 'economy_fee', 'mempool_vsize_mb', 'mempool_tx_count', 'difficulty_change_est', 'bullish_btc_impact', 'exchange_netflow_btc', 'holder_netflow_btc', 'sentiment_score', 'verdict_label'];
  const lines = [head.join(',')];
  rows.forEach((d) => {
    const a = d.analysis || {};
    lines.push(
      [
        d.date,
        d.updated_at,
        d.btc_usd ?? '',
        d.btc_jpy ?? '',
        d.btc_change_24h ?? '',
        d.fastest_fee ?? '',
        d.economy_fee ?? '',
        d.mempool_vsize_mb ?? '',
        d.mempool_tx_count ?? '',
        d.difficulty_change_est ?? '',
        d.bullish_btc_impact ?? '',
        a.exchange_netflow_btc ?? '',
        a.holder_netflow_btc ?? '',
        d.sentiment_score ?? '',
        `"${(a.verdict_label || '').replace(/"/g, '""')}"`,
      ].join(','),
    );
  });
  // UTF-8 BOM 付き（Excelで文字化けしない）
  download(`btc-whale-history-${DATA.latest?.date || 'latest'}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8;');
}

function exportJSON() {
  download(`btc-whale-${DATA.latest?.date || 'latest'}.json`, JSON.stringify(DATA.latest, null, 2), 'application/json');
}

function share() {
  const a = DATA.latest?.analysis || {};
  const text = `BTCクジラ監視 ${DATA.latest?.date || ''}\nスコア ${DATA.latest?.sentiment_score ?? '-'} / 100（${a.verdict_label || '-'}）\n${a.headline || ''}\n手数料 ${DATA.latest?.fastest_fee ?? '-'} sat/vB`;
  const url = location.href;
  window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`, '_blank', 'noopener,width=600,height=520');
}

/* ------------------------------------------------------------ 初期化 */
async function init() {
  const [latest, history] = await Promise.all([
    loadJSON('data/latest.json', null),
    loadJSON('data/history.json', []),
  ]);

  if (!latest) {
    showBanner('データ未生成です。GitHub Actions を手動実行（workflow_dispatch）してください。');
    DATA.latest = { date: '—', updated_at: '—', whales: [], news: [], analysis: {} };
    DATA.history = [];
    renderAll();
    return;
  }

  DATA.latest = latest;
  DATA.history = Array.isArray(history) && history.length ? history : [latest];

  renderAll();

  // 古いデータなら警告（Actions が止まっているサイン）※プレビュー用埋め込みデータでは表示しない
  const updated = latest.updated_at_iso ? new Date(latest.updated_at_iso) : null;
  if (!window.__INLINE_DATA__ && updated && Date.now() - updated.getTime() > 36 * 3600 * 1000) {
    showBanner(`データが ${Math.floor((Date.now() - updated.getTime()) / 86400000)} 日更新されていません。Actions のログを確認してください。`);
  }

  // ライブ価格（失敗してもスナップショットで表示し続ける）
  fetchLivePrices().then((p) => {
    if (p) renderTicker();
  });
  setInterval(() => fetchLivePrices().then((p) => p && renderTicker()), 60_000);
}

function renderAll() {
  $('updated-at').textContent = DATA.latest.updated_at || '—';
  renderTicker();
  renderSnapshot(DATA.latest);
  renderVerdict(DATA.latest);
  renderKPIs(DATA.latest, DATA.history);
  renderWhales(DATA.latest);
  renderFlow(DATA.latest);
  renderFlowMap(DATA.latest);
  renderNews(DATA.latest);
  if (visualView === 'history') buildChart();
}

/* イベント */
document.addEventListener('DOMContentLoaded', () => {
  $('tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    document.querySelectorAll('#tabs .tab').forEach((b) => b.classList.remove('on'));
    btn.classList.add('on');
    mode = btn.dataset.mode;
    buildChart();
  });

  $('range').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#range button').forEach((b) => b.classList.remove('on'));
    btn.classList.add('on');
    rangeDays = Number(btn.dataset.days);
    buildChart();
  });

  $('visual-tabs').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-view]');
    if (!button) return;
    visualView = button.dataset.view;
    document.querySelectorAll('#visual-tabs button').forEach((item) => item.classList.toggle('on', item === button));
    $('map-view').classList.toggle('is-hidden', visualView !== 'map');
    $('history-view').classList.toggle('is-hidden', visualView !== 'history');
    if (visualView === 'history') requestAnimationFrame(buildChart);
  });

  $('btn-csv').addEventListener('click', exportCSV);
  $('btn-json').addEventListener('click', exportJSON);
  $('btn-share').addEventListener('click', share);

  window.addEventListener('resize', () => {
    renderKPIs(DATA.latest || {}, DATA.history || []);
  });

  init();
});
