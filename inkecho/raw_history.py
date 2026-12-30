"""Opt-in continuation with literal, position-addressable history (no extraction calls)."""
from collections import Counter
import json
import math

from . import branch_writer, studio


POLICY = "raw_history_v1"
BUDGET = 3600  # Compact JSON characters, not tokens or the entire model input.
HISTORY = "此前前缀事件（按叙述顺序排列，不是当前真值；注意人物知情、时序与已发生变化）"
BRANCH_HISTORY = "旧原作前缀事件（按叙述顺序排列，可能过时，不是当前分支事实；仅作历史背景）"
CAVEAT = ("此前前缀事件仅是逐字原文摘录，不要求逐项写入，也不意味着角色知情。"
          "以当前场景末段、作者要求和采纳分支为当前语境；过去事件可能已变化，勿将叙述先后当世界时间，"
          "不得把已结束的动作重演。若历史材料不充分，不要据缺失推断状态未变。")


def select(book, current, cutoff, branch, question, context, budget=BUDGET):
    """Select only from the eligible prefix; the caller has checked book, draft and cutoff."""
    counts = Counter()
    for text, weight in ((branch[-1800:], 2), (current.text[max(0, cutoff-1000):cutoff], 1), (question, 2)):
        for _, part in studio.segments(text, maximum=180):
            for term in studio.meaningful_terms(part):
                counts[term] += weight
    cues = set(counts)
    if not cues or budget <= 2:
        return [], False
    shown = '\n'.join(row['正文'] for row in context.get('此前原作相关片段', []))
    if '当前场景末段（已发生，勿重写）' in context:
        shown += '\n' + context['当前场景末段（已发生，勿重写）']['正文']
    shown += '\n' + '\n'.join(row['正文'] for row in context.get('原作背景（不是分支现状，不继承其中已发生动作）', []))
    pool, df, n = [], Counter(), 0
    for chapter in book.chapters[:current.ordinal]:
        body = chapter.text[:cutoff] if chapter.id == current.id else chapter.text
        for offset, quote in studio.segments(body, maximum=420):
            if not quote.strip():
                continue
            n += 1
            hits = studio.meaningful_terms(quote) & cues
            df.update(hits)
            if not hits or quote in shown:
                continue
            entry = {'章节': chapter.title, '章节ID': chapter.id, '位置': [offset, offset + len(quote)], '原文': quote}
            cost = len(json.dumps(entry, ensure_ascii=False, separators=(',', ':')))
            pool.append((entry, chapter.ordinal, offset, hits, cost))

    weights = {t: min(4, counts[t]) * math.log(1 + n / (1 + freq)) for t, freq in df.items()}
    used_ch, covered = Counter(), Counter()

    def rank(window):
        entry, ordinal, offset, hits, _ = window
        gain = sum(weights[t] / (1 + .7 * covered[t]) for t in hits)
        return gain / (1 + .25 * used_ch[ordinal]) / (.8 + .2 * len(entry['原文']) / 420), ordinal, offset

    selected, left, eligible = [], budget - 2, len(pool)  # brackets
    while pool:
        # Excluding unaffordable windows *before* ranking preserves greedy choices:
        # rejected windows never update rank, and the remaining budget only falls.
        pool = [w for w in pool if w[4] <= left]
        if not pool:
            break
        index = max(range(len(pool)), key=lambda i: rank(pool[i]))
        entry, ordinal, offset, hits, cost = pool.pop(index)
        selected.append((ordinal, offset, entry))
        covered.update(hits)
        used_ch[ordinal] += 1
        left -= cost + 1  # reserve the comma before the next item
    return [entry for _, _, entry in sorted(selected)], len(selected) < eligible


def prepare_messages(book, params, draft=None, history=()):
    messages, sources = branch_writer.prepare_branch_messages(book, params, draft, history)
    if params.get('mode') != 'write' or not messages:
        return messages, sources
    current = book.chapter(params['chapter_id'])
    cutoff = studio.read_boundary(current, params, draft)
    context = json.loads(messages[-1]['content'])
    # Even search cues must not come from an unavailable/other manuscript.
    branch = draft['text'] if context['分支是否已有正文'] else ''
    rows, omitted = select(book, current, cutoff, branch, params['question'], context)
    if not rows:
        return messages, sources
    context[BRANCH_HISTORY if branch else HISTORY] = rows
    if omitted:
        context["历史摘录范围提示"] = "预算有限，部分相关证据未展示；不得将缺失记录解释为事件未发生或状态未变化。"
    seen = {s['span_id'] for s in sources}
    for row in rows:
        start, end = row['位置']
        key = f"{row['章节ID']}:{start}:{end}"
        if key not in seen:
            sources.append({'label': f'S{len(sources)+1}', 'span_id': key, 'chapter_id': row['章节ID'],
                            'title': row['章节'], 'offset': start, 'end': end, 'quote': row['原文']})
            seen.add(key)
    return [{'role': 'system', 'content': messages[0]['content'] + '\n' + CAVEAT}, *messages[1:-1],
            {'role': 'user', 'content': json.dumps(context, ensure_ascii=False)}], sources
