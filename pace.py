"""python3 pace.py [hours] name=transcript ...: per helper, over the last hours: time, share waiting for tools, share thinking and writing, steps, tokens (written / read new / read again from cache), context now."""
import json, sys, time, datetime as d
P = lambda s: d.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()
a = sys.argv[1:]; H = float(a.pop(0)) if a and '=' not in a[0] else 1.; now = time.time()
print(f"{'helper':12} {'minutes':>7} {'waiting':>8} {'thinking':>9} {'steps':>6} {'written':>9} {'read new':>9} {'from cache':>11} {'context':>8}")
for n, f in (x.split('=', 1) for x in a):
    use, spans, seen, first, last, ctx = {}, [], {}, None, None, 0
    for l in open(f):
        try: e = json.loads(l)
        except ValueError: continue
        t, m = e.get('timestamp'), e.get('message') or {}
        if not t or P(t) < now - H * 3600: continue
        t = P(t); first = first or t; last = t; u = m.get('usage')
        if u and m.get('id'):
            seen[m['id']] = (u.get('output_tokens', 0), u.get('input_tokens', 0) + u.get('cache_creation_input_tokens', 0), u.get('cache_read_input_tokens', 0)); ctx = sum(seen[m['id']][1:])
        for b in m.get('content') if isinstance(m.get('content'), list) else []:
            if b.get('type') == 'tool_use': use[b['id']] = t
            if b.get('type') == 'tool_result' and b.get('tool_use_id') in use: spans.append((use.pop(b['tool_use_id']), t))
    if not first: print(f"{n:12} nothing"); continue
    tot = end = 0
    for x, y in sorted(spans):
        x = max(x, end)
        if y > x: tot += y - x; end = y
    s = max(1, last - first); k = [sum(v[i] for v in seen.values()) for i in range(3)]
    print(f"{n:12} {s/60:7.0f} {100*tot/s:7.0f}% {100-100*tot/s:8.0f}% {len(spans):6} {k[0]/1e3:8.0f}k {k[1]/1e3:8.0f}k {k[2]/1e6:10.1f}M {ctx/1e3:7.0f}k")
