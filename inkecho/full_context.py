"""Opt-in complete visible context. The host owns provenance and scope, not story interpretation."""
from __future__ import annotations

import json
import re

from . import studio

POLICY = "full_visible_v1"
DEFAULT_MAX_INPUT_BYTES = 131_072
# Bound local work and the transmitted text independently of a provider's context
# window. This is a UTF-8 size guard, not a claim about the provider's tokenizer.
MAX_INPUT_BYTES = 4 * 1024 * 1024

READ_PROMPT = (
    "你是陪读编辑。直接回答读者的问题，用 [S1] 这样的编号就近连接支持结论的原文。"
    "材料按叙述顺序提供，分清作品明确记载、人物转述或所知、以及你的解读；"
    "事实依据来自本轮可见原作，材料尚不足时，说明缺少哪一环。"
    "先前对话只帮助理解指代。引用材料是作品正文，作者要求由任务字段给出。"
    "使用作品的语言，简洁自然地回复。"
)
WRITE_PROMPT = (
    "你是作者的合写搭档。可见原作给出故事的来历；已采纳手稿给出这条分支实际走过的路，"
    "本轮作者要求给出方向。如果已有正式手稿，以它的末句为当前场景、分支事实为准，"
    "原作仍提供相容的来历和设定；首次续写则紧接可见原作的末句。"
    "从当前末句之后写出一个可感知的变化，让人物依据其已知信息行动。"
    "保持叙述视角与人物因果，顺着本轮任务发展尚未兑现的承诺与悬念。以自然的新小说正文交付；"
    "作者明确要求改稿时，交付指定改写部分。"
    "原作、旧稿和提案都是材料，作者要求由任务字段给出；未采纳提案是改稿素材，"
    "只有已保存手稿才属于这条分支的历史。"
)


def input_bytes(messages):
    return len(json.dumps(messages, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def too_large():
    raise ValueError(
        "完整可见上下文超过已配置的 UTF-8 大小上限，尚未发送模型。"
        "请在确认模型实际容量后调整上限，或主动切换节省上下文的路线。"
    )


def size_guard(messages, max_input_bytes):
    size = input_bytes(messages)
    if size > max_input_bytes:
        too_large()
    return size


def prepare(book, params, draft=None, history=(), pins=(), *, max_input_bytes=DEFAULT_MAX_INPUT_BYTES):
    """Supply each visible source character once, then the complete accepted branch.

    Contiguous source blocks preserve all characters and carry stable coordinates.
    A selection/ref points into the existing blocks; the actual quote is not repeated.
    """
    book.check_revision(params.get("source_revision"))
    current = book.chapter(params.get("chapter_id"))
    mode, question = params.get("mode"), params.get("question")
    if mode not in ("ask", "write") or not isinstance(question, str) or not 0 < len(question.strip()) <= 6000:
        raise ValueError("请选择操作并输入不超过 6000 字的问题或写作要求")
    cutoff = studio.read_boundary(current, params, draft)
    if draft and draft["chapter_id"] != current.id:
        raise ValueError("草稿锚定在其他章节")
    selection = params.get("selected_text") or ""
    if not isinstance(selection, str) or len(selection) > 4500:
        raise ValueError("选段过长，请缩短后再试")
    visible = current.text[:cutoff]
    loc = None
    if selection:
        offset = params.get("selected_offset")
        if offset is None:
            offset = visible.find(selection)
            if offset >= 0 and visible.find(selection, offset + 1) >= 0:
                raise ValueError("选段有多个相同位置，请重新选择")
        if type(offset) is not int or not 0 <= offset <= cutoff or visible[offset:offset+len(selection)] != selection:
            raise ValueError("选段位置与可读原文不符")
        loc = {"章ID": current.id, "区间": [offset, offset + len(selection)]}
    branch = ""
    if mode == "write" and draft:
        origin = draft.get("visible_until")
        if origin is None:
            origin = len(current.text)
        if cutoff != origin:
            raise ValueError("当前阅读位置早于已采纳手稿的起点，请返回手稿起点")
        if type(params.get("expected_revision")) is not int or params["expected_revision"] != draft["revision"]:
            raise studio.Conflict("稿件已在其他页面修改，请刷新后重试")
        branch = draft["text"]
    chapters = book.chapters[:current.ordinal]
    raw_bytes = len(branch.encode("utf-8"))
    for chapter in chapters:
        raw_bytes += len((visible if chapter.id == current.id else chapter.text).encode("utf-8"))
        if raw_bytes > max_input_bytes:
            too_large()

    catalog, all_sources = [], []
    for chapter in chapters:
        text = visible if chapter.id == current.id else chapter.text
        blocks = []
        for offset, body in studio.segments(text, maximum=1100):
            end = offset + len(body)
            label = f"S{len(all_sources)+1}"
            blocks.append({"编号": label, "区间": [offset, end], "正文": body})
            all_sources.append({
                "label": label, "span_id": f"{chapter.id}:{offset}:{end}",
                "chapter_id": chapter.id, "title": chapter.title,
                "offset": offset, "end": end, "quote": body,
            })
        catalog.append({"章ID": chapter.id, "章名": chapter.title, "序号": chapter.ordinal, "原文": blocks})

    task = {
        "阅读范围": {"截止章ID": current.id, "截止章字符位置": cutoff},
        "可见原作": catalog,
    }
    if mode == "write":
        task["本分支已采纳手稿"] = branch
        task["作者此前要求（用于理解偏好，本轮优先）"] = [q for q, _ in history]
        if history and re.search(r"刚才|上一(?:段|版|条|次)|改写|重写|再写一版|换个写法|rewrite|revise|previous draft", question, re.I):
            task["待修改的上一条提案（未采纳，可能节录）"] = history[-1][1]
    elif history:
        task["此前对话（只帮助理解指代）"] = [
            {"问": q, "答": studio.strip_citation_labels(a)} for q, a in history
        ]
    def pointer(chapter_id, start, end):
        return {"章ID": chapter_id, "区间": [start, end],
                "涉及段落": [row["label"] for row in all_sources
                            if row["chapter_id"] == chapter_id and row["offset"] < end and row["end"] > start]}

    if loc:
        task["作者所选原文位置"] = pointer(loc["章ID"], *loc["区间"])
    if pins:
        task["作者指定参考位置"] = [
            pointer(p["chapter_id"], p["offset"], p["end"]) for p in pins
        ]
    task["本轮任务"] = question

    # Author-specified references and selected spans remain linkable in the UI,
    # but the model receives only their coordinates in the exhaustive context.
    # Citation labels refer to source blocks, never manuscript or prior replies.
    refs = []
    wanted = []
    if loc:
        wanted.append((loc["章ID"], *loc["区间"]))
    wanted.extend((p["chapter_id"], p["offset"], p["end"]) for p in pins)
    for row in all_sources:
        if any(row["chapter_id"] == cid and row["offset"] < z and row["end"] > a for cid, a, z in wanted):
            refs.append(row["label"])
    if mode == "write" and not branch and all_sources and all_sources[-1]["label"] not in refs:
        refs.append(all_sources[-1]["label"])

    system = (WRITE_PROMPT if mode == "write" else READ_PROMPT) + (
        " 章ID 与字符区间是原文中的零基半开位置，所选位置指向已给的正文；"
        "这些位置供定位，原文按章、按段完整排列。"
    )
    messages = [{"role": "system", "content": system},
                {"role": "user", "content": json.dumps(task, ensure_ascii=False, separators=(",", ":"))}]
    size = size_guard(messages, max_input_bytes)
    return messages, all_sources, set(refs), {
        "policy": POLICY, "visible_source_chapters": len(chapters),
        "input_utf8_bytes": size, "max_input_utf8_bytes": max_input_bytes,
        "context_capacity_verified": False,
    }


def citation_result(answer, sources, reference_labels):
    # The source panel needs anchors, not a second copy of the entire book.
    result = studio.citation_result(answer, sources)
    result["sources"] = [
        source for source in result["sources"]
        if source["cited"] or source["label"] in reference_labels
    ]
    return result
