"""Public chart links are bounded selections from the compiled dashboard catalog."""

import io
import json
import math
import re
import sqlite3
import threading
import time
from datetime import datetime
from functools import lru_cache
from html import escape
from itertools import combinations
from pathlib import Path
from statistics import median
from urllib.parse import parse_qs, urlencode
from zoneinfo import ZoneInfo

import paired_headroom

ORIGIN = "https://ercot.tarazevits.io"
CENTRAL = ZoneInfo("America/Chicago")
SLOTS = threading.BoundedSemaphore(2)
SHARE = re.compile(
    r"/share/([a-z0-9-]+)/([1-9][0-9]{0,9})/([1-9][0-9]{0,9})/([a-z0-9,-]{1,240})(\.png)?"
)
TITLE = "ERCOT Grid Dashboard | Live Texas Power Grid"
DESCRIPTION = "Track Texas electricity demand, available capacity, grid frequency, wholesale prices and the next-day ERCOT outlook."


@lru_cache(maxsize=2)
def catalog(root):
    return json.loads((Path(root) / "social-catalog.json").read_text())


def selection(path, charts):
    match = SHARE.fullmatch(path)
    if not match:
        return None
    key, start, end, ids, image = match.groups()
    start, end = int(start), int(end)
    if key not in charts or not 300 <= end - start <= 365 * 86400 or end > time.time() + 86400:
        return None
    chart = charts[key]
    visible = [s for s in chart["series"] if not s.get("inputOnly")]
    selected = [s for s in visible if s["id"] in ids.split(",")]
    if not selected or ",".join(s["id"] for s in selected) != ids:
        return None
    params = dict(
        view=chart["view"], inspect=key, range=end - start, live=0, **{"from": start, "to": end}
    )
    hidden = [key + ":" + s["id"] for s in visible if s not in selected]
    if hidden:
        params["hidden"] = ",".join(hidden)
    return chart, selected, start, end, "/?" + urlencode(params), bool(image)


def date(ts, fmt="%b %d, %Y %H:%M %Z"):
    return datetime.fromtimestamp(ts, CENTRAL).strftime(fmt)


def metadata(title, description, path, image, alt):
    title, description, alt = map(escape, (title, description, alt))
    return f"""<title>{title}</title>
<meta name="description" content="{description}">
<link rel="canonical" href="{ORIGIN}{path}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="ERCOT Grid Dashboard">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{description}">
<meta property="og:url" content="{ORIGIN}{path}">
<meta property="og:image" content="{ORIGIN}{image}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="{alt}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{title}">
<meta name="twitter:description" content="{description}">
<meta name="twitter:image" content="{ORIGIN}{image}">
<meta name="twitter:image:alt" content="{alt}">"""


def landing(path, chart, selected, start, end, link):
    title = chart["title"] + " | ERCOT Grid Dashboard"
    description = f"{date(start)} to {date(end)}. " + ", ".join(s["label"] for s in selected)
    head = metadata(title, description, path, path + ".png", description)
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">{head}
<style>body{{background:#09111d;color:#dce8fa;font:16px/1.5 system-ui;margin:5vh auto;padding:16px;max-width:960px}}
img{{width:100%;height:auto;border-radius:12px}}a{{color:#60ead0;display:inline-block;padding:14px 20px 14px 0}}</style></head>
<body><main><h1>{escape(chart["title"])}</h1><p>{escape(description)}</p>
<img src="{path}.png" alt="{escape(description)}" width="1200" height="630">
<a href="{escape(link)}">Open interactive dashboard</a><a download href="{path}.png">Save PNG</a>
<p>{escape(chart["description"])}</p></main></body></html>"""


def view_path(key):
    return "/" if key == "overview" else "/?view=" + key


def dashboard(root, views, key):
    view = views[key]
    title = TITLE if key == "overview" else view["label"] + " | ERCOT Grid Dashboard"
    desc = DESCRIPTION if key == "overview" else view["description"]
    tags = metadata(title, desc, view_path(key), "/share/cards/" + key + ".png", title)
    if key == "diagnostics":
        tags += '<meta name="robots" content="noindex">'
    links = " ".join(
        f'<a href="{view_path(k)}">{escape(v["label"])}</a>'
        for k, v in views.items()
        if k != "diagnostics"
    )
    content = f"<main><h1>{escape(title)}</h1><p>{escape(desc)}</p><nav>{links}</nav></main>"
    html = (Path(root) / "index.html").read_text()
    html = re.sub(
        r'<title>.*?(?=<script type="application/ld\+json")', lambda _: tags, html, flags=re.DOTALL
    )
    return html.replace('<div id="root"></div>', '<div id="root">' + content + "</div>")


def derive(operation, inputs, deadline):
    if operation == "absolute_error_slope":
        points = inputs[0]
        result = []
        left = 0
        for i, (ts, _) in enumerate(points):
            while points[left][0] < ts - 900:
                left += 1
            if i - left < 2:
                continue
            if i - left > 1000 or time.monotonic() > deadline:
                raise TimeoutError
            slopes = [
                (abs(b) - abs(a)) * 60 / (t2 - t1)
                for (t1, a), (t2, b) in combinations(points[left : i + 1], 2)
                if t2 > t1
            ]
            if slopes:
                result.append((ts, median(slopes)))
        return result
    maps = list(map(dict, inputs))
    result = []
    for ts in sorted(set.intersection(*(set(m) for m in maps))):
        values = [m[ts] for m in maps]
        result.append((ts, sum(map(abs, values)) if operation == "sum_abs" else sum(values)))
    return result


def series_data(handler, conn, tiles, chart, selected, start, end):
    definitions = {s["id"]: s for s in chart["series"]}
    deadline = time.monotonic() + 5
    bucket = max(1, math.ceil((end - start) / 1050))

    def load(item):
        rule = item.get("derive")
        if not rule:
            return handler._series_query(
                conn, item["metric"], start, end, item.get("tags", []), bucket, "minmax"
            )
        if rule["operation"] == "subtract":
            return paired_headroom.read_pairs(
                handler, conn, tiles, start, end, chart["view"] != "overview"
            )[0]

        # Derive on native timestamps before sampling. Keep only one day of
        # inputs at a time, including the trend window at day boundaries.
        def chunks():
            sources = [definitions[key] for key in rule["from"]]
            overlap = 900 if rule["operation"] == "absolute_error_slope" else 0
            for left in range(start, end + 1, 86400):
                if time.monotonic() > deadline:
                    raise TimeoutError
                inputs = [
                    handler._series_query(
                        conn,
                        src["metric"],
                        max(start, left - overlap),
                        min(end, left + 86399),
                        src.get("tags", []),
                    )
                    for src in sources
                ]
                for point in derive(rule["operation"], inputs, deadline):
                    if point[0] >= left:
                        yield point

        return chunks()

    conn.set_progress_handler(lambda: int(time.monotonic() > deadline), 10000)
    try:
        result = []
        for item in selected:
            gap = item["gap"] if item.get("derive") else max(item["gap"], bucket * 2)
            points = load(item)
            if item.get("derive"):
                # Bound retained points without connecting disjoint segments.
                extrema = {}
                prior = None
                for ts, value in points:
                    slot = ts // bucket
                    if slot not in extrema:
                        extrema[slot] = [(ts, value), (ts, value), False]
                    pair = extrema[slot]
                    pair[0] = min(pair[0], (ts, value), key=lambda p: p[1])
                    pair[1] = max(pair[1], (ts, value), key=lambda p: p[1])
                    pair[2] |= prior is not None and ts - prior > gap
                    prior = ts
                points = []
                for low, high, broken in extrema.values():
                    for point in sorted({low, high}):
                        if broken:
                            points.append((point[0], math.nan))
                        points.append(point)
                gap = max(gap, bucket * 2)
            result.append((item, points, gap))
        return result
    finally:
        conn.set_progress_handler(None, 0)


def render(title, description, series=None, start=None, end=None, unit=None):
    from textwrap import wrap

    from PIL import Image, ImageDraw, ImageFont

    image = Image.new("RGB", (1200, 630), "#0c1626")
    draw = ImageDraw.Draw(image)
    light, muted, accent = "#eef5ff", "#aec1d9", "#53e0c4"

    def label(x, y, text, size, color=light, anchor="la", width=1100):
        font = ImageFont.load_default(size)
        while font.getlength(text) > width and size > 12:
            size -= 1
            font = ImageFont.load_default(size)
        draw.text((x, y), text, font=font, fill=color, anchor=anchor)

    draw.line([(50, 54), (68, 54), (79, 31), (92, 71), (104, 46), (111, 54), (124, 54)], accent, 5)
    label(142, 37, "ERCOT GRID DASHBOARD", 25, accent)
    label(1150, 37, "ercot.tarazevits.io", 24, muted, "ra")
    if series is None:
        draw.line((50, 114, 1150, 114), "#2d4259", 2)
        label(50, 169, title, 74)
        for i, line in enumerate(wrap(description, 55)):
            label(50, 288 + i * 52, line, 36, muted)
        label(50, 537, "Texas electricity  /  Live & historical data", 28, accent)
    else:
        label(50, 85, title, 44)
        label(50, 145, description + "   /   " + unit, 24, muted)
        values = [val for _, rows, _ in series for _, val in rows if math.isfinite(val)]
        if values:
            lo, hi = min(values), max(values)
            pad = (hi - lo) * 0.08 or max(abs(lo) * 0.01, 0.001)
            lo, hi = lo - pad, hi + pad
            for i in range(5):
                y = 200 + i * 68
                draw.line((152, y, 1148, y), "#28394f", 2)
                label(137, y, f"{hi - i * (hi - lo) / 4:,.6g}", 20, muted, "rm", 120)
            for i in range(6):
                ts = start + (end - start) * i / 5
                fmt = "%b %d" if end - start >= 5 * 86400 else "%H:%M"
                label(152 + 996 * i / 5, 498, date(ts, fmt), 21, muted, "mm")
            for s, rows, gap in series:
                previous = None
                for ts, val in rows:
                    if not math.isfinite(val):
                        previous = None
                        continue
                    x = 152 + (ts - start) * 996 / (end - start)
                    y = 200 + (hi - val) * 272 / (hi - lo)
                    if previous and ts - previous[0] <= gap:
                        draw.line((previous[1], previous[2], x, y), s["color"], 4)
                    else:
                        draw.ellipse((x - 2, y - 2, x + 2, y + 2), fill=s["color"])
                    previous = (ts, x, y)
        else:
            label(600, 340, "No observations for this time range", 32, muted, "mm")
        columns = min(4, math.ceil(len(series) / 2)) if len(series) > 3 else len(series)
        for i, (s, rows, _) in enumerate(series):
            x, y = 50 + i % columns * (1100 / columns), 544 + i // columns * 39
            draw.ellipse((x, y + 7, x + 14, y + 21), fill=s["color"])
            label(x + 24, y, s["label"] + ("" if rows else " (no data)"), 23, width=1100 / columns - 37)
    output = io.BytesIO()
    image.save(output, "PNG")
    return output.getvalue()


def serve(handler, parsed, root, get_db, tiles):
    path = parsed.path
    if path not in ("/", "/index.html", "/sitemap.xml", "/robots.txt") and not path.startswith(
        "/share/"
    ):
        return False

    def send(body, kind="text/plain", status=200, cache="public, max-age=300"):
        data = body if isinstance(body, bytes) else body.encode()
        handler.send_response(status)
        handler.send_header(
            "Content-Type", kind if isinstance(body, bytes) else kind + "; charset=utf-8"
        )
        handler.send_header("Cache-Control", cache if status == 200 else "no-store")
        handler.send_header("Content-Length", str(len(data)))
        handler.end_headers()
        if handler.command != "HEAD":
            handler.wfile.write(data)
        return True

    if path == "/robots.txt":
        return send(f"User-agent: *\nDisallow: /api/\nSitemap: {ORIGIN}/sitemap.xml\n")
    try:
        config = catalog(root)
    except FileNotFoundError:
        return False
    views = config["views"]
    if path == "/sitemap.xml":
        entries = "".join(
            f"<url><loc>{ORIGIN}{view_path(k)}</loc></url>" for k in views if k != "diagnostics"
        )
        return send(
            f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{entries}</urlset>',
            "application/xml",
        )
    if path in ("/", "/index.html"):
        key = parse_qs(parsed.query).get("view", ["overview"])[0]
        return send(
            dashboard(root, views, key if key in views else "overview"), "text/html", cache="no-cache"
        )
    card = re.fullmatch(r"/share/cards/([a-z-]+)\.png", path)
    if card and card[1] in views:
        view = views[card[1]]
        return send(
            view_card(
                view["label"] if card[1] != "overview" else "Texas power grid",
                view["description"] if card[1] != "overview" else DESCRIPTION,
            ),
            "image/png",
        )
    args = selection(path, config["charts"])
    if args is None:
        return send("not_found", status=404)
    chart, selected, start, end, link, image = args
    if not image:
        return send(landing(path, chart, selected, start, end, link), "text/html")
    app = handler._app_server()
    key = "share:" + path
    cached = app.cache.get(key)
    if cached is not None:
        return send(cached, "image/png")
    if not app.limiter.allow(handler._client_ip() + ":share", 20):
        return send("rate_limited", status=429)
    generation = app.cache.snapshot_generation()

    def build():
        if not SLOTS.acquire(blocking=False):
            raise TimeoutError
        try:
            rows = series_data(handler, get_db(), tiles, chart, selected, start, end)
            png = render(
                chart["title"], date(start) + "  -  " + date(end), rows, start, end, chart["unit"]
            )
            deps = {s["metric"] for s in chart["series"] if "metric" in s}
            app.cache.set_if_generation(
                key,
                png,
                generation,
                deps,
                {m: (start, end) for m in deps},
                ttl_seconds=300,
                category="share",
            )
            return png
        finally:
            SLOTS.release()

    try:
        return send(app.singleflight.do((key, generation), build)[0], "image/png")
    except (TimeoutError, sqlite3.OperationalError, paired_headroom.TileBackfillIncomplete):
        return send("preview_busy", status=503)


view_card = lru_cache(maxsize=12)(render)
