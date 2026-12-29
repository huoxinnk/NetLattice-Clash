#!/usr/bin/env python3
"""Probe a running mihomo v1.19.36 REST API (research-only, Windows).

Saves raw responses under research/api-samples/ and prints a compact summary.
Run after starting mihomo with research/yaml/api-test.yaml on 127.0.0.1:19090.

    python research/probe_mihomo_api.py
"""

from __future__ import annotations

import base64
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

RESEARCH = Path(__file__).resolve().parent
SAMPLES = RESEARCH / "api-samples"
BASE = "http://127.0.0.1:19090"
SECRET = "research-secret"
DELAY_URL = "https://www.gstatic.com/generate_204"
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
results = []


def req(method: str, path: str, body=None, auth: bool = True, timeout: float = 30):
    headers = {"Accept": "application/json"}
    if auth:
        headers["Authorization"] = "Bearer " + SECRET
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    started = time.time()
    try:
        with OPENER.open(request, timeout=timeout) as resp:
            raw = resp.read()
            status = resp.status
    except urllib.error.HTTPError as e:
        raw = e.read()
        status = e.code
    elapsed = (time.time() - started) * 1000
    text = raw.decode("utf-8", "replace")
    try:
        parsed = json.loads(text) if text.strip() else None
    except json.JSONDecodeError:
        parsed = text
    return status, parsed, text, elapsed


def save(name: str, status, parsed, text, elapsed):
    (SAMPLES / name).write_text(
        json.dumps({"request": name, "http_status": status, "elapsed_ms": round(elapsed, 1),
                    "body": parsed if parsed is not None else text}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8")


def summarize_proxy(p):
    if not isinstance(p, dict):
        return p
    keep = {k: p.get(k) for k in ("name", "type", "now", "all", "alive", "history", "extra", "fixed",
                                  "testUrl", "expectedStatus", "udp", "uot", "xudp", "tfo", "mptcp",
                                  "smux", "interface", "routing-mark", "provider-name", "dialer-proxy",
                                  "emptyFallback", "hidden", "icon", "alive") if k in p}
    return keep


def main():
    SAMPLES.mkdir(exist_ok=True)
    # 1. /version
    st, js, tx, ms = req("GET", "/version")
    save("01-version.json", st, js, tx, ms)
    print(f"GET /version -> {st} {js} ({ms:.0f}ms)")

    # 2. /configs
    st, js, tx, ms = req("GET", "/configs")
    save("02-configs.json", st, js, tx, ms)
    print(f"GET /configs -> {st} keys={sorted(js.keys()) if isinstance(js, dict) else '?'}")
    if isinstance(js, dict):
        print("  mode=", js.get("mode"), "mixed-port=", js.get("mixed-port"), "port=", js.get("port"),
              "allow-lan=", js.get("allow-lan"), "bind-address=", js.get("bind-address"),
              "external-controller=", js.get("external-controller"), "ipv6=", js.get("ipv6"),
              "tun=", json.dumps(js.get("tun"), ensure_ascii=False)[:600])
        print("  dns=", json.dumps(js.get("dns"), ensure_ascii=False)[:300])

    # 3. initial GLOBAL
    st, js, tx, ms = req("GET", "/proxies/GLOBAL")
    save("03-proxies-GLOBAL-initial.json", st, js, tx, ms)
    print(f"GET /proxies/GLOBAL (initial) -> {st} {json.dumps(summarize_proxy(js), ensure_ascii=False)} ({ms:.0f}ms)")

    # 4. all proxies
    st, js, tx, ms = req("GET", "/proxies")
    save("04-proxies.json", st, js, tx, ms)
    if isinstance(js, dict):
        pm = js.get("proxies", {})
        print(f"GET /proxies -> {st} count={len(pm)} keys={sorted(pm.keys())}")
        for name in sorted(pm):
            p = pm[name]
            print(f"  [{name}] type={p.get('type')} now={p.get('now')} all={p.get('all')} "
                  f"alive={p.get('alive')} history={p.get('history')}")

    # 5. individual proxy/group
    for i, name in enumerate(["节点A", "自动选择", "节点选择", "DIRECT", "COMPATIBLE", "REJECT", "GLOBAL"]):
        st, js, tx, ms = req("GET", "/proxies/" + urllib.parse.quote(name))
        save(f"05-proxies-{i}-{name}.json", st, js, tx, ms)
        print(f"GET /proxies/{name} -> {st} {json.dumps(summarize_proxy(js), ensure_ascii=False)}")

    # 6. PUT GLOBAL -> Chinese group name
    st, js, tx, ms = req("PUT", "/proxies/GLOBAL", {"name": "节点选择"})
    save("06-put-GLOBAL-group.json", st, js, tx, ms)
    print(f"PUT /proxies/GLOBAL {{'name':'节点选择'}} -> {st} body={tx!r} ({ms:.0f}ms)")
    st, js, tx, ms = req("GET", "/proxies/GLOBAL")
    save("07-proxies-GLOBAL-after-group.json", st, js, tx, ms)
    print(f"  after: now={js.get('now') if isinstance(js, dict) else js}")

    # 7. PUT GLOBAL -> node name
    st, js, tx, ms = req("PUT", "/proxies/GLOBAL", {"name": "节点A"})
    save("08-put-GLOBAL-node.json", st, js, tx, ms)
    print(f"PUT /proxies/GLOBAL {{'name':'节点A'}} -> {st} body={tx!r} ({ms:.0f}ms)")
    st, js, tx, ms = req("GET", "/proxies/GLOBAL")
    save("09-proxies-GLOBAL-after-node.json", st, js, tx, ms)
    print(f"  after: now={js.get('now') if isinstance(js, dict) else js}")

    # 8. PUT invalid / builtin
    for i, name in enumerate(["不存在", "DIRECT", "COMPATIBLE", "自动选择"]):
        st, js, tx, ms = req("PUT", "/proxies/GLOBAL", {"name": name})
        save(f"10-put-GLOBAL-{i}-{name}.json", st, js, tx, ms)
        print(f"PUT /proxies/GLOBAL {{'name':'{name}'}} -> {st} body={tx!r}")
    st, js, tx, ms = req("GET", "/proxies/GLOBAL")
    print(f"  after builtin tests: now={js.get('now') if isinstance(js, dict) else js}")
    # restore node
    req("PUT", "/proxies/GLOBAL", {"name": "节点A"})

    # 9. auth failures
    st, js, tx, ms = req("GET", "/version", auth=False)
    save("11-version-no-auth.json", st, js, tx, ms)
    print(f"GET /version (no auth) -> {st} body={tx!r}")
    st, js, tx, ms = req("GET", "/proxies/GLOBAL", auth=False)
    save("12-GLOBAL-no-auth.json", st, js, tx, ms)
    print(f"GET /proxies/GLOBAL (no auth) -> {st} body={tx!r}")

    # 10. /group/GLOBAL/delay with the contract URL/timeout
    q = "/group/GLOBAL/delay?" + urllib.parse.urlencode({"url": DELAY_URL, "timeout": 3000})
    st, js, tx, ms = req("GET", q, timeout=30)
    save("13-group-GLOBAL-delay-3000.json", st, js, tx, ms)
    print(f"GET /group/GLOBAL/delay?url=gstatic&timeout=3000 -> {st} ({ms:.0f}ms) body={tx[:800]!r}")

    # 11. delay with short timeout / all-failure URL
    q = "/group/GLOBAL/delay?" + urllib.parse.urlencode({"url": "http://127.0.0.1:1/", "timeout": 1500})
    st, js, tx, ms = req("GET", q, timeout=30)
    save("14-group-GLOBAL-delay-allfail.json", st, js, tx, ms)
    print(f"GET /group/GLOBAL/delay?url=http://127.0.0.1:1/&timeout=1500 -> {st} ({ms:.0f}ms) body={tx[:800]!r}")

    # 12. missing timeout -> 400
    st, js, tx, ms = req("GET", "/group/GLOBAL/delay?url=" + urllib.parse.quote(DELAY_URL, safe=""))
    save("15-group-GLOBAL-delay-missing-timeout.json", st, js, tx, ms)
    print(f"GET /group/GLOBAL/delay (no timeout) -> {st} body={tx!r}")

    # 13. group delay for a non-group proxy name
    st, js, tx, ms = req("GET", "/group/" + urllib.parse.quote("节点A") + "/delay?" + urllib.parse.urlencode({"url": DELAY_URL, "timeout": 1000}))
    save("16-group-node-delay.json", st, js, tx, ms)
    print(f"GET /group/节点A/delay -> {st} body={tx!r}")

    # 14. node delay endpoint
    st, js, tx, ms = req("GET", "/proxies/" + urllib.parse.quote("节点A") + "/delay?" + urllib.parse.urlencode({"url": DELAY_URL, "timeout": 1000}))
    save("17-proxies-nodeA-delay.json", st, js, tx, ms)
    print(f"GET /proxies/节点A/delay -> {st} ({ms:.0f}ms) body={tx!r}")
    st, js, tx, ms = req("GET", "/proxies/" + urllib.parse.quote("节点A"))
    save("18-proxies-nodeA-after-delay.json", st, js, tx, ms)
    print(f"GET /proxies/节点A after delay -> alive={js.get('alive') if isinstance(js, dict) else '?'} "
          f"history={js.get('history') if isinstance(js, dict) else '?'}")

    # 15. unknown proxy
    st, js, tx, ms = req("GET", "/proxies/" + urllib.parse.quote("不存在"))
    save("19-unknown-proxy.json", st, js, tx, ms)
    print(f"GET /proxies/不存在 -> {st} body={tx!r}")

    # 16. PUT a selector group's own selection (not GLOBAL)
    st, js, tx, ms = req("PUT", "/proxies/" + urllib.parse.quote("节点选择"), {"name": "节点B"})
    save("20-put-group-node-select.json", st, js, tx, ms)
    print(f"PUT /proxies/节点选择 {{'name':'节点B'}} -> {st} body={tx!r}")
    st, js, tx, ms = req("GET", "/proxies/" + urllib.parse.quote("节点选择"))
    print(f"  after: now={js.get('now') if isinstance(js, dict) else js}")

    # 17. hanging URL: does timeout bound group delay and how is it reported?
    st, js, tx, ms = req("GET", "/group/GLOBAL/delay?" + urllib.parse.urlencode({"url": "http://10.255.255.1:81/", "timeout": 1500}), timeout=30)
    save("21-group-GLOBAL-delay-hang.json", st, js, tx, ms)
    print(f"GET /group/GLOBAL/delay?url=http://10.255.255.1:81/&timeout=1500 -> {st} ({ms:.0f}ms) body={tx[:300]!r}")

    # 18. cache.db effect: GLOBAL selected is remembered across reload? (documented separately)
    print("\nAll raw samples in", SAMPLES)


if __name__ == "__main__":
    main()
