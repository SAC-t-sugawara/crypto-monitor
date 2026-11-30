#!/usr/bin/env python3
"""BTC オンチェーン＆クジラ監視 - 日次データ収集・分析スクリプト

GitHub Actions から1日1回実行され、以下を更新する:
  docs/data/latest.json   最新日の分析結果（クジラ残高・判定・ニュース）
  docs/data/history.json  直近90日分の時系列データ

設計方針:
  * 1つのAPIが落ちても全体を止めない（欠損は欠損として記録する）
  * それでも「全滅」した場合は異常終了して Actions を赤くする（壊れたデータをコミットしない）
  * 判定ロジックは純粋関数に分離し、単体で検証できるようにする
"""

from __future__ import annotations

import html
import json
import math
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

# ---------------------------------------------------------------- 設定

JST = timezone(timedelta(hours=9))
NOW = datetime.now(JST)
TODAY = NOW.strftime("%Y-%m-%d")

DATA_DIR = Path("docs", "data")
HISTORY_PATH = DATA_DIR / "history.json"
LATEST_PATH = DATA_DIR / "latest.json"
MAX_HISTORY = 90

TIMEOUT = 20
UA = {
    "User-Agent": "CryptoWhaleMonitor/1.0 (GitHub Actions; daily snapshot)",
    "Accept": "application/json, application/rss+xml, application/xml, text/xml, */*",
}

# role: "exchange"（取引所＝残高増は売り圧力 / 残高減は強気）
# role: "holder"  （個人・休眠クジラ＝残高増は買い集め / 残高減は売り警戒）
# ※ アドレスの帰属ラベルは出典により揺れるため、必ず自身で確認すること。
WATCH_WHALES = [
    {
        "name": "Bitfinex Cold",
        "role": "exchange",
        "address": "34xp4vRoCGJym3xR7yCVPFHoCNxv4Twseo",
        "note": "ビットフィネックスのコールドウォレットとして知られるアドレス",
    },
    {
        "name": "Binance Cold",
        "role": "exchange",
        "address": "bc1qgdjqv0av3q56jvd82tkdjpy7gdp9ut8tlqmgrpmv24sq90ecnvqqjwvw97",
        "note": "バイナンスのコールドウォレットとして知られるアドレス",
    },
    {
        "name": "Binance Cold 2",
        "role": "exchange",
        "address": "3M219KR5vEneNb47ewrPfWyb5jQ2DjxRP6",
        "note": "バイナンス系のコールドウォレット",
    },
    {
        "name": "1Feex（休眠クジラ）",
        "role": "holder",
        "address": "1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF",
        "note": "約8万BTCを長期保有する休眠アドレス",
    },
    {
        "name": "1LdRcd（古参大口）",
        "role": "holder",
        "address": "1LdRcdxfbSnmCYYNdeYpUnztiYzVfBEQeC",
        "note": "古参の大口保有アドレス",
    },
]

NEWS_FEEDS = [
    {"source": "CoinDesk", "url": "https://www.coindesk.com/arc/outboundfeeds/rss/"},
    {"source": "Cointelegraph", "url": "https://cointelegraph.com/rss"},
    {"source": "Bitcoin Magazine", "url": "https://bitcoinmagazine.com/feed"},
    {"source": "Decrypt", "url": "https://decrypt.co/feed"},
]

MEMPOOL = "https://mempool.space/api"


# ---------------------------------------------------------------- ユーティリティ

def fetch_json(url: str, *, params: dict | None = None, retries: int = 3) -> dict:
    """GETしてJSONを返す。指数バックオフ付きリトライ。"""
    last_error: Exception | None = None
    for attempt in range(retries):
        try:
            res = requests.get(url, params=params, headers=UA, timeout=TIMEOUT)
            res.raise_for_status()
            return res.json()
        except Exception as exc:  # noqa: BLE001 - ネットワーク系は全部拾う
            last_error = exc
            if attempt < retries - 1:
                time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"取得失敗: {url} ({last_error})")


def clean_text(value: str) -> str:
    value = re.sub(r"<[^>]+>", "", value or "")
    return html.unescape(value).strip()


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def safe_round(value, digits: int = 2):
    try:
        return round(float(value), digits)
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------- 取得

def fetch_network_stats() -> dict:
    """mempool.space から手数料・メンプール・難易度調整を取得。"""
    fees = fetch_json(f"{MEMPOOL}/v1/fees/recommended")
    mempool = fetch_json(f"{MEMPOOL}/mempool")
    diff = fetch_json(f"{MEMPOOL}/v1/difficulty-adjustment")

    stats = {
        "fastest_fee": fees.get("fastestFee"),
        "half_hour_fee": fees.get("halfHourFee"),
        "hour_fee": fees.get("hourFee"),
        "economy_fee": fees.get("economyFee"),
        "minimum_fee": fees.get("minimumFee"),
        "mempool_tx_count": mempool.get("count"),
        "mempool_vsize_mb": safe_round(mempool.get("vsize", 0) / 1_000_000, 2),
        "mempool_total_fee_btc": safe_round(mempool.get("total_fee", 0) / 1e8, 3),
        "difficulty_change_est": safe_round(diff.get("difficultyChange"), 3),
        "difficulty_remaining_blocks": diff.get("remainingBlocks"),
        "difficulty_retarget_at": (
            datetime.fromtimestamp(diff["estimatedRetargetDate"] / 1000, JST).strftime("%Y-%m-%d")
            if diff.get("estimatedRetargetDate")
            else None
        ),
    }

    try:
        stats["block_height"] = fetch_json(f"{MEMPOOL}/blocks/tip/height")
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] block height: {exc}")

    if stats["fastest_fee"] is None:
        raise RuntimeError("手数料データが空です")
    return stats


def fetch_prices() -> dict | None:
    """現物価格（BTC/ETH/SOL, USD・JPY）。取れたソース名も返す。"""
    # 1) CoinGecko（USD/JPYの両方が一度に取れる）
    try:
        data = fetch_json(
            "https://api.coingecko.com/api/v3/simple/price",
            params={
                "ids": "bitcoin,ethereum,solana",
                "vs_currencies": "usd,jpy",
                "include_24hr_change": "true",
            },
            retries=2,
        )
        btc = data.get("bitcoin", {})
        return {
            "source": "coingecko",
            "btc_usd": safe_round(btc.get("usd")),
            "btc_jpy": safe_round(btc.get("jpy")),
            "btc_change_24h": safe_round(btc.get("usd_24h_change"), 2),
            "eth_usd": safe_round(data.get("ethereum", {}).get("usd")),
            "sol_usd": safe_round(data.get("solana", {}).get("usd")),
            "usdjpy": safe_round(
                (btc.get("jpy") or 0) / (btc.get("usd") or 1), 2
            ) if btc.get("jpy") and btc.get("usd") else None,
        }
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] CoinGecko: {exc}")

    # 2) Binance（BTCのみ／USDのみ）
    try:
        data = fetch_json(
            "https://api.binance.com/api/v3/ticker/24hr",
            params={"symbol": "BTCUSDT"},
            retries=2,
        )
        return {
            "source": "binance",
            "btc_usd": safe_round(data.get("lastPrice")),
            "btc_change_24h": safe_round(data.get("priceChangePercent"), 2),
        }
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] Binance: {exc}")

    # 3) mempool.space（USD/JPYのみ・遅延あり）
    try:
        data = fetch_json(f"{MEMPOOL}/v1/prices", retries=2)
        return {
            "source": "mempool.space",
            "btc_usd": safe_round(data.get("USD")),
            "btc_jpy": safe_round(data.get("JPY")),
        }
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] mempool prices: {exc}")

    return None


def fetch_whale_balances(previous: dict[str, dict]) -> list[dict]:
    """監視アドレスの残高を取得。失敗時は前回値を流用して欠損を明示する。"""
    results: list[dict] = []
    for whale in WATCH_WHALES:
        address = whale["address"]
        entry: dict = {
            "name": whale["name"],
            "role": whale["role"],
            "address": address,
            "note": whale.get("note", ""),
            "balance_btc": None,
            "stale": False,
        }
        try:
            data = fetch_json(f"{MEMPOOL}/address/{address}", retries=2)
            stats = data.get("chain_stats", {})
            sats = int(stats.get("funded_txo_sum", 0)) - int(stats.get("spent_txo_sum", 0))
            entry["balance_btc"] = round(sats / 1e8, 4)
            entry["tx_count"] = stats.get("tx_count")
            entry["last_seen"] = data.get("last_seen", {}).get("status", {}).get("block_time")
        except Exception as exc:  # noqa: BLE001
            print(f"[warn] whale {whale['name']}: {exc}")
            prev = previous.get(address)
            if prev and prev.get("balance_btc") is not None:
                entry["balance_btc"] = prev["balance_btc"]
                entry["stale"] = True
            entry["error"] = str(exc)[:200]
        results.append(entry)
        time.sleep(0.4)  # mempool.space への配慮
    return results


def _parse_feed_date(value: str):
    for fmt in ("%a, %d %b %Y %H:%M:%S %z", "%a, %d %b %Y %H:%M:%S %Z"):
        try:
            return datetime.strptime(value, fmt)
        except (TypeError, ValueError):
            continue
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (TypeError, ValueError, AttributeError):
        return None


def parse_rss(content: bytes, source: str, limit: int = 3) -> list[dict]:
    """RSS 2.0 / Atom の両方をゆるく読む。"""
    try:
        root = ET.fromstring(content)
    except ET.ParseError as exc:
        print(f"[warn] RSS parse ({source}): {exc}")
        return []

    articles: list[dict] = []
    for element in root.iter():
        tag = element.tag.split("}")[-1]
        if tag not in ("item", "entry"):
            continue
        title = link = published = ""
        for child in element:
            ctag = child.tag.split("}")[-1]
            if ctag == "title" and not title:
                title = clean_text("".join(child.itertext()))
            elif ctag == "link" and not link:
                link = (child.text or "").strip() or child.get("href", "")
            elif ctag in ("pubDate", "published", "updated", "date") and not published:
                published = (child.text or "").strip()
        if title and link.startswith("http"):
            articles.append(
                {
                    "source": source,
                    "title": title[:180],
                    "url": link,
                    "published": published or None,
                }
            )
        if len(articles) >= limit:
            break
    return articles


def fetch_crypto_news(limit: int = 10) -> list[dict]:
    """複数フィードから取得し、ソースを均等に混ぜて返す。"""
    per_source: list[list[dict]] = []
    for feed in NEWS_FEEDS:
        try:
            res = requests.get(feed["url"], headers=UA, timeout=TIMEOUT)
            res.raise_for_status()
            items = parse_rss(res.content, feed["source"], limit=3)
            if items:
                per_source.append(items)
        except Exception as exc:  # noqa: BLE001
            print(f"[warn] RSS ({feed['source']}): {exc}")

    mixed: list[dict] = []
    for index in range(3):
        for items in per_source:
            if index < len(items):
                mixed.append(items[index])

    seen: set[str] = set()
    unique: list[dict] = []
    for article in mixed:
        key = article["title"].lower()[:80]
        if key in seen:
            continue
        seen.add(key)
        unique.append(article)
    return unique[:limit]


# ---------------------------------------------------------------- 分析（純粋関数）

def classify_signal(role: str, diff: float) -> str:
    """残高変化の意味を role に応じて解釈する。"""
    if diff is None or abs(diff) < 1:
        return "flat"
    if role == "exchange":
        # 取引所から出た＝保有へ／入った＝売却準備
        return "bullish" if diff < 0 else "bearish"
    # 個人・休眠クジラは増加＝買い集め
    return "bullish" if diff > 0 else "bearish"


def price_momentum(history: list[dict], days: int = 7, today_price: float | None = None,
                   today: str | None = None) -> float | None:
    """直近 n 日のBTC価格モメンタム（%）。データ不足なら None。"""
    points = [(d.get("date"), d.get("btc_usd")) for d in history if d.get("btc_usd")]
    if today_price and today:
        points.append((today, today_price))
    if len(points) < 2:
        return None
    latest_date, latest_price = points[-1]
    target = datetime.strptime(latest_date, "%Y-%m-%d") - timedelta(days=days)
    base = None
    for date_str, price in points:
        if datetime.strptime(date_str, "%Y-%m-%d") <= target:
            base = price
    if base is None:
        base = points[0][1]
    if not base:
        return None
    return (latest_price / base - 1) * 100


def generate_verdict(stats: dict, history: list[dict], whales: list[dict],
                     today_price: float | None = None, today: str | None = None) -> dict:
    """クジラの資金移動と価格モメンタムから 0-100 のセンチメントを算出する。"""
    bullish_impact = 0.0
    total_moved = 0.0
    exchange_netflow = 0.0
    holder_netflow = 0.0
    bullish_votes = bearish_votes = 0

    for whale in whales:
        diff = whale.get("diff_btc") or 0.0
        total_moved += abs(diff)
        if whale["role"] == "exchange":
            bullish_impact -= diff          # 出金（diff<0）でプラス
            exchange_netflow += diff        # プラス＝取引所流入＝売り圧力
        else:
            bullish_impact += diff
            holder_netflow += diff
        signal = classify_signal(whale["role"], diff)
        if signal == "bullish":
            bullish_votes += 1
        elif signal == "bearish":
            bearish_votes += 1

    bullish_impact = round(bullish_impact, 2)

    # クジラの実質インパクト（±38点）＋価格モメンタム（±12点）
    impact_component = 38 * math.tanh(bullish_impact / 300.0)
    momentum = price_momentum(history, 7, today_price, today)
    price_component = 12 * math.tanh(momentum / 10.0) if momentum is not None else 0.0
    raw_score = 50 + impact_component + price_component
    score = int(clamp(round(raw_score), 5, 95))

    if score >= 65:
        label, tone = "強気シグナル（買い蓄積優勢）", "bullish"
        headline = (
            f"クジラが市場から実質 {abs(bullish_impact):,.0f} BTC 分を吸収中。"
            "売り圧力は低下しています。"
        )
    elif score <= 35:
        label, tone = "警戒シグナル（売り圧力上昇）", "bearish"
        headline = (
            f"取引所流入などで実質 {abs(bullish_impact):,.0f} BTC 分の売り圧力を検知。"
            "短期的な下押しに注意してください。"
        )
    else:
        label, tone = "中立・様子見ムード", "neutral"
        headline = "大口クジラに極端な売買の動きはなく、次の材料待ちの静観状態です。"

    recent = history[-7:]
    fees = [d["fastest_fee"] for d in recent if d.get("fastest_fee")]
    avg_fee = sum(fees) / len(fees) if fees else stats.get("fastest_fee") or 0
    fastest = stats.get("fastest_fee") or 0

    cheap = bool(avg_fee) and (fastest <= 10 or fastest < avg_fee * 0.8)
    expensive = bool(avg_fee) and fastest > avg_fee * 1.5
    if cheap:
        action_tip = f"送金チャンス：手数料が {fastest} sat/vB と割安です。ウォレット移動に最適。"
        tip_tone = "good"
    elif expensive:
        action_tip = (
            f"混雑注意：手数料が {fastest} sat/vB に高騰中。急ぎでない送金は待機推奨。"
        )
        tip_tone = "warn"
    else:
        action_tip = f"ネットワーク正常：手数料は平均並みの {fastest} sat/vB で安定稼働中。"
        tip_tone = "neutral"

    return {
        "verdict_label": label,
        "verdict_tone": tone,
        "sentiment_score": score,
        "score_components": {
            "whale_impact_points": round(impact_component, 2),
            "price_momentum_points": round(price_component, 2),
        },
        "bullish_btc_impact": bullish_impact,
        "exchange_netflow_btc": round(exchange_netflow, 2),
        "holder_netflow_btc": round(holder_netflow, 2),
        "total_moved_btc": round(total_moved, 2),
        "bullish_votes": bullish_votes,
        "bearish_votes": bearish_votes,
        "price_momentum_7d": round(momentum, 2) if momentum is not None else None,
        "avg_fee_7d": round(avg_fee, 1),
        "headline": headline,
        "action_tip": action_tip,
        "action_tip_tone": tip_tone,
        "details": [
            f"監視クジラ全体の総移動ボリューム: {total_moved:,.1f} BTC",
            f"取引所ネットフロー: {exchange_netflow:+,.1f} BTC（プラス＝流入＝売り圧力）",
            f"次回難易度調整の予想変動率: {stats.get('difficulty_change_est', 0):+.2f}%",
        ],
    }


# ---------------------------------------------------------------- メイン

def load_history() -> list[dict]:
    if not HISTORY_PATH.exists():
        return []
    try:
        with HISTORY_PATH.open("r", encoding="utf-8") as fp:
            data = json.load(fp)
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError) as exc:
        print(f"[warn] history.json を読めませんでした: {exc}")
        return []


def main() -> int:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    history = load_history()

    previous_balances: dict[str, dict] = {}
    previous_score = None
    if history:
        last = history[-1]
        previous_balances = {
            w["address"]: w for w in last.get("whales", []) if w.get("address")
        }
        previous_score = last.get("sentiment_score")
        if last.get("date") == TODAY:
            # 同日に2回走った場合は前日のレコードを基準にする
            history = history[:-1]
            if history:
                previous_balances = {
                    w["address"]: w for w in history[-1].get("whales", []) if w.get("address")
                }
                previous_score = history[-1].get("sentiment_score")

    try:
        stats = fetch_network_stats()
    except Exception as exc:  # noqa: BLE001
        print(f"[error] ネットワーク統計の取得に失敗しました: {exc}")
        return 1

    prices = fetch_prices()
    whales = fetch_whale_balances(previous_balances)

    for whale in whales:
        prev = previous_balances.get(whale["address"], {}).get("balance_btc")
        if whale["balance_btc"] is None:
            whale["diff_btc"] = 0.0
            whale["signal"] = "flat"
        elif prev is None:
            whale["diff_btc"] = 0.0
            whale["signal"] = "flat"
            whale["first_seen"] = True
        else:
            whale["diff_btc"] = round(whale["balance_btc"] - prev, 4)
            whale["signal"] = classify_signal(whale["role"], whale["diff_btc"])

    news = fetch_crypto_news()
    today_price = (prices or {}).get("btc_usd")
    analysis = generate_verdict(stats, history, whales, today_price=today_price, today=TODAY)
    analysis["score_prev"] = previous_score
    analysis["score_delta"] = (
        analysis["sentiment_score"] - previous_score if previous_score is not None else None
    )

    record = {
        "date": TODAY,
        "updated_at": NOW.strftime("%Y-%m-%d %H:%M JST"),
        "updated_at_iso": NOW.isoformat(timespec="seconds"),
        "generated_at_unix": int(NOW.timestamp()),
        **stats,
        **(prices or {"source": None}),
        "bullish_btc_impact": analysis["bullish_btc_impact"],
        "sentiment_score": analysis["sentiment_score"],
        "whales": whales,
        "analysis": analysis,
        "news": news,
    }

    history = [d for d in history if d.get("date") != TODAY]
    history.append(record)
    history = history[-MAX_HISTORY:]

    with HISTORY_PATH.open("w", encoding="utf-8") as fp:
        json.dump(history, fp, ensure_ascii=False, indent=1)

    with LATEST_PATH.open("w", encoding="utf-8") as fp:
        json.dump(record, fp, ensure_ascii=False, indent=2)

    print(
        f"[done] {TODAY} score={record['sentiment_score']} "
        f"impact={record['bullish_btc_impact']:+.2f} BTC "
        f"fee={record['fastest_fee']} sat/vB "
        f"whales={len(whales)} news={len(news)} history={len(history)}d"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
