#!/usr/bin/env python3
"""Builds review.html and COVERAGE.md from the profiles in this folder.
  build.py                  both files, after a check that every profile is complete
  build.py --prompts DIR    also writes each role's prompt (role + shared, above the JUDGE line) to DIR
"""
import html, os, re, sys
D = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(os.path.dirname(D))
OLD = ['lead', 'builder', 'breaker', 'critic', 'challenger', 'teacher', 'reference', 'speed', 'flow-watcher']
NEW = ['reviewer', 'reader', 'designer']
NAMES = {'flow-watcher': 'Flow watcher'}
rd = lambda p: open(p, encoding='utf-8').read()
nm = lambda r: NAMES.get(r, r.capitalize())

def split(t):
    fm, body = '', t
    if t.startswith('---\n'): _, fm, body = t.split('---\n', 2)
    prompt, rest = body.split('<!-- JUDGE -->'); judge, rev = rest.split('<!-- REVIEW -->')
    return fm, prompt.strip(), judge.strip(), rev.strip()

def sections(t):
    out, cur = {}, ''
    for l in t.splitlines():
        if l.startswith('## '): cur = l[3:]; out[cur] = ''
        else: out[cur] = out.get(cur, '') + l + '\n'
    return {k: v.strip() for k, v in out.items()}

def kpis(judge):
    ks = []
    for b in re.split(r'^### ', judge, flags=re.M)[1:]:
        head, *ls = b.strip().splitlines()
        ks.append((head, {a: b if a == 'Measured' else b[:1].upper() + b[1:] for a, b in (re.match(r'- ([\w ]+): (.*)', l).groups() for l in ls if l.strip())}))
    return ks

FIELDS = ['Measured', 'How', 'Poor', 'Good', 'Excellent', 'Judge', 'Evidence', 'Gaming', 'Known so far']
def find(sec, start): return next((v for k, v in sec.items() if k.startswith(start)), None)

def check(r, t):
    fm, p, j, _ = split(t); s = sections(p); bad = []
    want = ['Minimum requirements', 'Rules for'] if r == 'shared' else ['Purpose', 'When', 'Primary goal', 'Secondary goals',
        'What you do', 'What you own', 'Minimum requirements', 'What you are judged on', 'What you hand over', 'Never']
    bad += [w for w in want if not find(s, w)]
    ks = kpis(j); lo, hi = (2, 2) if r == 'shared' else (3, 5)
    if not lo <= len(ks) <= hi: bad.append(f'{len(ks)} measures')
    bad += [f'{k}: {f}' for k, v in ks for f in FIELDS if f not in v]
    bad += [f'{k}: measured "{v.get("Measured")}"' for k, v in ks if v.get('Measured') not in ('now', 'small tool', 'rubric')]
    if r != 'shared' and 'Guard:' not in ''.join(v['Gaming'] for _, v in ks): bad.append('no guard')
    if bad: sys.exit(f'{r}.md is incomplete: ' + '; '.join(bad))

# ---- markdown, as much as these files use
def inl(s):
    s = html.escape(s, quote=False)
    s = re.sub(r'`([^`]+)`', r'<code>\1</code>', s)
    s = re.sub(r'\*\*(.+?)\*\*', r'<b>\1</b>', s)
    s = re.sub(r'(?<!\w)\*([^*]+)\*', r'<i>\1</i>', s)
    return re.sub(r'\[([^\]]+)\]\((https://[^)]+)\)', r'<a href="\2">\1</a>', s)
def md(t):
    out, lst, tab, para = [], None, [], []
    def flush():
        nonlocal lst, tab, para
        if para: out.append('<p>' + inl(' '.join(para)) + '</p>'); para = []
        if lst: out.append(f'</{lst}>'); lst = None
        if tab:
            rows = [[c.strip() for c in re.split(r'(?<!\\)\|', r.strip().strip('|'))] for r in tab if not re.match(r'^[|\- ]+$', r)]
            out.append('<div class="scroll"><table>' + ''.join('<tr>' + ''.join(f'<{"th" if i == 0 else "td"}>{inl(c)}</{"th" if i == 0 else "td"}>' for c in r) + '</tr>' for i, r in enumerate(rows)) + '</table></div>'); tab = []
    for l in t.splitlines():
        m = re.match(r'(-|\d+\.) (.*)', l)
        if m:
            k = 'ul' if m[1] == '-' else 'ol'
            if lst != k: flush(); lst = k; out.append(f'<{k}>')
            out.append('<li>' + inl(m[2]) + '</li>'); continue
        if l.startswith('|'):
            if not tab: flush()
            tab.append(l); continue
        if re.match(r'#+ ', l): flush(); n = len(l.split()[0]); out.append(f'<h{n+2}>{inl(l[n+1:])}</h{n+2}>'); continue
        if not l.strip(): flush(); continue
        if lst or tab: flush()
        para.append(l)
    flush(); return '\n'.join(out)

BADGE = {'now': 'measurable now', 'small tool': 'needs a small tool', 'rubric': 'judged by rubric'}
def kpi_html(ks):
    h = ''
    for name, v in ks:
        h += f'<div class="kpi"><h4>{inl(name)} <span class="tag {v["Measured"].split()[0]}">{BADGE[v["Measured"]]}</span></h4><p>{inl(v["How"])}</p><dl class="scale">'
        h += ''.join(f'<div class="{c}"><dt>{k}</dt><dd>{inl(v[k])}</dd></div>' for k, c in (('Poor', 'p'), ('Good', 'g'), ('Excellent', 'e')))
        h += '</dl>' + f'<p><b>Judge:</b> {inl(v["Judge"])}. <b>Known so far:</b> {inl(v["Known so far"])}</p>'
        h += f'<details><summary>Evidence, and how it could be gamed</summary><p><b>Evidence:</b> {inl(v["Evidence"])}</p><p><b>Gaming:</b> {inl(v["Gaming"])}</p></details></div>'
    return h

def role_html(r, t):
    fm, p, j, rev = split(t); s = sections(p); ks = kpis(j); h = ''
    rules = re.search(r'^## What you do\n(.*?)(?=^## What you own)', p, re.S | re.M)
    tag = '<span class="tag new">new</span>' if r in NEW else ''
    desc = re.search(r'^description: (.*)$', fm, re.M)
    h += f'<section class="role" id="{r}"><h2>{nm(r)} {tag}</h2><p class="lead">{inl(s["Purpose"])}</p><div class="note">{md(re.sub(r"^# .*", "", rev).strip())}</div>'
    def part(title, start): return f'<h3>{title}</h3>' + md(find(s, start))
    h += '<div class="two"><div>' + part('When to use', 'When') + '</div><div>' + part('Primary goal', 'Primary') + part('Secondary goals, in order', 'Secondary') + '</div></div>'
    n = len(re.findall(r'^- ', rules[1], re.M))
    h += f'<details><summary>What it does: {n} working rules</summary>{md(rules[1])}</details>'
    h += part('What it owns, may decide, must ask', 'What you own') + part('Minimum requirements, yes or no', 'Minimum')
    h += '<h3>Measures</h3>' + kpi_html(ks) + '<div class="two"><div>' + part('Hands over', 'What you hand') + '</div><div>' + part('Never', 'Never') + '</div></div>'
    h += f'<p class="file">File: <code>drafts/roles/{r}.md</code>. How the lead picks it: {inl(desc[1])}</p><a class="up" href="#top">Back to the overview</a></section>'
    return h

# ---- coverage: every bullet of today's files, looked up word for word
CHANGED = {
  'Other helpers may be running.': 'the list of roles gets reviewer, reader and designer; nothing else',
  'Sharing a git repo with other helpers': 'one text for all. Five roles have the longer version with the push rule; three (critic, reference, teacher) have the shorter one. The longer one now holds for everyone who commits, "(your tests too)" became "(tests too)"',
}
MOVED = {'Asked to review instructions': 'also the reason why the Reader exists; until you say yes to that role, it stays with the Critic'}
def coverage(files):
    norm = lambda x: re.sub(r'\s+', ' ', x).strip()
    where = {}
    for r, t in files.items():
        cur = ''
        for l in split(t)[1].splitlines():
            if l.startswith('## '): cur = l[3:]
            elif l.startswith('- '): where.setdefault(norm(l), []).append(f'{r}.md, {cur}')
    tot = {'same': 0, 'changed': 0, 'stays': 0}; out = []
    def row(l, src):
        l = norm(l); short = re.sub(r'\|', '/', l[2:]); short = short if len(short) < 150 else short[:short.rfind(' ', 0, 147)] + ' ...'
        ch = next((v for k, v in CHANGED.items() if l[2:].startswith(k)), None)
        if l in where:
            tot['same'] += 1; extra = next((v for k, v in MOVED.items() if l[2:].startswith(k)), '')
            return f'| {short} | {"; ".join(where[l])} | word for word{"; " + extra if extra else ""} |'
        if ch: tot['changed'] += 1; return f'| {short} | shared.md, Rules for every helper | changed: {ch} |'
        sys.exit(f'A rule of {src} has no place: {l[:120]}')
    T = '\n| Rule (its beginning) | Where it is now | How |\n|-|-|-|\n'
    out.append('## lead.md\n' + T + '\n'.join(row(l, 'lead.md') for l in rd(f'{ROOT}/lead.md').splitlines() if l.startswith('- ')))
    out[-1] += '\n| The opening lines | lead.md, top | changed: the list of roles gets the three new names |'
    shared_seen = {}
    for r in OLD[1:]:
        t = rd(f'{ROOT}/agents/{r}.md'); own, sh = t.split('## Rules for every helper')
        out.append(f'## agents/{r}.md (its own rules)\n' + T + '\n'.join(row(l, r) for l in own.splitlines() if l.startswith('- ')))
        opening = next(l for l in own.split('---\n', 2)[2].splitlines() if l.startswith('You are '))
        assert opening in files[r], r
        for l in sh.splitlines():
            if l.startswith('- '): shared_seen.setdefault(norm(l), []).append(r)
    n0 = dict(tot)
    out.append('## The rules for every helper (today the same text in eight files)\n' + T + '\n'.join(row(l, 'shared') for l in shared_seen))
    w = [l for l in rd(f'{ROOT}/docs/way-of-working.md').splitlines()]
    cur = ''; rows = []
    for l in w:
        if l.startswith('#'): cur = l.lstrip('# ')
        if re.match(r'(- |\d+\. |\| \*\*)', l):
            tot['stays'] += 1; s = norm(re.sub(r'^(- |\|)', '', l)).replace('|', '/')
            rows.append(f'| {s if len(s) < 110 else s[:s.rfind(" ", 0, 107)] + " ..."} | {cur} | stays |')
    out.append('## docs/way-of-working.md\n\nThis document stays as it is: it explains the method and carries the examples. The profiles don\'t replace it. Proposed after your yes: add the new roles to its table of roles, and change "eight roles" in its last part.\n\n| Rule or line | Its heading | How |\n|-|-|-|\n' + '\n'.join(rows))
    head = f'''# Where every rule went

Made by `build.py`, which looks up each rule of the present files word for word in the drafts, and stops when one has no place. Present files: the version this branch started from.

- **{tot["same"]} rules** are in the drafts word for word.
- **{tot["changed"]} rows** are changed; the change is written beside them. They are two rules, one of them in three versions today.
- **{tot["stays"]} lines** of the way-of-working document stay where they are.
- **None was dropped.**
'''
    return head + '\n' + '\n\n'.join(out) + '\n', tot

CSS = '''
:root{--bg:#faf9f6;--card:#fff;--ink:#22252a;--soft:#5b616b;--line:#dcdad3;--acc:#1f5fa8;--accbg:#e8f0fa;--new:#8a3f0b;--newbg:#fdeedd;--p:#a3302a;--g:#7a5b00;--e:#1d6b3f}
@media(prefers-color-scheme:dark){:root{--bg:#16181c;--card:#1f2228;--ink:#e8e9eb;--soft:#a9afb9;--line:#363a43;--acc:#8fbdf2;--accbg:#22324a;--new:#ffbd85;--newbg:#47301d;--p:#ff9d95;--g:#e8c766;--e:#83d6a4}}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:56px}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,sans-serif;overflow-wrap:break-word}
main{max-width:1080px;margin:auto;padding:20px 16px 80px}#ov table{font-size:13.5px;line-height:1.4}#ov td{padding:5px 8px}#ov td:nth-child(4){min-width:300px}@media(min-width:1160px){#ov{width:min(1400px,calc(100vw - 48px));margin-left:50%;transform:translateX(-50%)}}a{color:var(--acc)}
nav{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line);display:flex;gap:4px 14px;overflow-x:auto;padding:10px 16px;white-space:nowrap;font-size:14px}
h1{font-size:28px;line-height:1.2;margin:12px 0}h2{font-size:24px;margin:0 0 8px}h3{font-size:17px;margin:22px 0 6px}h4{font-size:16px;margin:0 0 6px}
p{margin:6px 0 10px}ul,ol{margin:6px 0 10px;padding-left:22px}li{margin:4px 0}code{font-size:.9em;background:var(--accbg);padding:1px 4px;border-radius:4px}
.dec,.role,.box{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px;margin:16px 0}
.dec h3{margin-top:0}.dec ul{list-style:none;padding:0}.dec li{padding:6px 10px;border:1px solid var(--line);border-radius:8px}.dec li.rec{border-color:var(--acc);background:var(--accbg)}
.decs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,440px),1fr));gap:14px}.decs .dec{margin:0}
.lead{font-size:19px}.note{border-left:4px solid var(--acc);background:var(--accbg);padding:6px 14px;border-radius:0 8px 8px 0}
.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr));gap:0 28px}
.tag{display:inline-block;font-size:12px;font-weight:600;padding:1px 8px;border-radius:99px;border:1px solid currentColor;color:var(--soft);vertical-align:middle}
.tag.new{color:var(--new);background:var(--newbg)}.tag.now{color:var(--e)}.tag.small{color:var(--g)}
.kpi{border-top:1px solid var(--line);padding:14px 0 6px}.scale{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:10px;margin:8px 0}
.scale div{border-top:3px solid;padding-top:5px}.scale dt{font-weight:700;font-size:14px}.scale dd{margin:0;color:var(--ink);font-size:15px}.p{color:var(--p)}.g{color:var(--g)}.e{color:var(--e)}
details{margin:12px 0;border:1px solid var(--line);border-radius:8px;padding:8px 12px}summary{cursor:pointer;font-weight:600;color:var(--acc)}
table{border-collapse:collapse;width:100%;font-size:14.5px}th,td{text-align:left;vertical-align:top;padding:8px 10px;border-bottom:1px solid var(--line)}.scroll{overflow-x:auto}
.file{font-size:13.5px;color:var(--soft)}.up{font-size:14px}
@media(max-width:700px){#ov table,#ov tbody,#ov tr,#ov td{display:block}#ov tr:first-child{display:none}#ov tr{border:1px solid var(--line);border-radius:8px;margin:10px 0;padding:6px 4px;background:var(--card)}#ov td{border:0;padding:3px 10px;min-width:0!important}#ov td[data-l]::before{content:attr(data-l);display:block;font-size:12px;color:var(--soft)}}
@media print{nav{display:none}}
'''
def main():
    roles = [OLD[0], *OLD[1:], *NEW]
    files = {r: rd(f'{D}/{r}.md') for r in ['shared', *roles]}
    for r, t in files.items(): check(r, t)
    cov, tot = coverage(files)
    open(f'{D}/COVERAGE.md', 'w', encoding='utf-8').write(cov)
    decs = ''; nd = 0
    for b in re.split(r'^## ', rd(f'{D}/decisions.md'), flags=re.M)[1:]:
        q, *ls = b.strip().splitlines(); nd += 1; n = q.split('.')[0]; rec = next(l for l in ls if 'Recommend:' in l)
        pick = re.search(r'Recommend: (\w)', rec)[1]; why = re.sub(r'^- Recommend: \w\. ', '', rec)
        li = ''.join(f'<li class="{"rec" if l[2] == pick else ""}"><b>{n}{l[2]}</b> {inl(l[5].upper() + l[6:])}</li>' for l in ls if re.match(r'- [A-D]: ', l))
        decs += f'<div class="dec" id="d{n}"><h3>{inl(q)}</h3><ul>{li}</ul><p><b>My advice: {n}{pick}.</b> {inl(why)}</p></div>'
    rows = ''
    for r in roles:
        _, p, j, _ = split(files[r]); s = sections(p)
        k = ' · '.join(inl(re.sub(r'^\w\d\. ', '', a)) for a, _ in kpis(j))
        rows += f'<tr><td><a href="#{r}"><b>{nm(r)}</b></a> {"<span class=\'tag new\'>new</span>" if r in NEW else ""}</td><td data-l="Why it exists">{inl(s["Purpose"])}</td><td data-l="Primary goal">{inl(s["Primary goal"])}</td><td data-l="Judged on">{k}</td></tr>'
    _, sp, sj, sr = split(files['shared']); ss = sections(sp); allk = [v['Measured'] for t in files.values() for _, v in kpis(split(t)[2])]
    count = {k: allk.count(k) for k in BADGE}
    nav = '<nav><a href="#top">Decisions</a><a href="#ov">All roles</a>' + ''.join(f'<a href="#{r}">{nm(r)}</a>' for r in roles) + '<a href="#shared">Shared</a><a href="#more">Format and rules</a></nav>'
    page = f'''<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Function profiles for the team: review</title><style>{CSS}</style></head><body id="top">{nav}<main>
<h1>Function profiles for the team: review</h1>
<p>Drafts for {len(roles)} roles: the lead, your 8 helpers and {len(NEW)} new ones. Nothing here is in use yet. First {nd} decisions; answer with codes such as "1A 2A". Then every role on one screen, then each role in full.</p>
<p>No role is merged or dropped. The Breaker's work is split: reading a change goes to the Reviewer.</p>
<h2>Your decisions</h2><div class="decs">{decs}</div>
<section id="ov"><h2 style="margin-top:32px">All roles on one screen</h2><table><tr><th>Role</th><th>Why it exists</th><th>Primary goal</th><th>Judged on</th></tr>{rows}</table>
<p>Every helper is also judged on two things: whether what it claims holds, and whether others' work was left unharmed. Of all {len(allk)} measures, {count["now"]} can be read from the logs now, {count["small tool"]} need a small tool first, and {count["rubric"]} are judged with a rubric (poor, good, excellent).</p></section>
{''.join(role_html(r, files[r]) for r in roles)}
<section class="role" id="shared"><h2>Shared by every helper</h2><div class="note">{md(re.sub(r"^# .*", "", sr).strip())}</div><h3>Minimum requirements, yes or no</h3>{md(find(ss, "Minimum"))}<h3>Measures</h3>{kpi_html(kpis(sj))}<details><summary>The working rules</summary>{md(ss["Rules for every helper"])}</details></section>
<section id="more" class="box"><h2>Format and rules</h2><details><summary>The format, and why the helper sees only part of it</summary>{md(rd(f"{D}/FORMAT.md"))}</details><details><summary>Where every present rule went ({tot["same"]} word for word, none dropped)</summary>{md(cov)}</details></section>
</main></body></html>'''
    open(f'{D}/review.html', 'w', encoding='utf-8').write(page)
    if '--prompts' in sys.argv:
        out = sys.argv[sys.argv.index('--prompts') + 1]; os.makedirs(out, exist_ok=True)
        for r in roles:
            fm, p, *_ = split(files[r])
            txt = p if r == 'lead' else f'---\n{fm}---\n\n{p}\n\n' + re.sub(r'^# Shared.*?(?=^## )', '', sp, flags=re.S | re.M)
            assert 'Gaming' not in txt and '# For ' not in txt
            open(f'{out}/{r}.md', 'w', encoding='utf-8').write(txt + '\n')
    print(f'{len(roles)} roles, {len(allk)} measures {count}, coverage {tot}, review.html {len(page)//1024} KB')
main()
