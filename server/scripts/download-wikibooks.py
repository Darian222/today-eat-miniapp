#!/usr/bin/env python3
"""Download publicly licensed Chinese Wikibooks cookbook source revisions.

This only reads the official Wikimedia Action API. It downloads text, not
images, and does not publish recipes or modify the application's database.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path


API_URL = "https://zh.wikibooks.org/w/api.php"
SITE_URL = "https://zh.wikibooks.org"
PREFIXES = ("食谱/", "食譜/")
USER_AGENT = (
    "TodayFoodRecipeCatalog/1.0 "
    "(read-only Chinese Wikibooks cookbook source importer; Python urllib)"
)


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    temporary.replace(path)


class WikimediaReader:
    def __init__(self, interval: float, timeout: int) -> None:
        self.interval = max(0.5, interval)
        self.timeout = timeout
        self.last_request = 0.0
        self.request_count = 0

    def query(self, **parameters: object) -> dict:
        parameters = {
            "action": "query",
            "format": "json",
            "formatversion": 2,
            "maxlag": 5,
            **parameters,
        }
        url = API_URL + "?" + urllib.parse.urlencode(parameters)
        last_error: Exception | None = None
        for attempt in range(3):
            delay = self.interval - (time.monotonic() - self.last_request)
            if delay > 0:
                time.sleep(delay)
            request = urllib.request.Request(
                url,
                headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
            )
            self.last_request = time.monotonic()
            self.request_count += 1
            try:
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
                    result = json.loads(response.read().decode("utf-8"))
                if "error" in result:
                    api_error = result["error"]
                    if api_error.get("code") != "maxlag":
                        raise RuntimeError(f"Wikimedia API error: {api_error}")
                    raise OSError(f"Wikimedia replication lag: {api_error}")
                return result
            except urllib.error.HTTPError as error:
                if error.code not in (429, 500, 502, 503, 504):
                    raise
                last_error = error
                retry_after = error.headers.get("Retry-After", "")
                time.sleep(min(60, int(retry_after)) if retry_after.isdigit() else 10 * (attempt + 1))
            except (OSError, ValueError) as error:
                last_error = error
                time.sleep(2 ** (attempt + 1))
        raise RuntimeError(f"Public API request failed after 3 attempts: {last_error}")


def list_pages(reader: WikimediaReader, prefix: str) -> list[dict]:
    found = []
    continuation = {}
    while True:
        result = reader.query(
            list="allpages",
            apnamespace=0,
            apprefix=prefix,
            apfilterredir="nonredirects",
            aplimit=500,
            **continuation,
        )
        found.extend(result.get("query", {}).get("allpages", []))
        continuation = result.get("continue", {})
        if not continuation:
            return found


def fetch_batch(reader: WikimediaReader, pages: list[dict]) -> list[dict]:
    collected: dict[int, dict] = {}
    continuation = {}
    while True:
        result = reader.query(
            pageids="|".join(str(page["pageid"]) for page in pages),
            prop="revisions|categories|info",
            rvprop="ids|timestamp|content|sha1",
            rvslots="main",
            inprop="url",
            cllimit=500,
            **continuation,
        )
        for page in result.get("query", {}).get("pages", []):
            page_id = page["pageid"]
            if page_id not in collected:
                collected[page_id] = page
            else:
                collected[page_id].setdefault("categories", []).extend(page.get("categories", []))
                if page.get("revisions"):
                    collected[page_id]["revisions"] = page["revisions"]
        continuation = result.get("continue", {})
        if not continuation:
            return list(collected.values())


def raw_record(page: dict) -> dict:
    if page.get("missing") or page.get("invalid"):
        raise ValueError("Page unavailable in the public API")
    revisions = page.get("revisions", [])
    if not revisions:
        raise ValueError("No public revision")
    revision = revisions[0]
    slot = revision.get("slots", {}).get("main", {})
    text = slot.get("content")
    if not isinstance(text, str):
        raise ValueError("No public wikitext content")
    revision_id = revision["revid"]
    return {
        "pageid": page["pageid"],
        "title": page["title"],
        "revid": revision_id,
        "parentid": revision.get("parentid"),
        "timestamp": revision["timestamp"],
        "sourceUrl": page.get("canonicalurl") or page.get("fullurl"),
        "revisionUrl": f"{SITE_URL}/w/index.php?oldid={revision_id}",
        "historyUrl": f"{SITE_URL}/w/index.php?title={urllib.parse.quote(page['title'])}&action=history",
        "contentModel": slot.get("contentmodel", page.get("contentmodel")),
        "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
        "sourceSha1": revision.get("sha1"),
        "categories": sorted({category["title"] for category in page.get("categories", [])}),
        "text": text,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--interval", type=float, default=2.0, help="Minimum seconds between public API requests (at least 0.5)")
    parser.add_argument("--timeout", type=int, default=30, help="Per-request timeout in seconds")
    parser.add_argument("--resume", action="store_true", help="Reuse already downloaded source snapshots and only fetch missing candidates")
    arguments = parser.parse_args()
    output_dir = Path(__file__).resolve().parent.parent / "catalog" / "wikibooks"
    started_at = now()
    reader = WikimediaReader(arguments.interval, arguments.timeout)
    site_info = reader.query(meta="siteinfo", siprop="general|rightsinfo")["query"]
    write_json(output_dir / "raw" / "siteinfo.json", site_info)

    candidates: dict[int, dict] = {}
    prefix_counts = {}
    failures = []
    for prefix in PREFIXES:
        try:
            found = list_pages(reader, prefix)
            prefix_counts[prefix] = len(found)
            for page in found:
                candidates[page["pageid"]] = page
        except Exception as error:
            failures.append({"prefix": prefix, "stage": "list", "error": str(error)})

    pages = sorted(candidates.values(), key=lambda page: page["pageid"])
    existing_path = output_dir / "raw" / "pages.json"
    cached = json.loads(existing_path.read_text(encoding="utf-8")) if arguments.resume and existing_path.exists() else []
    records = [record for record in cached if record["pageid"] in candidates]
    cached_ids = {record["pageid"] for record in records}
    pending = [page for page in pages if page["pageid"] not in cached_ids]
    for offset in range(0, len(pending), 20):
        batch = pending[offset:offset + 20]
        try:
            downloaded = {page["pageid"]: page for page in fetch_batch(reader, batch)}
        except Exception as error:
            failures.extend({"pageid": page["pageid"], "title": page["title"], "stage": "download", "error": str(error)} for page in batch)
            continue
        for page in batch:
            try:
                records.append(raw_record(downloaded[page["pageid"]]))
            except Exception as error:
                failures.append({"pageid": page["pageid"], "title": page["title"], "stage": "revision", "error": str(error)})
        print(f"Downloaded {len(records)}/{len(pages)} source revisions", flush=True)

    records.sort(key=lambda page: page["pageid"])
    write_json(output_dir / "raw" / "pages.json", records)
    write_json(output_dir / "failures.json", failures)
    manifest = {
        "source": "Chinese Wikibooks cookbook",
        "siteUrl": SITE_URL,
        "apiEndpoint": API_URL,
        "startedAt": started_at,
        "completedAt": now(),
        "status": "complete" if not failures else "incomplete",
        "prefixes": list(PREFIXES),
        "prefixCandidateCounts": prefix_counts,
        "redirectsIncluded": False,
        "uniqueCandidateCount": len(candidates),
        "downloadedPageCount": len(records),
        "failedCount": len(failures),
        "requestCount": reader.request_count,
        "rightsInfo": site_info.get("rightsinfo", {}),
        "license": "CC BY-SA 4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
        "pageSelection": "All non-redirect main-namespace titles beginning with 食谱/ or 食譜/; source candidates include non-recipe, foreign-cuisine, and incomplete pages. No recipe import or publication is performed.",
        "mediaIncluded": False,
        "rawDataPath": "raw/pages.json",
        "sourceDigestSha256": hashlib.sha256("\n".join(f"{page['pageid']}:{page['revid']}:{page['sha256']}" for page in records).encode("utf-8")).hexdigest(),
    }
    write_json(output_dir / "download-manifest.json", manifest)
    print(json.dumps({"downloaded": len(records), "candidates": len(candidates), "failures": len(failures), "prefixCounts": prefix_counts, "output": str(output_dir)}, ensure_ascii=True), flush=True)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
