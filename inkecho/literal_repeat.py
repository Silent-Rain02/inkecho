"""Optional, exact-contiguous candidate overlap notice, never an adoption rule.
Candidate-side suffix automaton (O(candidate) storage; one linear scan per visible
document), no normalization, no text beyond the current scoped draft boundary.
"""
from . import studio

MIN_HAN=50
MIN_VISIBLE=80
MAX_CANDIDATE=40000
CONTEXT=120
MIN_RAW=min(MIN_HAN,MIN_VISIBLE)


def _han(c):
    code=ord(c)
    return (0x3400<=code<=0x4DBF or 0x4E00<=code<=0x9FFF or
            0xF900<=code<=0xFAFF or 0x20000<=code<=0x2FA1F or
            0x30000<=code<=0x323AF)


class _CandidateIndex:
    """Suffix automaton over Unicode code points; first end position is one
    exact occurrence in candidate. Every suffix of a run has no more Han/visible
    characters than that run, so testing its longest suffix is sufficient.
    """
    def __init__(self, text):
        self.edges=[{}];self.link=[-1];self.length=[0];self.end=[-1]
        self.han=[0];self.visible=[0];last=0
        edges,link,length,end=self.edges,self.link,self.length,self.end
        for i,c in enumerate(text):
            self.han.append(self.han[-1]+_han(c))
            self.visible.append(self.visible[-1]+(not c.isspace()))
            cur=len(edges);edges.append({});link.append(0);length.append(length[last]+1);end.append(i)
            p=last
            while p>=0 and c not in edges[p]:
                edges[p][c]=cur;p=link[p]
            if p<0:
                link[cur]=0
            else:
                q=edges[p][c]
                if length[p]+1==length[q]:
                    link[cur]=q
                else:
                    clone=len(edges);edges.append(edges[q].copy());link.append(link[q]);length.append(length[p]+1);end.append(end[q])
                    while p>=0 and edges[p].get(c)==q:
                        edges[p][c]=clone;p=link[p]
                    link[q]=link[cur]=clone
            last=cur

    def best(self, text, bound, previous_score=(0,0,0)):
        # Each document begins at state zero: no crossing chapter boundaries.
        # Python strings / enumerate use Unicode code-point indices, not UTF-16.
        state=size=0;best=None;score=previous_score
        edges,link,length,end=self.edges,self.link,self.length,self.end
        hs,vs=self.han,self.visible
        for i,c in enumerate(text):
            if i>=bound:break
            while state and c not in edges[state]:
                state=link[state];size=min(size,length[state])
            target=edges[state].get(c)
            if target is None:state=size=0;continue
            state=target;size+=1
            if size<MIN_RAW:continue
            z=end[state]+1;a=z-size
            n_han=hs[z]-hs[a];n_visible=vs[z]-vs[a]
            rank=(n_visible,n_han,size)
            if (n_han>=MIN_HAN or n_visible>=MIN_VISIBLE) and rank>score:
                score=rank;best=(i+1-size,i+1,a,z,n_visible,n_han)
        return score,best


def notice(book, params, draft, candidate):
    """Return the strongest scoped literal match, or None. No model or mutation.

    Treat accepted/saved draft text as current only at its own active anchor.
    The caller uses the saved server draft, not client edits or a proposal.
    """
    if params.get("mode")!="write" or not draft or not isinstance(candidate,str) or not MIN_RAW<=len(candidate)<=MAX_CANDIDATE:
        return None
    if params.get("source_revision")!=book.revision or params.get("draft_id")!=draft.get("id") or type(params.get("expected_revision")) is not int or params["expected_revision"]!=draft.get("revision") or params.get("chapter_id")!=draft.get("chapter_id"):
        return None
    chapter=book.chapter(params["chapter_id"]);cut=studio.read_boundary(chapter,params,draft)
    anchor=draft.get("visible_until")
    anchor=len(chapter.text) if anchor is None else anchor
    docs=[]
    text=draft.get("text","")
    if cut>=anchor and isinstance(text,str) and text:
        docs.append(("draft",draft["id"],"本分支手稿",text,len(text)))
    for ch in book.chapters[:chapter.ordinal]:
        docs.append(("source",ch.id,ch.title,ch.text,cut if ch.id==chapter.id else len(ch.text)))
    needle=_CandidateIndex(candidate)
    score=(0,0,0);chosen=None
    for kind,key,title,body,bound in docs:
        if bound<MIN_RAW:continue
        rank,hit=needle.best(body,bound,score)
        if hit is not None:
            score=rank;chosen=(kind,key,title,body,bound,hit)
    if chosen is None:return None
    kind,key,title,body,bound,hit=chosen
    a,z,p,q,n_visible,n_han=hit
    literal=candidate[p:q]
    assert body[a:z]==literal and 0<=a<z<=bound and 0<=p<q<=len(candidate)
    left=max(0,a-CONTEXT);right=min(bound,z+CONTEXT)
    return {"policy":"literal_repeat_warning_v1","book_id":book.id,"source_revision":book.revision,
            "draft_id":draft["id"],"draft_revision":draft["revision"],"anchor_chapter_id":chapter.id,
            "visible_until":cut,"source_kind":kind,"source_id":key,"source_title":title,
            "source_offset":a,"source_end":z,"source_bound":bound,
            "context_offset":left,"context_end":right,"context":body[left:right],
            "candidate_offset":p,"candidate_end":q,"quote":literal,
            "visible_chars":n_visible,"han_chars":n_han}
