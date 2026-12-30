"""Experimental prefix-only evidence diversification.

No model, semantic state assertions, or post-cursor statistics. The selector
receives only source windows that the Studio reader has already admitted.
"""
from __future__ import annotations

from collections import defaultdict
import heapq
import re

POLICY = "diverse_prefix_v1"
ANCHOR_POLICY = "chapter_anchor_v1"
_REF = re.compile(r"第\s*([0-9零〇一二三四五六七八九十百千万两]+)\s*[章节回]|(?:chapter|ch\.)\s*(\d+)", re.I)
_CN = dict(zip("零一二三四五六七八九", range(10))) | {"〇": 0, "两": 2}
_UNITS = {"十": 10, "百": 100, "千": 1000, "万": 10000}


def chapter_number(raw):
    if raw.isdigit():
        return int(raw)
    if all(c in _CN for c in raw):
        return int("".join(str(_CN[c]) for c in raw))
    total = section = digit = 0
    for char in raw:
        if char in _CN:
            digit = _CN[char]
        elif char in _UNITS:
            unit = _UNITS[char]
            if unit == 10000:
                total += (section + digit or 1) * unit
                section = digit = 0
            else:
                section += (digit or 1) * unit
                digit = 0
        else:
            return None
    return total + section + digit


def resolve_chapter_references(question, visible_chapters):
    """Reserve uniquely named chapters in the *visible* prefix.

    Ambiguous repeated chapter numbers are not guessed or allowed to expose
    another volume. Source titles and stable IDs stay authoritative.
    """
    wanted = {chapter_number(a or b) for a, b in _REF.findall(question)}
    if not wanted:
        return set(), set()
    by_number = defaultdict(list)
    for ch in visible_chapters:
        hits = _REF.findall(ch.title)
        # Chapter labels may include a volume; regex deliberately ignores 卷.
        if hits:
            a,b = hits[-1]
            by_number[chapter_number(a or b)].append(ch.ordinal)
    resolved = {by_number[n][0] for n in wanted if len(by_number.get(n, ())) == 1}
    unresolved = {n for n in wanted if len(by_number.get(n, ())) != 1}
    return resolved, unresolved


def explicitly_named_chapters(question, visible_chapters):
    return resolve_chapter_references(question, visible_chapters)[0]


class PrefixPool:
    """Bounded candidate reservoir: strong lexical results + temporal strata.

    Each heap item is score, ordinal, sequence, offset, quote. Terms are
    computed only when a window survives a heap, then Jaccard diversity
    reduces repeated descriptions occupying the limited model context.
    """
    def __init__(self, visible_chapters, question, global_cap=96):
        self.explicit = explicitly_named_chapters(question, visible_chapters)
        self.global_cap = global_cap
        self.bin_size = max(1, (len(visible_chapters) + 15) // 16)
        self.global_heap = []
        self.bins = defaultdict(list)
        self.named = defaultdict(list)

    @staticmethod
    def _add(heap, item, cap):
        if len(heap) < cap:
            heapq.heappush(heap, item)
        elif item > heap[0]:
            heapq.heapreplace(heap, item)

    def consider(self, item):
        ordinal = item[1]
        self._add(self.global_heap, item, self.global_cap)
        self._add(self.bins[(ordinal - 1) // self.bin_size], item, 4)
        if ordinal in self.explicit:
            self._add(self.named[ordinal], item, 2)

    def choose(self, term_fn, cap=8, diversity=.25):
        pool = {x[2]: x for x in self.global_heap}
        for heap in (*self.bins.values(), *self.named.values()):
            pool.update({x[2]: x for x in heap})
        if not pool:
            return []
        wordsets = {i: term_fn(x[4]) for i,x in pool.items()}
        scale = max(max(x[0] for x in pool.values()), 1)
        chosen = []
        # Explicit references reserve one window each, within the context cap.
        # Never prefer post-cutoff passages, which cannot enter this object.
        for ordinal in sorted(self.named)[:min(cap // 2, 4)]:
            item = max(self.named[ordinal])
            if item[2] in pool:
                chosen.append(pool.pop(item[2]))
        def objective(x):
            words = wordsets[x[2]]
            overlap = max((len(words & wordsets[y[2]]) /
                           max(1, len(words | wordsets[y[2]])) for y in chosen), default=0)
            return x[0] / scale - diversity * overlap, x[1], x[2]
        while pool and len(chosen) < cap:
            item = max(pool.values(), key=objective)
            chosen.append(pool.pop(item[2]))
        return chosen
