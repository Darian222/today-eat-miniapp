"""Collect authorized recipe names and links from ordinary public list pages.

Never requests recipe-detail pages or writes source HTML. No recipe content,
authors, descriptions, ingredients, steps, or image addresses are retained.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import hashlib
from html import unescape
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = ROOT / "catalog" / "meishichina-names"
CATEGORIES = ("recai", "liangcai", "tanggeng", "zhushi")
ORIGIN = "https://home.meishichina.com"
RECIPE_PATH = re.compile(r"^/recipe-([1-9]\d*)\.html$")
LIST_PATH = re.compile(
    r"^/recipe/(?:recai|liangcai|tanggeng|zhushi)/(?:page/[1-9]\d*/)?$"
)
USER_AGENT = "TodayEatWhatRecipeNames/1.0 (name-only catalog)"


class ListOnlyRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        destination = urlparse(new_url)
        if destination.hostname != "home.meishichina.com" or not LIST_PATH.fullmatch(destination.path):
            raise ValueError("Public list redirected outside allowed list routes")
        return super().redirect_request(request, response, code, message, headers, new_url)


OPENER = build_opener(ListOnlyRedirects())


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def canonical_recipe_url(value: str) -> str | None:
    parsed = urlparse(urljoin(ORIGIN, value))
    if parsed.hostname != "home.meishichina.com" or not RECIPE_PATH.fullmatch(parsed.path):
        return None
    if parsed.scheme not in ("http", "https") or parsed.port not in (None, 80, 443):
        return None
    return ORIGIN + parsed.path


def clean_name(value: str) -> str:
    name = re.sub(r"\s+", " ", unescape(value)).strip()
    name = re.sub(r"^(?:独家\s*|\d+\s*人收藏\s*)+", "", name)
    name = re.sub(r"(?:的做法步骤|的做法|怎么做好吃|怎么做)$", "", name).strip()
    if not name or len(name) > 60 or name in {"独家", "收藏", "查看详情", "更多"}:
        return ""
    if re.fullmatch(r"[\d\W_]+", name) or "\ufffd" in name:
        return ""
    return name


class NameParser(HTMLParser):
    """Read only textual labels on canonical recipe anchors; ignore all other data."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.current: tuple[str, list[str]] | None = None
        self.items: list[dict[str, str]] = []
        self.title = ""
        self.in_title = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "title":
            self.in_title = True
        if tag == "a":
            address = canonical_recipe_url(dict(attrs).get("href") or "")
            self.current = (address, []) if address else None

    def handle_data(self, value: str) -> None:
        if self.in_title:
            self.title += value
        if self.current:
            self.current[1].append(value)

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self.in_title = False
        if tag == "a" and self.current:
            address, pieces = self.current
            name = clean_name("".join(pieces))
            if name:
                self.items.append({"name": name, "sourceUrl": address})
            self.current = None


def payload(items: list[dict[str, str]]) -> dict:
    return {"source": "美食天下", "authorizationScope": "recipe-name-only", "items": items}


def content_hash(value: object) -> str:
    encoded = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def write_json(path: Path, value: object) -> None:
    path.write_bytes((json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


def retry_wait(error: HTTPError, attempt: int) -> float:
    delay = error.headers.get("Retry-After", "") if error.headers else ""
    if delay.isdigit():
        return max(2.0, float(delay))
    if delay:
        try:
            when = parsedate_to_datetime(delay)
            return max(2.0, (when - datetime.now(timezone.utc)).total_seconds())
        except (ValueError, TypeError):
            pass
    return 10.0 * (2**attempt)


def download(args: argparse.Namespace) -> dict:
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, str]] = []
    names: set[str] = set()
    urls: set[str] = set()
    requests: list[dict] = []
    last_finished = 0.0
    stopped = "request-limit"
    blocked_categories: set[str] = set()
    started = utc_now()
    schedule = [
        (category, page)
        for page in range(1, 6)
        for category in CATEGORIES
    ]

    def save() -> dict:
        document = payload(items)
        manifest = {
            "source": document["source"],
            "startedAt": started,
            "updatedAt": utc_now(),
            "authorization": {
                "basis": "用户确认已取得授权",
                "scope": "recipe-name-only",
                "allowedFields": ["name", "sourceUrl"],
                "allowedUse": "展示菜谱名称及原文链接",
            },
            "policy": {
                "recipeDetailRequests": 0,
                "rawHtmlStored": False,
                "requestMode": "ordinary-public-list-pages",
                "minimumIntervalSeconds": 2,
                "maximumRequests": args.max_requests,
                "maximumNames": args.max_names,
                "deduplication": "菜名去除空白及大小写差异后、规范原文URL分别去重",
                "cuisine": "不把列表品类当作菜系，不采集或推断菜系",
                "uncollected": "描述、作者、食材、步骤、图片和营养值均不采集",
            },
            "requestCount": len(requests),
            "recipeCount": len(items),
            "namesSha256": content_hash(document),
            "stopReason": stopped,
            "requests": requests,
            "failures": [entry for entry in requests if "error" in entry],
        }
        write_json(output / "names.json", document)
        write_json(output / "manifest.json", manifest)
        return manifest

    stop_all = False
    for category, page in schedule:
        if stop_all or len(requests) >= args.max_requests or len(items) >= args.max_names:
            break
        if category in blocked_categories:
            continue
        path = f"/recipe/{category}/" + (f"page/{page}/" if page > 1 else "")
        if not LIST_PATH.fullmatch(path):
            raise ValueError("Only the four ordinary recipe-list routes are permitted")
        address = ORIGIN + path
        for attempt in range(2):
            if len(requests) >= args.max_requests:
                break
            time.sleep(max(0.0, 2.0 - (time.monotonic() - last_finished)))
            entry = {"url": address, "requestedAt": utc_now(), "attempt": attempt + 1}
            requests.append(entry)
            delay = None
            try:
                request = Request(address, headers={"User-Agent": USER_AGENT})
                with OPENER.open(request, timeout=25) as response:
                    final = urlparse(response.url)
                    if final.hostname != "home.meishichina.com" or not LIST_PATH.fullmatch(final.path):
                        raise ValueError("Public list redirected outside allowed list routes")
                    entry["status"] = response.status
                    body = response.read(2_000_001)
                    if len(body) > 2_000_000:
                        raise ValueError("Public list page exceeds the 2 MB limit")
                    html = body.decode(response.headers.get_content_charset() or "utf-8")
                parser = NameParser()
                parser.feed(html)
                del html, body
                if re.search(r"验证码|安全验证|访问验证|人机验证|captcha|access denied", parser.title, re.I):
                    raise ValueError("Public page requires verification; stopped without bypass")
                if not parser.items:
                    raise ValueError("No textual recipe names on this public list page")
                page_items = []
                page_urls = set()
                for item in parser.items:
                    if item["sourceUrl"] not in page_urls:
                        page_items.append(item)
                        page_urls.add(item["sourceUrl"])
                entry["count"] = len(page_items)
                entry["namesSha256"] = content_hash(page_items)
                before = len(items)
                for item in page_items:
                    key = re.sub(r"\s+", "", item["name"]).casefold()
                    if key in names or item["sourceUrl"] in urls:
                        continue
                    if len(items) >= args.max_names:
                        break
                    items.append(item)
                    names.add(key)
                    urls.add(item["sourceUrl"])
                entry["addedCount"] = len(items) - before
                print(json.dumps({"url": address, "count": entry["count"], "added": entry["addedCount"], "total": len(items)}, ensure_ascii=False), flush=True)
                break
            except HTTPError as error:
                entry.update({"status": error.code, "error": f"HTTP {error.code}", "count": 0})
                if error.code in (401, 403):
                    stopped = "public-access-restricted"
                    stop_all = True
                elif error.code == 429 or 500 <= error.code < 600:
                    delay = retry_wait(error, attempt)
                    entry["retryAfterSeconds"] = delay
                    if attempt or len(requests) >= args.max_requests:
                        blocked_categories.add(category)
                else:
                    blocked_categories.add(category)
            except (URLError, TimeoutError, UnicodeError) as error:
                entry.update({"error": type(error).__name__, "count": 0})
                delay = 10.0 * (2**attempt)
                if attempt:
                    blocked_categories.add(category)
            except ValueError as error:
                entry.update({"error": str(error), "count": 0})
                blocked_categories.add(category)
                if "verification" in str(error) or "redirected" in str(error):
                    stopped = "public-access-restricted"
                    stop_all = True
            finally:
                last_finished = time.monotonic()
                entry["completedAt"] = utc_now()
                save()
            if stop_all or category in blocked_categories or delay is None:
                break
            if delay > 60:
                # Do not sleep through a long Retry-After or request again early.
                stopped = "retry-after-deferred"
                stop_all = True
                break
            time.sleep(delay)
    if len(items) >= args.max_names:
        stopped = "name-limit"
    elif not stop_all and len(requests) < args.max_requests:
        stopped = "available-list-pages-finished"
    result = save()
    print(json.dumps({"recipeCount": len(items), "requestCount": len(requests), "stopReason": stopped, "namesSha256": result["namesSha256"]}, ensure_ascii=False), flush=True)
    return result


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--max-requests", type=int, default=20)
    parser.add_argument("--max-names", type=int, default=500)
    args = parser.parse_args()
    if not 1 <= args.max_requests <= 20 or not 1 <= args.max_names <= 500:
        parser.error("max-requests must be 1–20 and max-names must be 1–500")
    download(args)


if __name__ == "__main__":
    main()
