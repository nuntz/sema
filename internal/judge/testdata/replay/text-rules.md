# How the replay prepares text and reads answers

Taken from the frozen replay code. The Judge must send exactly the same text and read answers the same way. `cases.json` holds the expected text and `decisions.json` the expected results. If this file and `cases.json` disagree, stop and ask; don't correct either.

In the quoted code, `s.I[x]` is an Item, `s.T[x]` its publication time in seconds, and `k` the arriving Item. Code that lists a group in reverse for a stability check is left out of `gkey` and `ckey`. Everything else is quoted as written.

## Finding nearby Clusters

`s.S` holds the scores between Items, from 0 to 1, and `s.G` holds them times 100, rounded:

```python
s.G=np.rint(S*100).astype(np.int16)
```

**The 20 nearest, within 72 hours.** `seen` is every earlier Item, in arrival order:

```python
def near0(s,k,seen):
    a=np.array(seen); o=a[np.argsort(-s.S[k,a],kind="stable")[:20]]
    return [int(x) for x in o if abs(s.T[x]-s.T[k])<=72*3600]
```

The 20 highest unrounded scores are taken first. Of those, Items published more than 72 hours before or after the arriving Item are then dropped, and no others take their place. Exactly 72 hours still counts. If scores tie, the Item that arrived earlier comes first. In `cases.json`, `neighbours` is the list before the 72-hour limit.

The weekly replay first leaves out Items that had expired when the new one arrived. `s.X` is an Item's expiry time and `s.F` its arrival time:

```python
def near0(s,k,seen): a=np.array(seen); a=a[s.X[a]>s.F[k]]; return super().near0(k,a) if len(a) else []
```

**Scores of 60 to 79, and at least 2 Members.** `nb` is the list from `near0`, `of` gives an Item's Cluster and `comp` a Cluster's Members. In the fixture, a Cluster's ID is the ID of the Member that arrived first. In the replay, when one Item links two Clusters, the Cluster of the nearer one keeps its ID:

```python
root=lambda c: att[c]["to"] if c in att else c; score={}
for a in nb:
    if 60<=s.G[k,a]<80 and a not in adm and not (strict and of[a] in att): c=root(of[a]); score[c]=max(score.get(c,0),float(s.S[k,a]))
total=lambda c: len(comp[c])+sum(len(comp[a]) for a,u in att.items() if u["to"]==c)
cs=[c for c in sorted(score,key=lambda c:(-score[c],s.I[c]["item_id"])) if pairs or total(c)>1]
```

- Only rounded scores from 60 to 79 count. If any Item in the list scores 80 or more, or has the same URL, the arriving Item joins its Cluster without being judged.
- A Cluster scores as its best Member: the highest unrounded score among its Members in the list that round to 60 to 79. Its other Members don't change that.
- `pairs` is off, so a Cluster needs at least 2 Members. A Loose Item is never nearby.
- `att` and `adm` record what the model has joined. Nothing is joined here, so both are empty, and `root(c)` is `c`. `strict` is off.
- Clusters are listed by unrounded score, highest first. Exact ties are listed by Cluster ID, lowest first.

**Precision.** The replay's scores are 32-bit floating-point numbers, and `np.rint` rounds an exact half to the nearest even number, so a score near a rounding edge may round differently in another language or at another precision. Times are compared to the microsecond; any finer digits are cut off, not rounded.

## Building a prompt

Each prompt file has one `{body}`. Replace it with the body for that kind of question. Item text that happens to contain `{body}` is not replaced again. The files have no newline at the end; adding one changes the prompt and its hash.

The leading `N|`, `C|` and `G|` in the code below mark the kind of question. They are not sent.

## Cleaning and cutting

```python
def clean(x,n): return " ".join(re.sub(r"[<>]"," ",x or "").split())[:n]
```

1. A missing value is an empty string.
2. Every `<` and `>` becomes a space.
3. Every run of whitespace becomes one space, and whitespace at both ends goes.
4. The result is cut to `n` characters.

The order matters. Three traps when porting to Go:

- **Whitespace** is what Python's `str.split()` uses: U+0009 to U+000D, U+001C to U+0020, U+0085, U+00A0, U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F and U+3000. `unicode.IsSpace`, and so `strings.Fields`, leaves out U+001C to U+001F. A zero-width space (U+200B) is not whitespace.
- **Characters** are code points: runes, not bytes and not visible characters. A cut can split an emoji made of several code points, or a letter from its combining accent.
- **Nothing is trimmed after the cut**, so the result can end in a space.

| Text | Limit |
|---|---|
| Source (`feed_title`) | 60 |
| Title | 300 |
| Summary | 400 |

## Time

```python
def day(s,x): return s.I[x]["published_ts"][:16].replace("T"," ")
```

The first 16 characters of the stored publication time, with `T` replaced by a space: `2026-03-02 06:00`.

## Shown Members

```python
def display(s,m): m=sorted(m,key=lambda x:(s.T[x],s.I[x]["item_id"])); return m if len(m)<=5 else [m[0]]+m[-4:]
```

Members are sorted by publication time, then by Item ID. With 5 or fewer, all are shown. With more, the oldest and the 4 newest are shown. They are listed oldest first.

## One Member's lines

```python
def entry(s,x): i=s.I[x]; return f'- [{clean(i.get("feed_title"),60)}] {clean(i["title"],300)}\n  {clean(i.get("summary"),400)}'
```

Two lines: `- [Source] Title`, then two spaces and the summary. With no summary, the second line is just the two spaces.

## The news question

```python
def nkey(s,k): return f'N|<item>\nSource: {clean(s.I[k].get("feed_title"),60)}\nTitle: {clean(s.I[k]["title"],300)}\nSummary: {clean(s.I[k].get("summary"),400)}\n</item>'
```

Asked about the arriving Item and about each shown Member. With no summary, the line is `Summary: `, ending in a space.

## The one-event question

```python
def ckey(s,m): d=s.display(m); return "C|<group>\n"+"\n".join(s.entry(x) for x in d)+"\n</group>"
```

## The grade question

```python
def body(s,k,cs,comp):
    out=f'<new_item>\nSource: {clean(s.I[k].get("feed_title"),60)}\nPublished: {s.day(k)}\nTitle: {clean(s.I[k]["title"],300)}\nSummary: {clean(s.I[k].get("summary"),400)}\n</new_item>'
    for n,c in enumerate(cs,1):
        m=sorted(comp[c],key=lambda x:(s.T[x],s.I[x]["item_id"])); show=m if len(m)<=5 else [m[0]]+m[-4:]
        src=sorted({clean(s.I[x].get("feed_title"),60) for x in m})
        out+=f'\n\n<group number="{n}">\nItems: {len(m)}. Sources: {", ".join(src)}. Published from {s.day(m[0])} to {s.day(m[-1])}.\n'+"\n".join(s.entry(x) for x in show)+"\n</group>"
    return out
```

```python
def gkey(s,k,ev):
    b=s.body(k,[0],{0:ev})
    return "G|"+b.replace('<group number="1">','<group>')
```

The code can number several groups. Here there is always one, and its tag is plain `<group>`.

The line with the count, Sources and dates covers **the whole Cluster**, not only the shown Members:

- **Items** counts every Member.
- **Sources** are cleaned and cut first, then deduplicated, then sorted by code point and joined with a comma and a space. Sorting UTF-8 strings by byte gives the same order.
- **Published from** is the oldest Member's time, and **to** is the newest's.

## Reading answers

```python
def grade(t): m=re.search(r"SAME_REPORT|FOLLOW_UP|COMMENTARY|DIFFERENT",t); return m[0] if m else None
```

```python
def news(t): m=re.search(r"NEWS|OTHER",t); return m is not None and m[0]=="NEWS"
```

```python
one=lambda t: "ONE_EVENT" in t
```

- **Grade:** the first of the four words found in the answer. With none, there is no grade, and no rule accepts.
- **News:** the first of `NEWS` or `OTHER` found. It counts as news only if that is `NEWS`. With neither, it is not news.
- **One event:** passes if `ONE_EVENT` appears anywhere, even in `NOT ONE_EVENT`.
- Matching is case-sensitive, and doesn't need whole words.
- **Only the first text block of the reply is read**, as `r["output"]["message"]["content"][0]["text"]`. Any later block is ignored.
- **An empty reply** is unreadable: no grade, not news, not one event. That is for a first block whose text is empty. If the reply has no blocks at all, the replay's code fails with an error and gives no answer, so there is no expected result for it.

The model runs at temperature 0 with at most 12 output tokens. Each prompt is one user message, with no system prompt.

## From answers to a decision

- The news check passes when the arriving Item is news and more than half of the shown Members are. Exactly half fails.
- Both checks must pass before a rule can accept a grade.
- A rule accepts:

```python
def takes(key,grade,gap):
    """Does this rule accept a verdict? gap: hours from the oldest Item in the whole group to the new one, by publication."""
    return grade=="SAME_REPORT" or grade=="FOLLOW_UP" and (not key[2:] or key[2]=="24h" and gap<GAP)
```

  Rule A accepts `FOLLOW_UP` at any gap, rule B never, and rule C under 24 hours. Exactly 24 hours is not accepted. A negative gap is.
- Of the Clusters a rule accepts, it chooses the one with the highest unrounded score. On an exact tie it chooses the highest Cluster ID, comparing IDs as text. That is the opposite of the order in which ties are listed:

```python
to=max(yes,key=lambda r:(r["score"],s.I[r["cand"]]["item_id"])) if yes else None
```

## What the fixture leaves out

- **Skipped questions.** The replay doesn't ask for a grade once a check fails. The fixture has a grade question for every nearby Cluster, because the Judge asks everything together.
- **Expired Items.** No Item in the fixture has expired. The weekly replay leaves expired Items out of the 20 nearest, but an expired Member can still be shown in a Cluster that has a nearby Member.
- **The question limit.** The replay has none.
- **Scores exactly halfway between two whole numbers.** Python rounds 78.5 to 78, and Go rounds it to 79.
- **A reply with no blocks.** The replay's code fails on it.
