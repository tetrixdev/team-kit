#!/usr/bin/env python3
"""Builds review.html and COVERAGE.md from the profiles in this folder.
  build.py                  both files, after a check that every profile is complete
  build.py --online FILE    also writes the page to FILE, to put online: one file, nothing loaded from outside
  build.py --prompts DIR    also writes each role's prompt (role + shared, above the JUDGE line) to DIR
"""
import html, os, re, sys
D = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(os.path.dirname(D))
OLD = ['lead', 'builder', 'breaker', 'critic', 'challenger', 'teacher', 'reference', 'speed', 'flow-watcher']
NEW = ['partner', 'reviewer', 'reader', 'designer']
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

def mrows(p):  # the rows of a profile's table of models: job, model, effort, why, try against
    ls = [l for l in find(sections(p), 'Model').splitlines() if l.startswith('|')][2:]
    return [[c.strip() for c in l.strip()[1:-1].split('|')] for l in ls]
def mtable(files, roles):
    return '| Role | Job | Model | Effort | Why | Try against |\n|-|-|-|-|-|-|\n' + '\n'.join(
        f'| {"**" + nm(r) + "**" if i == 0 else ""} | {" | ".join(x)} |' for r in roles for i, x in enumerate(mrows(split(files[r])[1])))

def check(r, t):
    fm, p, j, _ = split(t); s = sections(p); bad = []
    want = ['Minimum requirements', 'Rules for'] if r == 'shared' else ['Purpose', 'When', 'Model and effort', 'Primary goal', 'Secondary goals',
        'What you do', 'What you own', 'Minimum requirements', 'What you are judged on', 'What you hand over', 'Never']
    bad += [w for w in want if not find(s, w)]
    if r != 'shared':
        for w in ('One step up:', 'One step down:'): bad += [w] if w not in (find(s, 'Model') or '') else []
        bad += [f'model row "{x[0]}"' for x in mrows(p) if len(x) != 5 or not re.match(r'inherit|opus|sonnet|haiku|fable|your choice|same|the model of', x[1]) or not re.match(r'(low|medium|high|xhigh|max|the same as that one)$', x[2])]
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
    h += part('Model and effort', 'Model')
    n = len(re.findall(r'^- ', rules[1], re.M))
    h += f'<details><summary>What it does: {n} working rules</summary>{md(rules[1])}</details>'
    h += part('What it owns, may decide, must ask', 'What you own') + part('Minimum requirements, yes or no', 'Minimum')
    h += '<h3>Measures</h3>' + kpi_html(ks) + '<div class="two"><div>' + part('Hands over', 'What you hand') + '</div><div>' + part('Never', 'Never') + '</div></div>'
    h += f'<p class="file">File: <code>drafts/roles/{r}.md</code>. How the lead picks it: {inl(desc[1])}</p><a class="up" href="#top">Back to the overview</a></section>'
    return h

# ---- the goal loop: a picture, then the text, one fold per part
STEPS = [('You', 'Describe the goal', 'High level, in your own words.'), ('Lead', 'Parts and tests', 'Proposes a test for each part. Back and forth.'),
    ('You', 'Say yes', 'Only then does the main work start.'), ('Team', 'Build and score', 'Each version is tested. Scores are kept.'),
    ('Challengers', 'Slowing? Other ways', 'Two or three really different methods, with a limit.'), ('You and lead', 'Look together', 'Goal, scores and result side by side. Does the score match what you see?')]
def loop_pic():
    return '<ol class="loop">' + ''.join(f'<li class="s{i}"><span>{w}</span><b>{i}. {a}</b><em>{b}</em></li>' for i, (w, a, b) in enumerate(STEPS, 1)) + '''</ol>
<p class="back"><b>After step 6:</b> the score matches and the goal is not reached: on with step 4. The score doesn't match what you see: back to step 2, the test gets better and older versions are scored again. No slowing: step 5 is skipped.</p>'''
def tree_pic():
    pr = [('A project', 'Its own goal, tests and team'), ('Another project', 'Its own goal, tests and team'), ('The way of working', 'A project too: gets proposals from the others')]
    return '<div class="tree"><div class="me">You</div><i>\u2195</i><div class="pa"><b>Partner</b>All projects. Your exact words down, what matters up.</div><i>\u2195</i><div class="ps">' + ''.join(f'<div><span>{a}</span><b>Lead</b>{b}</div>' for a, b in pr) + '</div></div>'
def folds(t, first=False):
    top, *parts = re.split(r'^## ', re.sub(r'^# .*\n', '', t), flags=re.M)
    return md(top) + ''.join(f'<details><summary>{inl(p.split(chr(10), 1)[0])}</summary>{md(p.split(chr(10), 1)[1])}</details>' for p in parts)

BUILDS_ON = '''## New texts, and the present rules they build on

The present rules stay. Where a new text says the same thing, it makes it checkable.

| New | Was there already | What is new |
|-|-|-|
| Partner: exact words, one thing at a time | lead.md, "With the person"; the call rule | a role of its own for all projects; it never filters; how a call goes |
| Lead: one per project | lead.md | what goes up to the Partner, how often, what never waits; the Partner's word is not permission |
| Goal loop: goal in the person's words | lead.md, way of working step 1 | the lead always starts it; parts, a test per part, a date of agreement |
| Goal loop: blind comparison | critic.md, "Doubting the tests" | swapped order, three judges, number of pairs, the person's own blind check |
| Goal loop: slowing | "Beware of a local high" (an hour without gain), "Sunk cost" (tries in one structure) | figures for slow projects too, who notices, how many Challengers, their limit |
| Goal loop: the wrong test | "If the person sees something the tests do not", "A test change is not progress" | the fixed order of steps, the log, regular looks together |
| Goal loop: who decides on a test | "the breaker decides", "only the goal and acceptance tests change with the person" | the two put side by side: agreed tests the person, working tests the Breaker |
| Goal loop: old work | "Sunk cost", "Nothing is sacred", `docs/tried.md` | the question the lead asks itself; what can be reused is written down |
| Shared documentation | `docs/tried.md`, the tests' README, CLAUDE.md, the way-of-working document | one index, working agreements, the Flow watcher rewrites them and checks the effect |
| Models and effort | "a quick-change Builder ... at low effort" | everything else |
'''

# ---- coverage: every bullet of today's files, looked up word for word
CHANGED = {
  'Other helpers may be running.': 'the list of roles gets reviewer, reader and designer; nothing else',
  'Sharing a git repo with other helpers': 'one text for all. Five roles have the longer version with the push rule; three (critic, reference, teacher) have the shorter one. The longer one now holds for everyone who commits, "(your tests too)" became "(tests too)"',
}
BOTH = 'moved to the Partner; stays with the lead for when the person talks to it directly'
MOVED = {'At the start of a chat, ask the person once': 'moved to the Partner. The lead does it only when no Partner runs',
  'Report to the person in short plain updates': BOTH, 'When the person is following live': BOTH, 'Ask the person only what is theirs': BOTH,
  'Asked to review instructions': 'also the reason why the Reader exists; until you say yes to that role, it stays with the Critic'}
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
    out[-1] += '\n| The opening lines | lead.md, top | changed: one lead per project, with the Partner in between; the list of roles gets the three new names |'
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
    out.append(BUILDS_ON)
    head = f'''# Where every rule went

Made by `build.py`, which looks up each rule of the present files word for word in the drafts, and stops when one has no place. Present files: the version this branch started from.

- **{tot["same"]} rules** are in the drafts word for word.
- **{tot["changed"]} rows** are changed; the change is written beside them. They are two rules, one of them in three versions today.
- **{tot["stays"]} lines** of the way-of-working document stay where they are.
- **None was dropped.**
'''
    return head + '\n' + '\n\n'.join(out) + '\n', tot

CSS = '''
.grp{font-size:20px;margin:26px 0 4px}.dec small{display:block;font-size:14.5px;color:var(--soft);margin-top:3px}.dec details{margin:10px 0 0}.dec li{margin:6px 0}
.mk{display:inline-block;font-size:12px;font-weight:600;line-height:1.5;padding:0 7px;border-radius:99px;border:1px solid currentColor;white-space:nowrap}.mk.measured{color:var(--e)}.mk.estimate{color:var(--g)}.mk.unknown{color:var(--p)}
.words dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:8px 24px;margin:10px 0 0}.words dt{font-weight:700}.words dd{margin:0}
.tree{display:grid;justify-items:center;gap:4px;margin:14px 0}.tree i{font-style:normal;font-size:24px;line-height:1.1;color:var(--acc);font-weight:700}.tree b{display:block;font-size:18px}
.me,.pa,.ps>div{border:2px solid var(--acc);border-radius:10px;padding:8px 16px;background:var(--accbg);font-size:15px}.me{font-weight:700}.pa{max-width:460px;text-align:center}
.ps{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:14px;width:100%}.ps span{font-size:13px;color:var(--soft)}
.dec.wide{grid-column:1/-1}.case{border-top:1px solid var(--line);padding-top:12px;margin-top:12px}.case dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:8px 22px;margin:0}.case dt{font-weight:700;font-size:14px;color:var(--acc)}.case dd{margin:0;font-size:15px}
@media(min-width:1000px){nav{flex-wrap:wrap}html{scroll-padding-top:84px!important}}
.loop{list-style:none;padding:0;margin:14px 0;display:grid;grid-template-columns:repeat(3,1fr);gap:34px}
.loop li{position:relative;margin:0;border:2px solid var(--acc);border-radius:10px;padding:10px 14px;background:var(--accbg)}.loop li *{display:block;font-style:normal}.loop span{font-size:13px;color:var(--soft)}.loop b{font-size:18px}.loop em{font-size:15px}
.loop .s4{grid-area:2/3}.loop .s5{grid-area:2/2;border-style:dashed;border-color:var(--new);background:var(--newbg)}.loop .s6{grid-area:2/1}
.loop li::after{position:absolute;font-size:24px;line-height:1;color:var(--acc);font-weight:700}
.loop .s1::after,.loop .s2::after{content:"\\2192";right:-30px;top:calc(50% - 12px)}.loop .s3::after{content:"\\2193";bottom:-31px;left:calc(50% - 8px)}.loop .s4::after,.loop .s5::after{content:"\\2190";left:-30px;top:calc(50% - 12px)}.loop .s6::after{content:"\\2197";top:-33px;right:-30px}
@media(max-width:700px){.loop{grid-template-columns:1fr;gap:30px}.loop li.s4,.loop li.s5,.loop li.s6{grid-area:auto}.loop li.s1::after,.loop li.s2::after,.loop li.s3::after,.loop li.s4::after,.loop li.s5::after{content:"\\2193";top:auto;right:auto;bottom:-29px;left:calc(50% - 8px)}.loop li.s6::after{content:none}}
.scroll td{min-width:90px}
:root{--bg:#faf9f6;--card:#fff;--ink:#22252a;--soft:#5b616b;--line:#dcdad3;--acc:#1f5fa8;--accbg:#e8f0fa;--new:#8a3f0b;--newbg:#fdeedd;--p:#a3302a;--g:#7a5b00;--e:#1d6b3f}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;--bg:#16181c;--card:#1f2228;--ink:#e8e9eb;--soft:#a9afb9;--line:#363a43;--acc:#8fbdf2;--accbg:#22324a;--new:#ffbd85;--newbg:#47301d;--p:#ff9d95;--g:#e8c766;--e:#83d6a4}}
:root[data-theme=dark]{color-scheme:dark;--bg:#16181c;--card:#1f2228;--ink:#e8e9eb;--soft:#a9afb9;--line:#363a43;--acc:#8fbdf2;--accbg:#22324a;--new:#ffbd85;--newbg:#47301d;--p:#ff9d95;--g:#e8c766;--e:#83d6a4}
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
GROUPS = ['Only you can choose here, or a lot depends on it.', 'Sorted by how much depends on it. Say nothing, and the advice is followed. You can change your mind later.']
WORDS = [('You', 'Longer texts say "the person". That is you.'), ('Helper', 'An AI that does one job for a project. Each has a role: Builder, Breaker and so on.'),
  ('Lead', 'Runs one project: gives the helpers their work and checks what they claim.'), ('Partner', 'The one you talk to, about all projects.'),
  ('Builder', 'Makes and improves the thing itself.'), ('Breaker', 'Tests it and looks for faults.'), ('Critic', 'Compares results without knowing which is which.'),
  ('Challenger', 'Builds a completely different solution, to see if it is better.'), ('Flow watcher', 'Looks for what holds everyone up.'),
  ('Reference, Teacher, Speed', 'Find out how others do it, what is possible at best, and how to make something faster.'),
  ('Reviewer, Reader, Designer', 'New: read a change for faults, read instructions with fresh eyes, decide how it looks.'),
  ('Brief', 'The task a helper gets when it starts.'), ('Main branch', 'The official version of a project. Merging puts a change into it.'),
  ('Effort', 'How long the AI thinks before it answers.'), ('List price', 'What the AI use would cost if paid per word. With a subscription you don\'t pay this; it only shows what is heavy and what is light.'),
  ('Dev server, team-kit session', 'Where the examples come from: the logs of earlier projects, and two days of work on the page that shows the team.')]
def main():
    roles = [NEW[0], *OLD, *NEW[1:]]
    files = {r: rd(f'{D}/{r}.md') for r in ['shared', *roles]}
    for r, t in files.items(): check(r, t)
    cov, tot = coverage(files)
    open(f'{D}/COVERAGE.md', 'w', encoding='utf-8').write(cov)
    decs = ''; nd = 0
    def cases(b):  # '### Role' blocks under a decision: what it would have done, without it, cost
        out = ''
        for c in re.split(r'^### ', b, flags=re.M)[1:]:
            h, *cl = c.strip().splitlines(); kv = [re.match(r'- ([\w ]+): (.*)', l).groups() for l in cl if l.strip()]
            out += f'<div class="case"><h4>{inl(h)}</h4><dl>' + ''.join(f'<div><dt>{k}</dt><dd>{mark(inl(v[0].upper() + v[1:]))}</dd></div>' for k, v in kv) + '</dl></div>'
        return out
    mark = lambda h: re.sub(r'\[(measured|estimate|unknown)\]', r'<span class="mk \1">\1</span>', h)
    up = lambda x: mark(inl(x[0].upper() + x[1:]))
    seen = []; first = []
    for gi, g in enumerate(re.split(r'^# ', rd(f'{D}/decisions.md'), flags=re.M)[1:]):
        gh, g = g.split('\n', 1); cards = ''
        for b in re.split(r'^## ', g, flags=re.M)[1:]:
            cs = cases(b); q, *ls = b.split('\n### ')[0].strip().splitlines(); nd += 1; n = q.split('.')[0]; seen.append(int(n))
            if gi == 0: first.append(n)
            kv = dict(re.match(r'- ([\w ]+?): (.*)', l).groups() for l in ls if l.strip())
            pick, why = kv['Recommend'].split('. ', 1)
            for w in ('About', 'Recommend') + (() if cs else ('Case', 'Cost')): assert w in kv, f'decision {n}: {w}'
            opts = [k for k in 'ABCD' if k in kv]; assert pick in opts
            sub = lambda k: next((f'<small><b>{a}</b> {inl(kv[k + e])}</small>' for e, a in ((' notice', "You'd notice:"), (' you do', 'What you do:')) if k + e in kv), '')
            same = 'A notice' in kv and 'B notice' not in kv  # nothing differs: said once, under the options
            li = ''.join(f'<li class="{"rec" if k == pick else ""}"><b>{n}{k}</b> {up(kv[k])}{"" if same else sub(k)}</li>' for k in opts)
            more = cs or f'<p><b>Real case:</b> {up(kv["Case"])}</p><p><b>Cost:</b> {up(kv["Cost"])}</p>'
            cards += f'<div class="dec{" wide" if gi == 0 else ""}" id="d{n}"><h3>{inl(q)}</h3><p>{up(kv["About"])}</p><ul>{li}</ul>' + (f'<p><small><b>You\'d notice:</b> {inl(kv["A notice"])}</small></p>' if same else '') + \
                f'<p><b>My advice: {n}{pick}.</b> {inl(why)}</p><details{" open" if gi == 0 else ""}><summary>{"Per role: a real case, without it, and cost" if cs else "A real case, and what it costs"}</summary>{more}</details></div>'
        decs += f'<h3 class="grp">{inl(gh)}</h3><p>{GROUPS[gi]}</p><div class="decs">{cards}</div>'
    assert sorted(seen) == list(range(1, nd + 1)), seen
    rows = ''
    for r in roles:
        _, p, j, _ = split(files[r]); s = sections(p)
        k = ' · '.join(inl(re.sub(r'^\w\d\. ', '', a)) for a, _ in kpis(j))
        rows += f'<tr><td><a href="#{r}"><b>{nm(r)}</b></a> {"<span class=\'tag new\'>new</span>" if r in NEW else ""}</td><td data-l="Why it exists">{inl(s["Purpose"])}</td><td data-l="Primary goal">{inl(s["Primary goal"])}</td><td data-l="Judged on">{k}</td></tr>'
    _, sp, sj, sr = split(files['shared']); ss = sections(sp); allk = [v['Measured'] for t in files.values() for _, v in kpis(split(t)[2])]
    count = {k: allk.count(k) for k in BADGE}
    nav = '<nav><a href="#top">Partner and leads</a><a href="#loop">Goal loop</a><a href="#decs">Decisions</a><a href="#ov">All roles</a><a href="#models">Models</a><a href="#docs">Shared docs</a>' + ''.join(f'<a href="#{r}">{nm(r)}</a>' for r in roles) + '<a href="#shared">Shared</a><a href="#more">Format and rules</a></nav>'
    page = f'''<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>How your AI team works: profiles to review</title><meta name="claude:search" content="Proposal for how a team of AI helpers works: one Partner, a lead per project, a goal loop, {nd} numbered decisions with real cases, costs and advice, and every role with its goals, requirements and measures. Read and answer with codes such as 1A 12A."><style>{CSS}</style></head><body id="top">{nav}<main>
<h1>How your AI team works: profiles to review</h1>
<p>You work with a team of AI helpers. This page proposes how that team works from now on: who does what, what each one is judged on, and how you keep a grip on it. It covers {len(roles)} roles: a new Partner, the lead of each project, the 8 helpers you have, and {len(NEW) - 1} new ones. <b>Nothing here is in use yet.</b></p>
<p><b>What is asked of you:</b> {len(first)} decisions really need you: {", ".join(f'<a href="#d{x}">{x}</a>' for x in first[:-1])} and <a href="#d{first[-1]}">{first[-1]}</a>. For the other {nd - len(first)} the advice stands unless you object. Answer with codes, such as "1A 12A". The two parts before the decisions explain what they are about; everything after them is there to look things up.</p>
<details class="box words"><summary>Words used on this page</summary><dl>{"".join(f"<div><dt>{a}</dt><dd>{b}</dd></div>" for a, b in WORDS)}</dl></details>
<section class="role" id="split"><h2>One Partner, one lead per project <span class="tag new">new</span></h2><p class="lead">You always talk to the Partner, about everything. Each project has its own lead and team. You can go to a lead directly at any time.</p>{tree_pic()}
<div class="two"><div><h3>What the Partner does</h3><ul><li>Passes on your exact words, never less. Its own reading stands apart.</li><li>Thinks along, and says once what it doubts. You decide.</li><li>Tells you what matters, one thing at a time.</li><li>Sees to it that each project has a goal loop.</li></ul></div>
<div><h3>What a lead reports to the Partner</h3><ul><li><b>At once:</b> danger, something you wait for and can look at, a question that holds up work, a correction, slowing progress.</li><li><b>About every 15 minutes:</b> one line, while you wait for something.</li><li><b>After each piece of work, and daily:</b> goal, score, what is next.</li><li><b>Not:</b> helpers' reports and trouble it solves itself.</li></ul></div></div>
<p>In full: <a href="#partner">Partner</a> and <a href="#lead">Lead</a>. Yours to decide: <a href="#d13">13</a> and <a href="#d14">14</a>.</p></section>
<section class="role" id="loop"><h2>The goal loop <span class="tag new">new</span></h2><p class="lead">You say what you want to reach. The lead turns it into tests you agree on, and starts this by itself for every larger piece of work.</p>{loop_pic()}
{folds(rd(f"{D}/goal-loop.md"))}<h3 id="goalfile">What the goal file looks like, with a made-up example</h3><details><summary>docs/goal.md, filled in</summary>{md(rd(f"{D}/goal-template.md").split(chr(10), 1)[1])}</details></section>
<h2 id="decs">Your decisions</h2><p>The blue option is the advice. Each figure is marked: <span class="mk measured">measured</span> comes from our own logs, <span class="mk estimate">estimate</span> is worked out or guessed, <span class="mk unknown">unknown</span> means nobody has looked yet. Dollars are at list price; with a subscription they only show what is heavy and what is light.</p>{decs}
<section id="ov"><h2 style="margin-top:32px">All roles on one screen</h2><table><tr><th>Role</th><th>Why it exists</th><th>Primary goal</th><th>Judged on</th></tr>{rows}</table>
<p>No present role is merged or dropped. The Breaker's work is split: reading a change goes to the Reviewer.</p><p>Every helper is also judged on two things: whether what it claims holds, and whether others' work was left unharmed. Of all {len(allk)} measures, {count["now"]} can be read from the logs now, {count["small tool"]} need a small tool first, and {count["rubric"]} are judged with a rubric (poor, good, excellent).</p></section>
<section class="role" id="models"><h2>Models and effort <span class="tag new">proposal</span></h2><p><b>inherit</b> means: the model you picked for the session. The last column is what a trial compares it with.</p>{md(mtable(files, roles))}{folds(rd(f"{D}/models.md"))}</section>
<section class="role" id="docs"><h2>The team's shared documentation <span class="tag new">new</span></h2>{folds(rd(f"{D}/team-docs.md"))}</section>
{''.join(role_html(r, files[r]) for r in roles)}
<section class="role" id="shared"><h2>Shared by every helper</h2><div class="note">{md(re.sub(r"^# .*", "", sr).strip())}</div><h3>Minimum requirements, yes or no</h3>{md(find(ss, "Minimum"))}<h3>Measures</h3>{kpi_html(kpis(sj))}<details><summary>The working rules</summary>{md(ss["Rules for every helper"])}</details></section>
<section id="more" class="box"><h2>Format and rules</h2><details><summary>The format, and why the helper sees only part of it</summary>{md(rd(f"{D}/FORMAT.md"))}</details><details><summary>Where every present rule went ({tot["same"]} word for word, none dropped)</summary>{md(cov)}</details></section>
</main></body></html>'''
    page = re.sub(r'(?<![#\w])decision (\d+)\b', lambda m: f'<a href="#d{m[1]}">decision {m[1]}</a>' if int(m[1]) <= nd else m[0], page)
    for f, a, w in (('models', 'models', 'Models and effort'), ('goal-loop', 'loop', 'The goal loop'), ('team-docs', 'docs', 'Shared documentation'), ('goal-template', 'goalfile', 'the example below')):
        page = page.replace(f'<code>{f}.md</code>', f'<a href="#{a}">{w}</a>')  # a reader of the page has no files
    loads = re.findall(r'<(?:script|link|img|iframe)\b|@import|url\(', page); assert not loads, loads  # one file, nothing from outside
    open(f'{D}/review.html', 'w', encoding='utf-8').write(page)
    if '--online' in sys.argv:  # the same page, for a private page online
        out = sys.argv[sys.argv.index('--online') + 1]; os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
        open(out, 'w', encoding='utf-8').write(page)
    if '--prompts' in sys.argv:
        out = sys.argv[sys.argv.index('--prompts') + 1]; os.makedirs(out, exist_ok=True)
        for r in roles:
            fm, p, *_ = split(files[r])
            p = re.sub(r'^## Model and effort\n.*?(?=^## )', '', p, flags=re.S | re.M)  # for the lead, not the helper
            if r == 'lead': p += '\n\n## Model and effort per role and job\n' + mtable(files, roles)
            txt = (p if r == 'lead' else f'---\n{fm}---\n\n{p}') if r in ('lead', 'partner') else f'---\n{fm}---\n\n{p}\n\n' + re.sub(r'^# Shared.*?(?=^## )', '', sp, flags=re.S | re.M)
            assert 'Gaming' not in txt and '# For ' not in txt
            open(f'{out}/{r}.md', 'w', encoding='utf-8').write(txt + '\n')
    print(f'{len(roles)} roles, {len(allk)} measures {count}, coverage {tot}, review.html {len(page)//1024} KB')
main()
