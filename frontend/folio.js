// The primary reading desk. Source pages are immutable; writing lives in separately
// revisioned, server-side manuscripts. Legacy tools retain their own workspace.
(() => {
  "use strict";
  const cpLength = text => Array.from(text).length;
  const root = document.getElementById("folio");
  const el = (tag, attrs = {}, ...children) => {
    const n = document.createElement(tag);
    for (const [k,v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "on") for (const [ev,fn] of Object.entries(v)) n.addEventListener(ev,fn);
      else if (k === "className") n.className=v;
      else if (k === "value") n.value=v;
      else n.setAttribute(k, v === true ? "" : String(v));
    }
    n.append(...children.flat(Infinity).filter(x => x != null && x !== false));
    return n;
  };
  const button = (txt, fn, cls = "", attrs = {}) => el("button", { type:"button", className:cls, on:{click:fn}, ...attrs },txt);
  const sel=(id)=>document.getElementById(id);
  const getLocal=(key,fallback=null)=>{try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}};
  const putLocal=(key,v)=>{try{localStorage.setItem(key,JSON.stringify(v));}catch{/* reading works without storage */}};
  const api=async(path,body)=>{
    const res=await fetch(path,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{});
    let out;try{out=await res.json();}catch{throw Error("暂时无法连接书桌服务，请重试。");}
    if(!res.ok || !out.ok)throw Error(out.error || "操作未完成，请重试。");return out;
  };
  const endpoint=(route,params)=>"/api/studio/"+route+"?"+new URLSearchParams(params);
  const S={books:[],book:null,chapter:null,tab:"read",draft:null,edit:"",echo:false,mode:"ask",question:"",selected:"",reply:null,
    busy:false,loading:true,importing:false,loaded:false,msg:"",err:"",screen:0,request:0,anchor:null,bookError:false,turns:[],conversationId:null,selectionRect:null,editingCandidate:false,pendingPrompt:"",partial:null,controller:null,authorReferences:[]};
  const PAGE_SIZE=6000;
  const removedBooks=new Set();
  const dirty=()=>!!S.draft && S.edit!==S.draft.text;
  const tabToken=(()=>{try{let t=sessionStorage.getItem("inkecho.working.tab");if(!t){t=crypto.randomUUID();sessionStorage.setItem("inkecho.working.tab",t);}return t;}catch{return Math.random().toString(36).slice(2);}})();
  const recoveryPrefix=(d,b=S.book)=>"inkecho.working."+b.id+"."+b.revision+"."+d.id+".";
  const recoveryKey=(d,b=S.book)=>recoveryPrefix(d,b)+d.revision+"."+tabToken;
  function workingCopy(){
    if(!S.book||!S.draft)return true;
    if(removedBooks.has(S.book.id)){S.recoveryError=true;return false;}
    const key=recoveryKey(S.draft);
    try{
      if(dirty())localStorage.setItem(key,JSON.stringify({text:S.edit,title:S.draft.title,date:Date.now()}));
      else localStorage.removeItem(key);
      S.recoveryError=false;return true;
    }catch{S.recoveryError=true;return false;}
  }
  function olderCopy(d){
    try{const key=recoveryKey(d),prefix=recoveryPrefix(d),copies=[];
      for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k!==key&&k.startsWith(prefix)){const v=getLocal(k);if(v&&typeof v.text==="string"&&v.text!==d.text)copies.push({...v,key:k,baseRevision:Number(k.slice(prefix.length).split(".")[0])});}}
      return copies.sort((a,b)=>b.date-a.date)[0]||null;
    }catch{return null;}
  }
  // A completed suggestion is not a manuscript revision. Keep local recovery
  // scoped to the exact source, branch, anchor, saved revision AND browser tab.
  const proposalScope=(b=S.book,d=S.draft)=>b&&d?{book:b.id,source:b.revision,draft:d.id,revision:d.revision,chapter:d.chapter_id,bound:d.visible_until??null}:null;
  const sameProposalScope=(a,b)=>!!a&&!!b&&["book","source","draft","revision","chapter","bound"].every(k=>a[k]===b[k]);
  const proposalStem=s=>"inkecho.proposal.v1."+s.book+"."+s.source+"."+s.draft+".";
  const proposalPrefix=s=>proposalStem(s)+s.revision+".";
  let proposalTab=(()=>{try{return sessionStorage.getItem("inkecho.proposal.tab")||tabToken;}catch{return tabToken;}})();
  const proposalKey=(s,tab=proposalTab)=>proposalPrefix(s)+tab;
  const sameProposalIdentity=(a,b)=>!!a&&!!b&&["book","source","draft","chapter","bound"].every(k=>a[k]===b[k]);
  const proposalCurrent=()=>sameProposalScope(S.proposalScope,proposalScope());
  const usableProposal=(r,scope)=>r?.schema===1&&sameProposalScope(r.scope,scope)&&typeof r.reply?.answer==="string"&&cpLength(r.reply.answer)<=120000&&
    (!r.reply.sources||Array.isArray(r.reply.sources))&&(!r.reply.authorReferences||Array.isArray(r.reply.authorReferences));
  function writeProposal(){
    if(S.mode!=="write"||!S.reply||!proposalCurrent())return false;
    if(removedBooks.has(S.book.id)){S.proposalStorageError=true;return false;}
    const {answer,prompt,truncated,authorEdited,trimmedPrefix,sources,literal_repeat,authorReferences,referenceRevision}=S.reply;
    try{
      const rec={schema:1,scope:S.proposalScope,time:Date.now(),reply:{answer,prompt,truncated,authorEdited,trimmedPrefix,sources,literal_repeat,authorReferences,referenceRevision}};
      const encoded=JSON.stringify(rec);if(!usableProposal(rec,proposalScope())||encoded.length>900000)throw Error("proposal too large");
      let key=proposalKey(S.proposalScope);
      const existing=localStorage.getItem(key);
      // Duplicated browser tabs may inherit sessionStorage. Never overwrite
      // a locally changed copy that is no longer the one this page opened.
      if(existing!==null&&(key!==S.proposalStoredKey||existing!==S.proposalStoredRaw)){
        proposalTab=crypto.randomUUID();sessionStorage.setItem("inkecho.proposal.tab",proposalTab);key=proposalKey(S.proposalScope);
      }
      localStorage.setItem(key,encoded);S.proposalStoredKey=key;S.proposalStoredRaw=encoded;S.proposalStorageError=false;return true;
    }catch{S.proposalStorageError=true;return false;}
  }
  function proposalBackedUp(){
    try{return !!S.reply&&!!S.proposalStoredKey&&localStorage.getItem(S.proposalStoredKey)===S.proposalStoredRaw&&
      JSON.parse(S.proposalStoredRaw)?.reply?.answer===S.reply.answer;}catch{return false;}
  }
  function removeProposal(scope=S.proposalScope){
    if(scope)try{
      const key=S.proposalStoredKey;
      if(key?.startsWith(proposalPrefix(scope))&&localStorage.getItem(key)===S.proposalStoredRaw)localStorage.removeItem(key);
    }catch{}
    S.proposalStoredKey=null;S.proposalStoredRaw=null;
  }
  function ignoredProposal(record,kind,save=false){
    try{
      const key="inkecho.proposal.ignore."+proposalStem(record.scope)+kind,stamp=record.recordKey+"|"+record.time;
      if(save){sessionStorage.setItem(key,stamp);return true;}
      return sessionStorage.getItem(key)===stamp;
    }catch{return false;}
  }
  function loadProposal(scope=proposalScope()){
    if(!scope)return;
    const own=proposalKey(scope);
    S.foreignProposal=null;S.olderProposal=null;
    // Another tab may be actively editing. Offer a copy, never take it over.
    // A different manuscript revision is eligible ONLY for text download.
    try{
      const raw=localStorage.getItem(own),r=raw?JSON.parse(raw):null;
      if(usableProposal(r,scope)){restoreProposal(r,own,raw);return;}
      const stem=proposalStem(scope),records=[],older=[];
      for(let i=0;i<localStorage.length;i++){
        const key=localStorage.key(i);if(key===own||!key.startsWith(stem))continue;
        const saved=getLocal(key);
        if(usableProposal(saved,scope)){const copy={...saved,recordKey:key};if(!ignoredProposal(copy,"foreign"))records.push(copy);}
        else if(sameProposalIdentity(saved?.scope,scope)&&Number.isInteger(saved.scope.revision)&&saved.scope.revision<scope.revision&&usableProposal(saved,saved.scope)){
          const copy={...saved,recordKey:key};if(!ignoredProposal(copy,"old"))older.push(copy);
        }
      }
      S.foreignProposal=records.sort((a,b)=>b.time-a.time)[0]||null;
      S.olderProposal=older.sort((a,b)=>b.time-a.time)[0]||null;
    }catch{}
  }
  function restoreProposal(record,key=null,raw=null){
    if(!usableProposal(record,proposalScope()))return;
    S.reply={...record.reply};
    // Cached reference metadata is only a locator, not an authority. Keep
    // the text if a malformed reference is encountered; do not display it.
    const origin=S.book.chapters.find(c=>c.id===S.draft.chapter_id);
    const scopedSource=r=>{
      const ch=S.book.chapters.find(c=>c.id===r?.chapter_id);
      if(!origin||!ch)return false;
      const bound=ch.id===origin.id?Math.min(ch.characters,S.draft.visible_until??ch.characters):ch.characters;
      return ch.ordinal<=origin.ordinal&&typeof r.quote==="string"&&Number.isInteger(r.offset)&&r.offset>=0&&r.offset+cpLength(r.quote)<=bound;
    };
    S.reply.sources=(S.reply.sources||[]).filter(scopedSource);
    S.reply.authorReferences=(S.reply.authorReferences||[]).filter(r=>scopedSource(r)&&r.draft_id===S.draft.id&&r.source_revision===S.book.revision);
    S.proposalScope=record.scope;S.proposalStoredKey=key;S.proposalStoredRaw=raw;S.recoveredProposal=true;S.proposalStorageError=false;
    S.editingCandidate=false;S.foreignProposal=null;S.conversationId=null;
  }
  function proposalRecovery(d){
    if(S.reply||S.partial)return null;
    const r=S.foreignProposal,old=S.olderProposal;
    if(usableProposal(r,proposalScope()))return el("div",{className:"f-recovery f-proposal-recovery"},"另一个页面有同版未采纳建议。",
      button("恢复副本",()=>{restoreProposal(r);writeProposal();render();},"f-text"),
      button("下载建议",()=>downloadManuscript(d.title+" · 未采纳建议",r.reply.answer),"f-text"),
      button("忽略",()=>{ignoredProposal(r,"foreign",true);S.foreignProposal=null;render();},"f-text"));
    if(sameProposalIdentity(old?.scope,proposalScope())&&usableProposal(old,old.scope))return el("div",{className:"f-recovery f-proposal-recovery"},"旧版有未采纳建议，仅供下载。",
      button("下载旧建议",()=>downloadManuscript(d.title+" · 旧版建议",old.reply.answer),"f-text"),
      button("忽略",()=>{ignoredProposal(old,"old",true);S.olderProposal=null;render();},"f-text"));
    return null;
  }
  const saveState=()=>dirty()?(S.recoveryError?"未保存 · 本地副本不可用":"未保存 · 本地副本"):"已保存";

  const canLeave=()=>{
    if(writing){status("正在保存，请稍候。");return false;}
    return (!S.reply || S.mode!=="write" || writeProposal() || proposalBackedUp() || window.confirm(proposalCurrent()?"未采纳建议无法保存到本地。请先下载建议，仍要离开？":"建议基于旧版手稿，离开后不会在新版恢复。请先下载建议，仍要离开？")) &&
      (!(S.mode==="write"&&S.partial?.text) || window.confirm("未完成的预览不会自动保存，仍要离开？")) &&
      (!dirty() || workingCopy() || window.confirm("本地副本无法保存。离开会丢失未保存修改，确定继续？"));
  };
  const cancelGeneration=(keepPreview=false)=>{
    S.request++;S.controller?.abort();S.controller=null;S.busy=false;S.pendingPrompt="";S.conversationId=null;
    if(keepPreview&&S.partial)S.partial.state="stopped";else S.partial=null;
  };
  const stopGeneration=()=>{cancelGeneration(true);S.err="";if(S.mode==="write"&&matchMedia("(max-width:760px)").matches)S.echo=false;render();if(S.mode==="write")sel("f-candidate-preview")?.scrollIntoView({block:"nearest"});};
  const clearConversation=()=>{cancelGeneration();S.turns=[];S.conversationId=null;S.pendingPrompt="";S.reply=null;S.editingCandidate=false;S.proposalScope=null;S.recoveredProposal=false;S.proposalStorageError=false;S.foreignProposal=null;S.olderProposal=null;S.proposalStoredKey=null;S.proposalStoredRaw=null;};
  const clearEcho=()=>{clearConversation();S.reply=null;S.question="";S.selected="";S.selectionEnd=null;S.selectionStart=null;S.anchor=null;};
  const status=(msg,error=false)=>{S.err=error?msg:"";S.msg=error?"":msg;const out=sel("f-status");if(out){out.textContent=msg;out.classList.toggle("error",error);}};
  const guard=async(fn)=>{try{await fn();}catch(e){status(e.message||"操作未完成",true);}};
  const run=fn=>()=>guard(fn);
  const jump=()=>window.scrollTo({top:0,behavior:"instant"});
  const advance=()=>{S.authorReferences=[];S.backlink=null;S.screen++;S.loading=false;S.bookError=false;clearEcho();S.msg="";S.err="";return S.screen;};
  const openTools=view=>{
    if(S.book && getCurrentNovelSpaceId()!==S.book.id && !selectNovelSpace(S.book.id,false,true))return;
    setWorkspaceView(view,{focus:true});
  };
  const tools=()=>el("details",{className:"f-menu"},el("summary",{},"更多工具"),
    el("div",{},el("small",{className:"f-menu-note"},"旧版工具 · 不限制阅读截止"),[["source","原作搜索"],["library","管理作品"],["workbench","原有对话"],["memory","空间记忆"],["story","角色与场景"],["settings","模型设置"]]
      .map(([key,label])=>button(label,()=>openTools(key)))));
  const head=()=>el("header",{className:"f-header"},button("InkEcho",run(shelf),"f-wordmark",{"aria-label":"回到书架"}),
    el("div",{className:"f-headlinks"},S.book?button("书架",run(shelf),"f-quiet"):null,tools()));
  function render(focusId) {
    const room=sel("f-transcript"),atBottom=!room||room.scrollHeight-room.scrollTop-room.clientHeight<50;const previousScroll=room?.scrollTop||0;
    root.replaceChildren(head(),S.book?desk():library(),el("div",{id:"f-status",role:"status",className:"f-status"+(S.err?" error":"")},S.echo&&S.err?"":S.err||S.msg));
    if(focusId)sel(focusId)?.focus({preventScroll:true});
    if(focusId==="f-question"&&S.selected&&!matchMedia("(max-width:760px)").matches)sel("f-target")?.scrollIntoView({block:"center"});

    if(sel("f-editor"))fit(sel("f-editor"),S.edit.trim()?44:118);
    if(sel("f-candidate"))fit(sel("f-candidate"),50);
    if(sel("f-question"))fit(sel("f-question"),30,116);
    const nextRoom=sel("f-transcript");if(nextRoom)nextRoom.scrollTop=atBottom||S.busy?nextRoom.scrollHeight:previousScroll;


  }
  async function refreshBooks(){
    const r=await api("/api/novels");S.books=(r.novels||[]).filter(b=>b.kind==="uploaded" || b.source?.available);
    S.loaded=true;
  }
  async function shelf(force=false){
    if(!force && !canLeave())return;
    const token=advance();S.book=null;S.chapter=null;S.draft=null;S.edit="";S.echo=false;S.loading=true;render();jump();
    try{await refreshBooks();}catch(e){if(token===S.screen){S.bookError=true;status(e.message,true);}}finally{
      if(token===S.screen){S.loading=false;render();}
    }
  }
  function library(){
    const list=S.books.map(b=>{
      const cursor=getLocal("inkecho.cursor."+b.id);
      return el("li",{},button([el("span",{className:"f-spine","aria-hidden":"true"}),el("span",{className:"f-rowmain"},el("strong",{},b.name),el("small",{},cursor?.title?"读到 · "+cursor.title:(b.source?.available?"从第一章开始":"原文暂不可用"))),el("span",{className:"f-arrow","aria-hidden":"true"},"→")],run(()=>openBook(b.id)),"f-bookrow"));
    });
    return el("section",{className:"f-shelf"},el("div",{className:"f-shelftitle"},el("h1",{},"我的书架"),button(S.importing?"正在导入…":"导入作品",()=>sel("f-files").click(),"f-primary",{disabled:S.importing})),
      el("input",{id:"f-files",hidden:true,type:"file",multiple:true,accept:".txt,.md,.markdown,.docx,.epub,.pdf,.html,.htm,.fb2",on:{change:e=>importFiles(Array.from(e.target.files))}}),
      S.loading?el("p",{className:"f-muted"},"正在读取作品…"):S.bookError?button("重试",run(()=>shelf(true))):list.length?el("ul",{className:"f-books"},list):
      el("div",{className:"f-empty"},el("div",{className:"f-pages","aria-hidden":"true"},el("i"),el("i"),el("i")),el("h2",{},"从一本作品开始"),el("p",{},"读原文，或从某一章另写一条故事线。")),
      !S.loading&&!S.bookError?button("试读《潮线校时》",run(demo),"f-text",{disabled:S.importing}):null);
  }
  async function importFiles(files){
    if(!files.length||S.importing)return;S.importing=true;S.err="";S.msg="正在导入…";render();
    try{
      // A shelf import must not inherit "replace this book" from a previous library operation.
      novelUploadTargetSpaceId="";novelUploadRetrySpaceId="";
      if(novelUploadNameInput)novelUploadNameInput.value="";
      await uploadNovelFile(files);
      if(!S.book)status(sel("novelUploadFeedbackText")?.textContent||"未完成导入，请到「管理作品」查看。",true);
    }catch(e){status(e.message,true);}finally{S.importing=false;render();}
  }
  async function demo(){
    // Never replace a real same-titled upload: demo identity lives in a local bookmark.
    const saved=getLocal("inkecho.demo.id");if(saved && S.books.some(b=>b.id===saved))return openBook(saved);
    const res=await fetch("/folio-demo.txt");if(!res.ok)throw Error("未能打开示例。你仍然可以导入自己的作品。");
    const text=await res.text();if(!text.startsWith("第一章"))throw Error("示例内容不可用。");
    const name=S.books.some(b=>b.name==="潮线校时")?"潮线校时 · 示例":"潮线校时";
    demoImport=true;try{await importFiles([new File([text],name+".txt",{type:"text/plain"})]);}finally{demoImport=false;}
  }
  let demoImport=false;
  window.addEventListener("ink:imported",e=>{if(demoImport)putLocal("inkecho.demo.id",e.detail.id);
    if(e.detail.readable)guard(async()=>{await refreshBooks();await openBook(e.detail.id,true);});
  });
  function removedBook(id,local=false){
    if(typeof id!=="string"||!id)return;
    removedBooks.add(id);
    try{
      const prefixes=["inkecho.working."+id+".","inkecho.proposal.v1."+id+"."];
      for(let i=localStorage.length-1;i>=0;i--){
        const key=localStorage.key(i);if(key&&prefixes.some(prefix=>key.startsWith(prefix)))localStorage.removeItem(key);
      }
      localStorage.removeItem("inkecho.cursor."+id);
      if(getLocal("inkecho.demo.id")===id)localStorage.removeItem("inkecho.demo.id");
      if(local)putLocal("inkecho.bookRemoved",{id,time:Date.now()});
    }catch{}
    if(S.book?.id===id){
      if(local)guard(()=>shelf(true));
      else status("此作品已在另一页面移除。本页文字可下载，但无法再保存。",true);
    }
  }
  window.addEventListener("ink:removed",e=>removedBook(e.detail?.id,true));
  window.addEventListener("storage",e=>{if(e.key==="inkecho.bookRemoved"&&e.newValue){try{removedBook(JSON.parse(e.newValue).id);}catch{}}});
  async function openBook(id,force=false){
    if(!force && !canLeave())return;const token=advance();S.loading=true;S.book=null;S.draft=null;S.edit="";S.chapter=null;S.echo=false;render();
    try{const {book}=await api(endpoint("book",{novel_space_id:id}));if(token!==S.screen)return;
      S.book=book;removedBooks.delete(book.id);S.tab="read";S.mode="ask";
      const stored=getLocal("inkecho.cursor."+id), ch=book.chapters.find(c=>c.id===stored?.id)||book.chapters[0];
      if(ch){await loadPage(ch.id,stored?.id===ch.id&&stored?.revision===book.revision?stored.offset:0,true);}
      else{S.loading=false;render();status("这份作品暂时没有可读章节，请到「管理作品」检查原文。",true);}
    }catch(e){if(token===S.screen){S.loading=false;render();status(e.message,true);}}
    jump();
  }
  async function loadPage(id,offset=0,force=false,source=null){
    if(!force&&!canLeave())return;
    S.backlink=source && S.reply && S.mode==="ask"?{chapter:S.chapter.id,offset:S.chapter.offset,reply:S.reply,question:S.question,turns:S.turns,conversationId:S.conversationId,selected:S.selected,selectionEnd:S.selectionEnd,selectionStart:S.selectionStart,scroll:window.scrollY}:null;
    const previous=S.chapter;const token=++S.screen;S.loading=true;clearEcho();S.err="";S.msg="";S.tab="read";S.draft=null;S.edit="";render();
    try {
      const {chapter}=await api(endpoint("chapter",{novel_space_id:S.book.id,chapter_id:id,offset:offset||0}));if(token!==S.screen)return;
      if(chapter.source_revision!==S.book.revision)throw Error("原文已更新，请回书架重新打开，以免引用错版。");
      S.chapter=chapter;S.anchor=source;if(source)S.echo=false;else putLocal("inkecho.cursor."+S.book.id,{revision:S.book.revision,id,title:chapter.title,offset:chapter.offset});S.loading=false;render();
      if(source)sel("f-target")?.scrollIntoView({block:"center"});else jump();
    }catch(e){if(token===S.screen){S.loading=false;S.chapter=previous;render();status(e.message,true);}}
  }
  async function returnToAnswer(){
    const back=S.backlink;if(!back)return;
    await loadPage(back.chapter,back.offset,true);
    if(S.chapter?.id!==back.chapter || S.chapter.offset!==back.offset)return;
    S.echo=true;S.mode="ask";S.reply=back.reply;S.turns=back.turns;S.conversationId=back.conversationId;S.selected=back.selected;S.selectionEnd=back.selectionEnd;S.selectionStart=back.selectionStart;S.question=back.question||"";
    render();window.scrollTo({top:back.scroll,behavior:"instant"});
  }
  function changeTab(tab){
    if(S.tab===tab || !canLeave())return;advance();S.tab=tab;S.draft=null;S.edit="";S.mode=tab==="read"?"ask":"write";S.echo=false;render();jump();
  }
  function desk(){
    const b=S.book, c=S.chapter;
    return el("section",{className:"f-desk"},el("div",{className:"f-bookbar"},el("div",{},el("p",{className:"f-kicker"},"书桌"),el("h1",{},b.title)),
      el("div",{className:"f-tabs","aria-label":"书桌视图"},["read","draft"].map((t,i)=>button(i?"手稿":"原作",()=>changeTab(t),"",{"aria-pressed":String(t===S.tab)})))),
      el("div",{className:"f-layout"+(S.echo?" with-echo":"")},el("section",{className:"f-paper","aria-label":S.tab==="read"?"原作阅读":"手稿编辑"},
        S.tab==="read"?reader(b,c):editor(b,c)),S.echo?echoPanel():null));
  }
  function chapterChooser(b,c){
    const counts=new Map();for(const chapter of b.chapters)counts.set(chapter.title,(counts.get(chapter.title)||0)+1);
    const choose=el("select",{id:"f-chapters","aria-label":"章节目录",disabled:S.loading,on:{change:e=>{const id=e.target.value;e.target.value=c?.id||"";guard(()=>loadPage(id));}}},
      b.chapters.map((ch,i)=>el("option",{value:ch.id,selected:ch.id===c?.id},(counts.get(ch.title)>1?String(i+1).padStart(2,"0")+" · ":"")+ch.title)));
    return el("label",{className:"f-chapterlabel"},el("span",{},"目录"),choose);
  }
  function echoToggle(mode){
    return button(S.echo?"收起对话":(mode==="ask"?"聊聊原作":"一起写"),()=>{S.echo=!S.echo;S.mode=mode;render(S.echo?"f-question":null);},"f-outline",{"aria-expanded":String(S.echo),"aria-controls":"f-echo"});
  }
  function reader(b,c){
    if(!c)return el("div",{className:"f-readpad"},S.loading?"正在读入原文…":"没有可读章节");
    const ix=b.chapters.findIndex(ch=>ch.id===c.id),prev=b.chapters[ix-1],pages=Math.max(1,Math.ceil(c.characters/PAGE_SIZE)),page=Math.floor(c.offset/PAGE_SIZE)+1;
    const previous=()=>c.offset?loadPage(c.id,Math.max(0,c.offset-PAGE_SIZE)):loadPage(prev.id,Math.max(0,Math.floor((prev.characters-1)/PAGE_SIZE)*PAGE_SIZE));
    const nodes=[],text=c.text||"",target=S.anchor?.quote||S.selected,loc=S.anchor?text.indexOf(target):S.selected?Array.from(text).slice(0,Math.max(0,S.selectionStart-c.offset)).join("").length:-1;
    if(loc>=0)nodes.push(text.slice(0,loc),el("mark",{id:"f-target"},target),text.slice(loc+target.length));else nodes.push(text);
    const textNode=el("div",{id:"f-original",className:"f-prose",tabindex:0,on:{mouseup:pickSelection,keyup:pickSelection,touchend:()=>setTimeout(pickSelection,30)}},nodes);
    return el("div",{},el("div",{className:"f-paperbar"},chapterChooser(b,c),S.backlink?button("返回答复",run(returnToAnswer),"f-outline"):echoToggle("ask")),el("article",{className:"f-readpad","aria-busy":String(S.loading)},
      el("p",{className:"f-kicker"},"原作 · "+String(ix+1).padStart(2,"0")+" / "+String(b.chapters.length).padStart(2,"0")+(pages>1&&!S.backlink?" · "+page+" / "+pages+" 页":"")),
      el("h2",{},c.title),S.backlink?button("‹ 返回答复",run(returnToAnswer),"f-text f-back"):null,textNode,
      S.backlink?el("div",{className:"f-foot"},button("返回答复",run(returnToAnswer),"f-text")):el("div",{className:"f-foot"},button(c.offset?"上一页":"上一章",run(previous),"f-text",{disabled:S.loading||(!c.offset&&ix<1)}),
      button("继续写",run(()=>newDraft(c.id,true)),"f-text",{disabled:S.loading}),button(c.next_offset!=null?"下一页":"下一章",run(()=>{if(c.next_offset!=null){return loadPage(c.id,c.next_offset);}return loadPage(b.chapters[ix+1].id);}),"f-text",{disabled:S.loading||(c.next_offset==null&&ix>=b.chapters.length-1)}))));
  }
  function pickSelection(){
        sel("f-context-actions")?.remove();
    const range=window.getSelection(),container=sel("f-original");
    if(!range?.rangeCount||!container?.contains(range.anchorNode)||!container.contains(range.focusNode))return;
    const raw=range.toString(),t=Array.from(raw.trim()).slice(0,1200).join("");if(!t)return;
    const before=document.createRange();before.selectNodeContents(container);const start=range.getRangeAt(0);
    before.setEnd(start.startContainer,start.startOffset);
    const begin=S.chapter.offset+cpLength(before.toString())+cpLength(raw.slice(0,raw.indexOf(t)));
    const end=begin+cpLength(t),r=start.getBoundingClientRect(),bubble=el("div",{id:"f-context-actions",className:"f-context-actions",role:"toolbar","aria-label":"选中文字操作"});
    const selectPassage=()=>{clearConversation();S.selected=t;S.selectionStart=begin;S.selectionEnd=end;S.anchor=null;};
    bubble.append(button("问这段",()=>{selectPassage();S.echo=true;S.mode="ask";render("f-question");}),button("从这里改写",run(async()=>{selectPassage();await newDraft(S.chapter.id,true,true); })));
    bubble.addEventListener("pointerdown",e=>e.preventDefault());
    root.append(bubble);const w=bubble.offsetWidth;Object.assign(bubble.style,{left:Math.max(8,Math.min(innerWidth-w-8,r.left+(r.width-w)/2))+"px",top:Math.max(8,r.top-48)+"px"});

  }
  async function bookAgain(id){const {book}=await api(endpoint("book",{novel_space_id:id}));if(S.book?.id===id)S.book=book;}
  function fit(area,min=40,max=100000){area.style.height="auto";area.style.height=Math.min(max,Math.max(min,area.scrollHeight+2))+"px";}
  const repeated=answer=>{const normalize=v=>v.normalize("NFC").replace(/\s+/gu,"").trim();const a=normalize(answer||""),d=normalize(S.edit||"");return !!a&&d.endsWith(a);};
  const candidateHint=reply=>!proposalCurrent()?"建议基于旧版手稿，仅可下载或舍弃。":repeated(reply.answer)?"没有生成新文字。可改写后采纳。":(reply.truncated&&!reply.authorEdited?"正文因长度限制未完成，请编辑后再采纳。":(reply.trimmedPrefix?"已略去与稿件重复的开头。":""));
  function literalRepeat(reply){
    const m=reply?.literal_repeat,b=S.book,d=S.draft;
    if(!m||reply.authorEdited||!b||!d||dirty()||m.policy!=="literal_repeat_warning_v1"||m.book_id!==b.id||m.source_revision!==b.revision||m.draft_id!==d.id||m.draft_revision!==d.revision||m.anchor_chapter_id!==d.chapter_id)return null;
    const origin=b.chapters.find(c=>c.id===d.chapter_id);if(!origin)return null;
    const cut=Math.min(origin.characters,d.visible_until??origin.characters);
    if(m.visible_until!==cut||typeof m.quote!=="string"||!Number.isInteger(m.visible_chars)||!Number.isInteger(m.han_chars)||(m.visible_chars<80&&m.han_chars<50))return null;
    const positions=[m.candidate_offset,m.candidate_end,m.source_offset,m.source_end,m.context_offset,m.context_end,m.source_bound];
    if(positions.some(x=>!Number.isInteger(x)||x<0)||m.source_offset>=m.source_end||m.candidate_offset>=m.candidate_end||m.context_offset>m.source_offset||m.context_end<m.source_end||m.context_end>m.source_bound)return null;
    const q=cpLength(m.quote),answer=Array.from(reply.answer||""),context=Array.from(m.context||"");
    if(m.source_end-m.source_offset!==q||m.candidate_end-m.candidate_offset!==q||m.context_end-m.context_offset!==context.length||answer.slice(m.candidate_offset,m.candidate_end).join("")!==m.quote||context.slice(m.source_offset-m.context_offset,m.source_end-m.context_offset).join("")!==m.quote)return null;
    if(m.source_kind==="source"){
      const ch=b.chapters.find(c=>c.id===m.source_id);if(!ch||ch.ordinal>origin.ordinal||m.source_bound!==(ch.id===origin.id?cut:ch.characters))return null;
    }else if(m.source_kind==="draft"){
      if(m.source_id!==d.id||cut<(d.visible_until??origin.characters)||m.source_bound!==cpLength(d.text||"")||Array.from(d.text||"").slice(m.context_offset,m.context_end).join("")!==m.context)return null;
    }else return null;
    return m;
  }
  function updateCandidate(){const reply=S.reply,n=sel("f-adopt");if(!reply||!n)return;n.disabled=!proposalCurrent()||!reply.answer.trim()||repeated(reply.answer)||(reply.truncated&&!reply.authorEdited);sel("f-hint").textContent=candidateHint(reply);const recovery=sel("f-proposal-status");if(recovery)recovery.textContent=S.proposalStorageError?"本地建议副本无法保存，请下载。":S.recoveredProposal?"已恢复未采纳建议":"";if(!literalRepeat(reply))sel("f-repeat-warning")?.remove();}
  const repeatLink=reply=>{const match=literalRepeat(reply);return match?button("与前文有 "+match.visible_chars+" 字连续重复",run(()=>showLiteralRepeat(reply)),"f-text f-repeat-warning",{id:"f-repeat-warning","aria-label":"与前文有 "+match.visible_chars+" 字连续重复，查看原文"}):null;};
  async function showLiteralRepeat(reply){
    const match=literalRepeat(reply),b=S.book,d=S.draft;if(!match||S.reply!==reply)return;
    const edited=sel("f-candidate"),editor=S.lastWritingEditor==="f-candidate"&&edited?edited:sel("f-editor");
    const position=editor?{id:editor.id,start:editor.selectionStart,end:editor.selectionEnd,direction:editor.selectionDirection,top:editor.scrollTop,left:editor.scrollLeft,x:window.scrollX,y:window.scrollY}:null;
    const narrow=matchMedia("(max-width:760px),(pointer:coarse)").matches;
    const {dialog,body}=paperDialog("与前文重复的片段");dialog.classList.add("f-repeat-dialog");
    body.textContent="正在核对…";
    const same=()=>dialog.open&&S.reply===reply&&literalRepeat(reply)===match;
    dialog.addEventListener("close",()=>requestAnimationFrame(()=>{
      if(!position||S.book?.id!==b.id||S.draft?.id!==d.id)return;
      const area=sel(position.id);if(!area)return;
      if(!narrow)area.focus({preventScroll:true});
      area.setSelectionRange(position.start,position.end,position.direction);area.scrollTop=position.top;area.scrollLeft=position.left;window.scrollTo({left:position.x,top:position.y,behavior:"instant"});
    }));
    const marked=(text,start,end)=>{
      const chars=Array.from(text);return el("div",{className:"f-prose"},chars.slice(0,start).join(""),el("mark",{},chars.slice(start,end).join("")),chars.slice(end).join(""));
    };
    try{
      // Verify the current book/revision and saved draft without fetching any
      // source page past the allowed cutoff. The scoped context came from the
      // verified generation response; no model request or navigation.
      const [{book},{draft}]=await Promise.all([api(endpoint("book",{novel_space_id:b.id})),api(endpoint("draft",{novel_space_id:b.id,draft_id:d.id}))]);
      if(!dialog.open||!dialog.isConnected)return;
      if(!same()||book.id!==b.id||book.revision!==match.source_revision||draft.id!==match.draft_id||draft.revision!==match.draft_revision||draft.chapter_id!==match.anchor_chapter_id||draft.visible_until!==d.visible_until)throw Error("原文或手稿版本已变更，旧重复位置不再显示。");
      if(match.source_kind==="draft"&&Array.from(draft.text||"").slice(match.context_offset,match.context_end).join("")!==match.context)throw Error("手稿位置已变更。");
      const a=match.source_offset-match.context_offset,z=match.source_end-match.context_offset,sourceTitle=match.source_kind==="source"?"原作 · "+chapterLabel(b,match.source_id):"已采纳稿 · 本分支";
      const answer=Array.from(reply.answer),left=Math.max(0,match.candidate_offset-120),right=Math.min(answer.length,match.candidate_end+120);
      const earlier=el("section",{className:"f-repeat-proof"},el("p",{className:"f-kicker"},sourceTitle),el("small",{className:"f-muted"},"第 "+(match.source_offset+1)+"–"+match.source_end+" 字符"+(match.source_kind==="source"&&match.source_id===d.chapter_id?" · 截至手稿起点":"")),marked(match.context,a,z));
      const current=el("section",{className:"f-repeat-proof"},el("p",{className:"f-kicker"},"续写建议"),marked(answer.slice(left,right).join(""),match.candidate_offset-left,match.candidate_end-left));
      body.replaceChildren(earlier,current,el("p",{className:"f-peek-bound"},"高亮是逐字相同的文字（含标点，不计空白字数）。引用或保留与否，由你决定。"));
    }catch(e){if(dialog.open)body.textContent=e.message||"重复位置未能核对。";}
  }
  function candidate(){
    if(S.partial)return el("section",{className:"f-candidate",id:"f-candidate-preview"},
      el("div",{className:"f-candidate-caption"},el("span",{"aria-live":"polite"},S.busy?"✧ 正在起草…":S.partial.state==="stopped"?"已停止 · 未完成预览":"生成中断 · 未完成预览"),
        S.busy?button("停止",stopGeneration,"f-outline",{"aria-label":"停止生成"}):[S.partial.text?button("下载预览",()=>downloadManuscript(S.draft.title+" · 未完成预览",S.partial.text),"f-text"):null,button("收起预览",()=>{S.partial=null;render();},"f-text")]),
      el("div",{id:"f-stream-candidate",className:"f-candidate-text"},S.partial.text),
      !S.busy?el("small",{className:"f-cite-note"},S.err?S.err+"。预览没有采纳到手稿。":"预览没有采纳到手稿，可复制需要的文字。"):null);
    if(!S.reply)return null;
    const reply=S.reply, edit=el("textarea",{id:"f-candidate",className:"f-candidate-text","aria-label":"编辑候选段落",on:{focus:()=>{S.lastWritingEditor="f-candidate";},input:e=>{S.lastWritingEditor="f-candidate";if(reply.answer!==e.target.value)reply.authorEdited=true;reply.answer=e.target.value;writeProposal();fit(e.target,50);updateCandidate();},keydown:e=>{if(e.altKey&&e.shiftKey&&e.key.toLowerCase()==="f"){e.preventDefault();searchPrevious();}}}});
    edit.value=reply.answer;
    return el("section",{className:"f-candidate",id:"f-candidate-preview"},el("div",{className:"f-candidate-caption"},el("span",{},"✧ 续写建议"),proposalCurrent()?button(S.editingCandidate?"完成编辑":"编辑",()=>{S.editingCandidate=!S.editingCandidate;render(S.editingCandidate?"f-candidate":null);},"f-text"):null),
      S.editingCandidate?edit:el("div",{className:"f-candidate-text"},reply.answer),
      el("small",{id:"f-proposal-status",className:"f-muted"},S.proposalStorageError?"本地建议副本无法保存，请下载。":S.recoveredProposal?"已恢复未采纳建议":""),
      repeatLink(reply),
      proposalCurrent()&&reply.sources?.length?el("details",{className:"f-sources"},el("summary",{},"此次参考的原文"),
        canReuseReferences(reply)?button("复用本次参考",()=>reuseReferences(reply),"f-text f-reuse-references",{disabled:S.busy}):null,
        el("small",{className:"f-muted"},"这些片段是提供给模型的上下文，不代表已核对建议。"),reply.sources.map(src=>button([el("strong",{},src.title),el("span",{},src.quote)],run(()=>peekSource(src)),"f-cite"))):null,
      el("p",{id:"f-hint",className:"f-cite-note"},candidateHint(reply)),
      el("div",{className:"f-candidate-actions"},
        button("采纳",run(async()=>{if(!proposalCurrent()||!reply.answer.trim()||repeated(reply.answer)||(reply.truncated&&!reply.authorEdited))return;await mutate("accept",[S.edit.trimEnd(),reply.answer.trim()].filter(Boolean).join("\n\n"));}),"f-primary",{id:"f-adopt",disabled:!proposalCurrent()||!reply.answer.trim()||repeated(reply.answer)||(reply.truncated&&!reply.authorEdited)}),
        button("下载建议",()=>downloadManuscript(S.draft.title+" · 未采纳建议",reply.answer),"f-text"),
        button("舍弃",()=>{if(S.turns.length)S.turns.at(-1).note="已舍弃本段建议。";removeProposal();S.reply=null;S.proposalScope=null;S.editingCandidate=false;S.recoveredProposal=false;S.proposalStorageError=false;render("f-question");},"f-text")));
  }
  function chapterLabel(b,id){
    const ch=b.chapters.find(c=>c.id===id);
    if(!ch)return "";
    return (b.chapters.filter(c=>c.title===ch.title).length>1?String(ch.ordinal).padStart(2,"0")+" · ":"")+ch.title;
  }
  const refKey=r=>r.chapter_id+":"+r.offset+":"+r.end;
  const sameReferenceScope=r=>r.draft_id===S.draft?.id&&r.source_revision===S.book?.revision;
  function canReuseReferences(reply){
    return !!reply?.authorReferences?.length&&reply.referenceRevision===S.draft?.revision&&reply.authorReferences.every(sameReferenceScope);
  }
  function reuseReferences(reply){
    if(S.busy||S.reply!==reply||!canReuseReferences(reply))return;
    const existing=new Set(S.authorReferences.map(refKey)),added=reply.authorReferences.filter(r=>!existing.has(refKey(r)));
    if(S.authorReferences.length+added.length>3){status("下次续写最多带入三处参考，请先移除不需要的原文。",true);return;}
    S.authorReferences.push(...added);fillReferences();status("已加入下次续写参考，起草时使用。");
  }
  function referenceTray(){
    const box=el("div",{id:"f-author-references",className:"f-author-references"});
    fillReferences(box);return box;
  }
  function fillReferences(box=sel("f-author-references")){
    if(!box)return;
    box.hidden=!S.authorReferences.length;
    const remove=r=>{S.authorReferences=S.authorReferences.filter(x=>refKey(x)!==refKey(r));fillReferences(box);};
    box.replaceChildren(el("span",{className:"f-ref-caption"},"下次续写参考"),
      ...S.authorReferences.map(r=>{const label=chapterLabel(S.book,r.chapter_id)+" · "+Array.from(r.quote).slice(0,18).join("")+(cpLength(r.quote)>18?"…":"");
        return el("span",{className:"f-ref-chip"},button(label,run(()=>peekSource(r,true)),"f-ref-open",{title:r.quote,"aria-label":"查看参考原文 "+label}),
          button("×",()=>remove(r),"f-text f-ref-remove",{"aria-label":"移除参考 "+label,disabled:S.busy}));}),
      button("清空",()=>{S.authorReferences=[];fillReferences(box);},"f-text f-ref-clear",{disabled:S.busy}));
  }
  function editor(b,c){
    const d=S.draft;
    const actions=el("div",{className:"f-paperbar"},d?button("‹ 全部手稿",()=>{if(!canLeave())return;advance();S.draft=null;S.edit="";S.echo=false;render();},"f-text"):el("span",{className:"f-kicker"},"写作"),d?echoToggle("write"):null);
    if(!d)return el("div",{},actions,el("section",{className:"f-readpad"},el("h2",{},"手稿"),
      el("ul",{className:"f-books"},b.drafts.map(x=>el("li",{},button([el("span",{className:"f-rowmain"},el("strong",{},x.title),el("small",{},chapterLabel(b,x.chapter_id))),el("span",{},"→")],run(()=>openDraft(x.id)),"f-bookrow")))),
      button("新建手稿",run(()=>newDraft(c?.id||b.chapters[0]?.id)),"f-primary",{disabled:!b.chapters.length})));
    const area=el("textarea",{readonly:writing,id:"f-editor",className:"f-editor","aria-label":"手稿正文",placeholder:"写下第一句…",on:{focus:()=>{S.lastWritingEditor="f-editor";},input:e=>{S.lastWritingEditor="f-editor";
      S.edit=e.target.value;workingCopy();fit(e.target,S.edit.trim()?44:118);sel("f-save").disabled=!dirty()||writing;sel("f-savestate").textContent=saveState();sel("f-undo").disabled=dirty()||writing||d.can_undo===false;updateCandidate();
    },keydown:e=>{if(e.altKey&&e.shiftKey&&e.key.toLowerCase()==="f"){e.preventDefault();searchPrevious();return;}if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="s"){e.preventDefault();if(dirty())guard(()=>mutate("save",S.edit));}}}});
    area.value=S.edit;
    return el("div",{},actions,el("section",{className:"f-readpad"},el("div",{className:"f-draft-title"},el("h2",{},d.title),el("details",{className:"f-menu f-draft-menu"},el("summary",{"aria-label":"手稿操作"},"···"),el("div",{},
      button("重命名",run(async()=>{let title=window.prompt("手稿名",d.title)?.trim();if(title&&title!==d.title)await mutate("save",S.edit,title.slice(0,80));})),
      button("版本记录",run(draftHistory)),button("导出 Markdown",exportManuscript),button("另存为分支",run(forkDraft))))),
      el("div",{className:"f-manuscript-origin"},button("原作 · "+(chapterLabel(b,d.chapter_id)||"手稿起点")+" ›",run(()=>peekSource()),"f-text"),button("查前文",run(searchPrevious),"f-text f-source-search",{"aria-label":"查前文","aria-keyshortcuts":"Alt+Shift+F",title:"查前文（Alt+Shift+F）"}),el("small",{},d.parent_id?"分支手稿":"从此处另写，不改动原作")),
      referenceTray(),
      S.conflict?el("div",{id:"f-conflict",className:"f-recovery",role:"alert"},"此稿已在另一页面更新，本页文字仍在。",button("查看最新稿",run(recoverConflict),"f-text"),button("下载本页",()=>downloadManuscript(d.title+" · 本页",S.edit),"f-text")):null,
      area,candidate(),proposalRecovery(d),S.olderCopy?el("p",{className:"f-recovery",role:"status"},"有另一份未保存副本。",
        S.olderCopy.baseRevision===d.revision&&!dirty()?button("恢复",()=>{S.edit=S.olderCopy.text;workingCopy();render("f-editor");},"f-text"):null,
        button("下载副本",()=>downloadManuscript(S.olderCopy.title+" · 未保存",S.olderCopy.text),"f-text"),
        S.olderCopy.baseRevision!==d.revision?button("查看副本",()=>viewCopy(S.olderCopy),"f-text"):null,
        button("清除",()=>{if(!confirm("清除这份本地副本？"))return;localStorage.removeItem(S.olderCopy.key);S.olderCopy=olderCopy(S.draft);render();},"f-text")):null,
      el("div",{className:"f-edittools f-editor-tools"},el("small",{id:"f-savestate",className:"f-muted"},saveState()),
      button("保存",run(()=>mutate("save",S.edit)),"f-text",{id:"f-save",disabled:!dirty()||writing}),
      button("撤销",run(async()=>{if(!canLeave())return;await mutate("undo");}),"f-text",{id:"f-undo",disabled:dirty()||writing||d.can_undo===false}))));
  }
  function exportManuscript(){
    if(!S.draft)return;
    if(dirty()&&!window.confirm("导出当前编辑中的版本？这不会替你保存手稿。"))return;
    downloadManuscript(S.draft.title,S.edit);
  }
  function downloadManuscript(title,text){
    let name=Array.from(title.replace(/[<>:"/\\|?*]/g,"_")).filter(c=>c.charCodeAt(0)>=32).slice(0,90).join("").trim().replace(/[. ]+$/g,"")||"手稿";
    if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name))name="_"+name;
    const a=document.createElement("a"),url=URL.createObjectURL(new Blob(["# "+title.replace(/[\r\n]+/g," ")+"\n\n"+text+"\n"],{type:"text/markdown;charset=utf-8"}));
    a.href=url;a.download=name+".md";document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
  function populateDraft(d,restore=false){if(S.draft?.id!==d.id)S.authorReferences=[];S.lastWritingEditor="f-editor";S.conflict=false;S.draft=d;S.edit=d.text||"";S.tab="draft";S.mode="write";S.recoveryError=false;
    if(restore){const copy=getLocal(recoveryKey(d));if(copy&&typeof copy.text==="string")S.edit=copy.text;loadProposal();}
    S.olderCopy=olderCopy(d);
  }
  async function newDraft(ch,withEcho=false,rewrite=false){
    if(!ch||!canLeave())return;
    const b=S.book,anchor=S.chapter?.id===ch?(rewrite?S.selectionStart:S.chapter.offset+cpLength(S.chapter.text)):null;
    const chapter=b.chapters.find(c=>c.id===ch),base=(chapter?.title||"新手稿").slice(0,58)+(rewrite?" · 改写":" · 续写");
    let title=base,i=2;while(b.drafts.some(d=>d.title===title))title=base+" "+i++;
    const t=advance(),{draft}=await api("/api/studio/draft",{action:"create",novel_space_id:b.id,source_revision:b.revision,chapter_id:ch,title,...(anchor!=null?{visible_until:anchor}:{})});
    if(t!==S.screen)return;populateDraft(draft);await bookAgain(b.id);S.echo=withEcho;render(withEcho?"f-question":"f-editor");jump();
  }
  async function openDraft(id){
    if(!canLeave())return;const t=advance(),bid=S.book.id;const {draft}=await api(endpoint("draft",{novel_space_id:bid,draft_id:id}));if(t!==S.screen)return;
    populateDraft(draft,true);S.echo=false;render("f-editor");
  }
  let writing=false;
  async function forkDraft(){
    if(!S.draft||!canLeave())return;
    const local=dirty()?S.edit:null,parent=S.draft.id;
    await mutate("fork");
    if(local!==null&&S.draft?.parent_id===parent){
      S.edit=local;workingCopy();render("f-editor");
      await mutate("save",local);
      status("已另存为分支；原手稿未改动。");
    }
  }
  async function mutate(action,text,title,fromAsk=false,version=null){
    if(writing)throw Error("正在保存，请稍候。");
    if(S.busy&&!fromAsk){cancelGeneration();render();}
    if(!fromAsk)S.partial=null;
    const d=S.draft,b=S.book;if(!d||!b)throw Error("请先打开手稿。");
    const t=S.screen, priorEdit=S.edit, priorReply=S.reply, priorEditing=S.editingCandidate, priorScope=S.proposalScope, key=recoveryKey(d,b);writing=true;
    if(priorReply&&proposalCurrent())writeProposal();
    if(sel("f-editor"))sel("f-editor").readOnly=true;if(sel("f-save"))sel("f-save").disabled=true;if(sel("f-undo"))sel("f-undo").disabled=true;
    try{const {draft}=await api("/api/studio/draft",{action,novel_space_id:b.id,source_revision:b.revision,chapter_id:d.chapter_id,draft_id:d.id,expected_revision:d.revision,
        ...(version!=null?{version}:{}),...(text!==undefined?{text}:{}),...(action==="fork"?{title:Array.from(d.title).slice(0,90).join("")+" · 分支"}:(title?{title}:{}))});
      if(t!==S.screen || S.draft?.id!==d.id)return;
      const concurrentEdit=S.edit!==priorEdit?S.edit:null;try{if(action!=="fork")localStorage.removeItem(key);}catch{}populateDraft(draft);if(concurrentEdit!=null){S.edit=concurrentEdit;workingCopy();}

      if(action==="accept"&&S.turns.length)S.turns.at(-1).note="已采纳到手稿。";
      if(action==="accept")removeProposal(priorScope);
      const keepProposal=action==="save"||action==="undo";
      S.reply=keepProposal?priorReply:null;S.proposalScope=keepProposal?priorScope:null;S.editingCandidate=keepProposal&&proposalCurrent()&&priorEditing;
      S.foreignProposal=null;S.olderProposal=null;if(!keepProposal){S.recoveredProposal=false;S.proposalStorageError=false;S.proposalStoredKey=null;S.proposalStoredRaw=null;}
      S.conversationId=null;if(action==="fork"||action==="restore"){S.turns=[];S.question="";}await bookAgain(b.id);writing=false;render();status(({save:"已保存",accept:"已采纳，可撤销",undo:"已撤销上次保存",fork:"已打开新分支",restore:"已恢复为新版本，可撤销"})[action]);
    }catch(e){if(e.message.includes("稿件已在其他页面修改")){if(t===S.screen){S.conflict=true;workingCopy();render();sel("f-conflict")?.scrollIntoView({block:"nearest"});}}throw e;
    }finally{writing=false;if(sel("f-editor"))sel("f-editor").readOnly=false;if(sel("f-save"))sel("f-save").disabled=!dirty();if(sel("f-undo"))sel("f-undo").disabled=dirty()||S.draft?.can_undo===false;}
  }
  function paperDialog(title,backLabel="返回手稿"){
    const dialog=el("dialog",{className:"f-dialog f-paper-dialog","aria-label":title});
    const body=el("div",{className:"f-peek-body"}),close=button(backLabel,()=>dialog.close(),"f-outline");
    dialog.append(el("header",{},el("h2",{},title),close),body);
    dialog.addEventListener("close",()=>dialog.remove());root.append(dialog);dialog.showModal();return {dialog,body};
  }
  async function draftHistory(){
    const b=S.book,d=S.draft;if(!b||!d||S.busy||writing)return;
    root.querySelector(".f-draft-menu[open]")?.removeAttribute("open");
    const area=sel("f-editor"),position=area?{start:area.selectionStart,end:area.selectionEnd,direction:area.selectionDirection,x:window.scrollX,y:window.scrollY}:null;
    let restoring=false;
    const {dialog,body}=paperDialog("版本记录");dialog.classList.add("f-history-dialog");
    dialog.addEventListener("close",()=>requestAnimationFrame(()=>{
      if(restoring||!position||S.draft?.id!==d.id||S.draft?.revision!==d.revision)return;
      const editor=sel("f-editor");if(!editor)return;
      if(!matchMedia("(max-width:760px),(pointer:coarse)").matches)editor.focus({preventScroll:true});
      editor.setSelectionRange(position.start,position.end,position.direction);window.scrollTo({left:position.x,top:position.y,behavior:"instant"});
    }));
    const scope={novel_space_id:b.id,source_revision:b.revision,draft_id:d.id,expected_revision:d.revision};
    let epoch=0,rows=[],next=null;
    const live=()=>dialog.open&&dialog.isConnected&&S.draft?.id===d.id&&S.draft?.revision===d.revision;
    const textFor=v=>v.revision===d.revision?"当前版本":"版本 "+v.revision;
    function failure(e){body.replaceChildren(el("p",{role:"alert"},e.message||"版本记录暂不可用。"));}
    function list(){
      body.replaceChildren(el("div",{className:"f-history-list"},rows.map(v=>button([el("strong",{},textFor(v)),el("span",{},v.title+" · "+v.characters+" 字"),
          v.excerpt?el("span",{className:"f-history-excerpt"},(v.characters>70?"…":"")+v.excerpt):null],run(()=>detail(v)),"f-history-row"))));
      if(next!=null)body.append(button("更多版本",run(()=>read(next)),"f-text"));
    }
    async function read(before=null){
      const t=++epoch;
      try{const r=await api(endpoint("history",{...scope,...(before!=null?{before}:{})}));if(!live()||t!==epoch)return;
        rows.push(...r.versions);next=r.next_before;list();
      }catch(e){if(live()&&t===epoch)failure(e);}
    }
    async function detail(v){
      const t=++epoch;body.textContent="正在读取…";
      try{const {version}=await api(endpoint("history",{...scope,version:v.revision}));if(!live()||t!==epoch)return;
        const blocked=dirty()||!!S.reply||!!S.partial||S.busy||writing;
        const restore=button("恢复为新版本",run(async()=>{
          if(!live()||dirty()||S.reply||S.partial||S.busy||writing)return;
          restoring=true;dialog.close();await mutate("restore",undefined,undefined,false,version.revision);
        }),"f-primary",{disabled:blocked});
        body.replaceChildren(el("div",{className:"f-history-top"},button("‹ 版本记录",()=>{++epoch;list();},"f-text"),button("下载此版本",()=>downloadManuscript(version.title,version.text),"f-text")),
          el("h3",{},version.title),el("small",{className:"f-muted"},textFor(version)),
          ... (version.revision!==d.revision?[el("div",{className:"f-history-actions"},restore,el("small",{className:"f-muted"},blocked?"请先保存手稿或处理续写建议。":"当前版本仍会保留。"))]:[]),
          el("div",{className:"f-prose f-history-text"},version.text||"（空白手稿）"));
      }catch(e){if(live()&&t===epoch)failure(e);}
    }
    body.textContent="正在读取…";await read();
  }
  function searchPrevious(){
    const b=S.book,d=S.draft;if(!b||!d)return;
    const text=sel("f-editor"),edited=sel("f-candidate");
    const editor=S.lastWritingEditor==="f-candidate"&&edited?edited:text;
    const position=editor?{id:editor.id,start:editor.selectionStart,end:editor.selectionEnd,
      direction:editor.selectionDirection,top:editor.scrollTop,left:editor.scrollLeft,x:window.scrollX,y:window.scrollY}:null;
    const narrow=matchMedia("(max-width:760px),(pointer:coarse)").matches;
    let phrase="";
    const selected=window.getSelection();
    if(selected&&sel("f-candidate-preview")?.contains(selected.anchorNode)&&sel("f-candidate-preview")?.contains(selected.focusNode))phrase=selected.toString();
    if(!phrase&&editor)phrase=editor.value.slice(editor.selectionStart,editor.selectionEnd);
    const {dialog,body}=paperDialog("查前文");
    dialog.classList.add("f-source-lookup");
    const input=el("input",{type:"search",maxlength:240,"aria-label":"前文关键词",placeholder:"人物、物件、关键词…",value:Array.from(phrase.trim()).slice(0,240).join("")});
    const results=el("div",{className:"f-lookup-results","aria-live":"polite"});
    let seq=0,lastBound=d.visible_until;
    const same=()=>dialog.open&&S.book?.id===b.id&&S.book?.revision===b.revision&&S.draft?.id===d.id&&S.draft?.revision===d.revision;
    const open=src=>{
      if(!same())return;
      const detail=paperDialog(chapterLabel(b,src.chapter_id)||src.title,"‹ 查找"),page=detail.body,view=detail.dialog;
      view.setAttribute("aria-label","参考原文");view.classList.add("f-source-detail");
      const head=view.querySelector("header"),back=head.querySelector("button");
      head.append(el("div",{className:"f-source-detail-actions"},back,button("回手稿",()=>{view.close();dialog.close();},"f-text")));
      const chars=Array.from(src.context),a=src.offset-src.context_offset,z=src.end-src.context_offset,h=src.hit_offset-src.context_offset,j=src.hit_end-src.context_offset;
      if(a<0||z>chars.length||chars.slice(a,z).join("")!==src.quote||h<a||j>z||j<=h){page.textContent="原文位置不符，请重新查找。";return;}
      const prose=el("div",{className:"f-prose"},chars.slice(0,h).join(""),el("mark",{id:"f-source-hit",className:j-h<=12?"f-short-hit":""},chars.slice(h,j).join("")),chars.slice(j).join(""));
      page.append(prose);
      const note=el("small",{className:"f-muted","aria-live":"polite"});
      const pin=button("加入下次续写参考",()=>{
        if(!same()||S.busy)return;
        let start=src.offset,end=src.end,quote=src.quote;
        const selection=window.getSelection();
        if(selection?.rangeCount&&selection.toString().trim()){
          const range=selection.getRangeAt(0);
          if(prose.contains(range.startContainer)&&prose.contains(range.endContainer)){
            const before=document.createRange();before.selectNodeContents(prose);before.setEnd(range.startContainer,range.startOffset);
            start=src.context_offset+cpLength(before.toString());quote=range.toString();end=start+cpLength(quote);
          }
        }
        if(!quote.trim()||cpLength(quote)>500||start<src.context_offset||end>src.context_end||chars.slice(start-src.context_offset,end-src.context_offset).join("")!==quote){
          note.textContent="请选择不超过500字的原文。";return;
        }
        const record={draft_id:d.id,source_revision:b.revision,chapter_id:src.chapter_id,offset:start,end,quote};
        if(S.authorReferences.some(x=>refKey(x)===refKey(record))){note.textContent="已在下次续写参考中。";return;}
        if(S.authorReferences.length>=3){note.textContent="已选3处，回手稿可移除。";return;}
        S.authorReferences.push(record);fillReferences();note.textContent="已加入，起草时使用。";
      },"f-outline",{disabled:S.busy});
      pin.addEventListener("pointerdown",e=>e.preventDefault());
      view.append(el("footer",{className:"f-source-pinbar"},note,pin));
      if(src.chapter_id===d.chapter_id&&src.context_end===lastBound)page.append(el("p",{className:"f-peek-bound"},"已到手稿起点"));
      page.querySelector("mark")?.scrollIntoView({block:"center"});
    };
    const submit=async()=>{
      const q=input.value.trim(),token=++seq;
      if(!q){results.replaceChildren();return;}
      results.textContent="正在查找…";
      try{
        const r=await api("/api/studio/search",{novel_space_id:b.id,source_revision:b.revision,chapter_id:d.chapter_id,draft_id:d.id,expected_revision:d.revision,query:q});
        if(token!==seq||!same())return;
        if(r.source_revision!==b.revision||r.draft_id!==d.id||r.draft_revision!==d.revision||r.chapter_id!==d.chapter_id)throw Error("查找范围已变更，请重新打开手稿。");
        lastBound=r.visible_until;
        results.replaceChildren(...(r.sources.length?r.sources.map(src=>{
          const chars=Array.from(src.quote),a=src.hit_offset-src.offset,z=src.hit_end-src.offset;
          const snippet=(a>=0&&z<=chars.length&&z>a)?[chars.slice(0,a).join(""),el("mark",{},chars.slice(a,z).join("")),chars.slice(z).join("")]:src.quote;
          return button([el("strong",{},chapterLabel(b,src.chapter_id)||src.title),el("span",{},snippet)],()=>open(src),"f-lookup-result");
        }):[el("p",{className:"f-muted"},"截至手稿起点未找到。试试原作中的人名或物件。")]));
      }catch(e){if(token===seq&&same())results.textContent=e.message||"查找未完成，请重试。";}
    };
    const form=el("form",{className:"f-lookup-form",on:{submit:e=>{e.preventDefault();if(narrow)input.blur();submit();}}},input,el("button",{type:"submit",className:"f-primary"},"查找"));
    body.append(form,results);dialog.addEventListener("close",()=>{
      seq++;requestAnimationFrame(()=>{
        if(!position||S.draft?.id!==d.id)return;
        const area=sel(position.id);if(!area)return;
        if(!narrow)area.focus({preventScroll:true});
        area.setSelectionRange(position.start,position.end,position.direction);
        area.scrollTop=position.top;area.scrollLeft=position.left;window.scrollTo({left:position.x,top:position.y,behavior:"instant"});
      });
    });
    // Don't summon the mobile keyboard just to display prefetched results.
    if(!narrow||!input.value)input.focus();if(input.value)submit();
  }
  async function peekSource(src=null,exact=false){
    const b=S.book,d=S.draft;if(!b||!d)return;
    if(exact&&!sameReferenceScope(src))throw Error("参考原文版本已变更，请重新查找。");
    const ch=b.chapters.find(c=>c.id===(src?.chapter_id||d.chapter_id)),origin=b.chapters.find(c=>c.id===d.chapter_id);
    if(!ch||!origin||ch.ordinal>origin.ordinal)throw Error("原文位置不在手稿起点之前。");
    const bound=ch.id===origin.id?Math.min(ch.characters,d.visible_until??ch.characters):ch.characters;
    if(exact&&(!Number.isInteger(src.offset)||!Number.isInteger(src.end)||src.offset<0||src.end>bound||src.end-src.offset!==cpLength(src.quote||"")||src.offset>=src.end))throw Error("参考原文位置不符，请重新查找。");
    const end=src?Math.min(bound,(src.offset||0)+Math.max(cpLength(src.quote||""),1200)):bound;
    const start=src?Math.max(0,(src.offset||0)-450):Math.max(0,bound-3000);
    const {body,dialog}=paperDialog(src?"参考原文":"手稿起点");
    body.textContent="正在打开原文…";
    try{
      const {chapter}=await api(endpoint("chapter",{novel_space_id:b.id,source_revision:b.revision,chapter_id:ch.id,offset:start}));
      if(!dialog.open||!dialog.isConnected)return;
      if(chapter.source_revision!==b.revision)throw Error("原文版本已变更，请重新打开作品。");
      const text=Array.from(chapter.text).slice(0,Math.max(0,end-start)).join(""),position=src?Array.from(text).slice(0,Math.max(0,(src.offset||0)-start)).join("").length:-1,at=src?.quote&&text.slice(position,position+src.quote.length)===src.quote?position:-1;
      if(exact&&at<0)throw Error("参考原文未能逐字核对，请重新查找。");
      body.replaceChildren(el("p",{className:"f-kicker"},chapterLabel(b,ch.id)),el("div",{className:"f-prose"},at<0?text:[text.slice(0,at),el("mark",{},src.quote),text.slice(at+src.quote.length)]),
        el("p",{className:"f-peek-bound"},src?"此处仅供核对原文。":"↑ 这里是手稿的起点。后续原文不会作为续写依据。"));
      if(src&&at>=0)body.querySelector("mark")?.scrollIntoView({block:"center"});else body.scrollTop=src?0:body.scrollHeight;
    }catch(e){body.textContent=e.message;}
  }
  function viewCopy(copy){
    const {body}=paperDialog("未保存的副本");
    body.append(el("p",{className:"f-muted"},"此版本没有覆盖最新手稿。可以复制需要的文字。"),el("textarea",{className:"f-copy-text",readonly:true,value:copy.text,"aria-label":"旧手稿副本"}));
  }
  async function recoverConflict(){
    const d=S.draft,b=S.book,t=S.screen;if(!d||!b||writing)return;
    if(S.reply&&!confirm("查看最新手稿后，旧版建议不会自动恢复。请先下载需要的建议，仍要继续？"))return;
    if(!workingCopy())throw Error("本地副本无法保存，请先下载本页文字。");
    const {draft}=await api(endpoint("draft",{novel_space_id:b.id,draft_id:d.id}));
    if(S.screen!==t||S.draft?.id!==d.id)return;
    clearConversation();populateDraft(draft,true);render("f-editor");status("已打开最新手稿；原来的本地副本仍可查看。");
  }
  function sourceLink(src){return run(()=>loadPage(src.chapter_id,src.offset||0,false,src));}
  function chatAnswer(reply){
    const body=el("p",{className:"f-response"}),group="\\s*S[0-9]+(?:\\s*[,，、;；]\\s*S[0-9]+)*\\s*",pairs=[["\\[","\\]"],["\\(","\\)"],["（","）"],["【","】"],["［","］"]];
    const re=new RegExp(pairs.map(([a,b])=>a+group+b).join("|"),"g"),answer=reply.answer||"";let off=0;
    for(const match of answer.matchAll(re)){
      body.append(answer.slice(off,match.index));off=match.index+match[0].length;
      for(const label of match[0].match(/S[0-9]+/g)||[]){
        const src=reply.sources?.find(x=>x.label===label&&x.cited);
        body.append(src?button("["+label+"]",sourceLink(src),"f-inlinecite",{title:src.title,"aria-label":"查看出处 "+src.label}):"["+label+"]");
      }
    }body.append(answer.slice(off));
    return el("div",{className:"f-chatanswer"},body,
      !reply.sources?.some(src=>src.cited)?el("p",{className:"f-cite-note"},"模型未标注依据。"):null,
      reply.truncated?el("p",{className:"f-cite-note"},"答复因长度限制中断。"):null,reply.unknown_citations?.length?el("p",{className:"f-muted"},"存在无法定位的引文。"):null,
      reply.sources?.length?el("details",{className:"f-sources"},el("summary",{},reply.sources.some(src=>src.cited)?"出处":"核对原文"),el("small",{className:"f-muted"},"可定位不代表原文支持全部结论。"),
        reply.sources.map(src=>button([el("strong",{},(src.label?"["+src.label+"] ":"")+src.title),el("span",{},src.quote)],sourceLink(src),"f-cite"))):null);
  }
  function echoPanel(){
    const write=S.mode==="write";
    const input=el("textarea",{id:"f-question",rows:1,maxlength:6000,"aria-label":write?"写作要求":"原作问题",placeholder:write?"接下来想怎么写？":"问问正在读的故事…",on:{input:e=>{S.question=e.target.value;fit(e.target,30,116);if(sel("f-send"))sel("f-send").disabled=S.busy||!S.question.trim();},
      keydown:e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!S.busy)guard(ask);}}}});input.value=S.question;
    const turns=S.turns.map(turn=>el("div",{className:"f-turn"},el("p",{className:"f-userbubble"},turn.prompt),write?el("p",{className:"f-write-notice"},turn.note||"已在正文旁生成续写建议。"):chatAnswer(turn)));
    if(S.partial)turns.push(el("div",{className:"f-turn"},el("p",{className:"f-userbubble"},S.partial.prompt),
      el("p",{className:"f-thinking","aria-live":"polite"},S.busy?(write?"正文旁正在起草…":"正在阅读相关原文…"):S.partial.state==="stopped"?"已停止；下次从当前原文或手稿重新开始。":"生成中断，未保存本条答复。"),
      write?null:el("p",{id:"f-stream-answer",className:"f-response"},S.partial.text)));
    const clear=()=>{if(write&&S.reply&&!confirm("舍弃当前候选段落？"))return;if(write)removeProposal();clearConversation();render("f-question");};
    return el("aside",{id:"f-echo",className:"f-echo","aria-label":"书边对话"},
      el("header",{className:"f-echo-header"},el("div",{},el("h2",{},write?"一起写":"书边对话"),el("small",{className:"f-muted"},S.selected&&!write?"截止选段末尾":"截止当前"+(write?"手稿起点":"阅读页末尾"))),
        el("div",{className:"f-chat-controls"},button("×",()=>{S.echo=false;render();},"f-text f-close-chat",{"aria-label":"收起对话"}),el("details",{className:"f-menu f-chat-menu"},el("summary",{"aria-label":"对话操作"},"···"),el("div",{},button("新对话",clear),button("模型设置",()=>openTools("settings")))))),
      el("div",{id:"f-transcript",className:"f-transcript",role:"log","aria-live":"polite"},turns.length?turns:el("p",{className:"f-chat-empty"},write?"写一句，或交给我续下一段。":S.selected?"我们来聊这段。":"遇到不懂的地方，随时问我。")),
      el("div",{className:"f-composer"},
        S.selected&&!write?el("div",{className:"f-quotearea"},el("blockquote",{id:"f-selection",className:"f-selection"},S.selected),button("×",()=>{S.selected="";S.selectionEnd=null;S.selectionStart=null;clearConversation();render("f-question");},"f-text",{"aria-label":"取消选段"})):null,
        S.err?el("div",{className:"f-chat-error",role:"alert"},S.err,button("模型设置",()=>openTools("settings"),"f-text")):null,
        el("div",{className:"f-compose-line"},input,S.busy?button("■",stopGeneration,"f-send f-stop",{id:"f-stop","aria-label":"停止生成",title:"停止生成"}):button("↑",run(ask),"f-send",{id:"f-send","aria-label":write?"起草一段":"发送问题",title:"Enter 发送，Shift+Enter 换行",disabled:S.busy||!S.question.trim()}))));
  }
  async function streamingAnswer(payload,signal,onDelta){
    const response=await fetch("/api/studio/ask/stream",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal});
    if(!response.ok){
      // An older application explicitly lacks this route; no model invocation
      // took place there. Never resend a failed or interrupted stream.
      if(response.status===404||response.status===405){
        const old=await fetch("/api/studio/ask",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal});
        const result=await old.json();if(!old.ok||!result.ok)throw Error(result.error||"生成请求未完成。");return result;
      }
      let out;try{out=await response.json();}catch{}
      throw Error(out?.error||"生成请求未完成，请重试。");
    }
    if(!response.headers.get("Content-Type")?.includes("text/event-stream")||!response.body)throw Error("模型未返回可读的生成流。");
    const reader=response.body.getReader(),decoder=new TextDecoder();let buffer="",doneReply=null;
    const consume=()=>{
      let edge;
      while((edge=buffer.indexOf("\n\n"))>=0){
        const block=buffer.slice(0,edge);buffer=buffer.slice(edge+2);
        const data=block.split("\n").filter(line=>line.startsWith("data:")).map(line=>line.slice(5).trimStart()).join("\n");
        if(!data)continue;
        const event=JSON.parse(data);
        if(event.type==="delta"){if(typeof event.delta!=="string")throw Error("生成流格式错误。");onDelta(event.delta);}
        if(event.type==="error")throw Error(event.error||"模型生成中断。");
        if(event.type==="done"){doneReply=event;return;}
      }
    };
    try{
      while(!doneReply){
        const {value,done}=await reader.read();
        buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});consume();
        if(done)break;
      }
      if(!doneReply)throw Error("模型连接提前结束；这段预览没有保存。");
      return doneReply;
    }finally{try{await reader.cancel();}catch{}}
  }
  function previewDelta(delta,isWrite){
    const partial=S.partial;if(!partial)return;
    const first=!partial.text;partial.text+=delta;
    if(first&&isWrite&&matchMedia("(max-width:760px)").matches&&S.echo){S.echo=false;render();}
    const room=sel("f-transcript"),bottom=room&&room.scrollHeight-room.scrollTop-room.clientHeight<60;
    const target=sel(isWrite?"f-stream-candidate":"f-stream-answer");
    if(target)target.textContent=partial.text;
    if(bottom)room.scrollTop=room.scrollHeight;
    if(first&&isWrite&&!document.querySelector("dialog[open]"))sel("f-candidate-preview")?.scrollIntoView({block:"nearest"});
  }
  const consents=new Set();
  async function ask(){
    const b=S.book,d=S.draft,isWrite=S.mode==="write",ch=isWrite?d?.chapter_id:S.chapter?.id,q=S.question.trim();
    if(!q||!ch||S.busy)return;if(writing){status("正在保存，请稍候。",true);return;}
    if(isWrite&&S.reply&&!confirm("重新起草成功后会替换当前未采纳建议。继续？"))return;

    // The client never sends a chapter after the cursor, the full book, or old conversations.
    const saved=getLocal("inkecho.service.v1",{}),pv=saved.provider,mo=saved.model;
    const chosenReferences=isWrite?S.authorReferences.slice():[];
    const t=++S.request,screen=S.screen,controller=new AbortController();S.controller=controller;S.busy=true;S.pendingPrompt=q;S.partial={text:"",prompt:q,state:"streaming"};S.err="";S.msg="";render();
    const live=()=>t===S.request && screen===S.screen;
    try{
      const cfg={...(pv?{provider:pv}:{}),...(mo?{model:mo}:{})};
      const payload={novel_space_id:b.id,source_revision:b.revision,chapter_id:ch,question:q,mode:isWrite?"write":"ask",
        ...(!isWrite?{visible_until:S.selectionEnd??(S.chapter.offset+cpLength(S.chapter.text))}:(Number.isInteger(d?.visible_until)?{visible_until:d.visible_until}:{})),
        ...(S.selected&&!isWrite?{selected_text:S.selected,selected_offset:S.selectionStart}:{}),...(d&&isWrite?{draft_id:d.id}:{}),...(S.conversationId?{conversation_id:S.conversationId}:{}),...cfg};
      const health=await api("/api/health?"+new URLSearchParams({novel_space_id:b.id,...cfg}));
      if(!live())return;
      if(health.transport==="unconfigured")throw Error("尚未配置模型。可在「模型设置」中选择服务；阅读和写手稿无需模型。");
      if(health.transport!=="loopback"){
        const full=health.context_policy==="full_visible_v1";
        const target=(health.provider||pv||"模型服务")+(mo?" / "+mo:""),scope=[b.id,isWrite?"write":"ask",target,full?"full":"fragments"].join("|");
        if(!consents.has(scope)){
          const material=full?"完整可见原作"+(isWrite?"及全部已采纳手稿":""):"相关原文片段"+(isWrite?"及当前手稿片段":"");
          if(!window.confirm("将问题、"+material+"发送至网络模型「"+target+"」。允许本次打开书桌期间，为这部作品使用此服务吗？"))return;
          consents.add(scope);
        }
        if(full)payload.full_context_consent=true;
      }
      if(isWrite&&dirty()){if(!window.confirm("先保存当前手稿，再让模型接着写？"))return;await mutate("save",S.edit,undefined,true);delete payload.conversation_id;}
      if(!live())return;
      if(isWrite){payload.expected_revision=S.draft.revision;if(chosenReferences.length)payload.author_references=chosenReferences;}
      const reply=await streamingAnswer(payload,controller.signal,delta=>{if(live())previewDelta(delta,isWrite);});
      if(t!==S.request||screen!==S.screen)return;
      if(typeof reply.answer!=="string"||!reply.answer.trim())throw Error("模型未返回可读内容。");if(S.conversationId&&reply.conversation_id&&S.conversationId!==reply.conversation_id)S.turns=[];
      S.conversationId=reply.conversation_id||null;
      if(isWrite&&reply.model_invoked&&!reply.truncated&&chosenReferences.length){
        const used=new Set(chosenReferences.map(refKey));S.authorReferences=S.authorReferences.filter(r=>!used.has(refKey(r)));
        reply.authorReferences=chosenReferences;reply.referenceRevision=payload.expected_revision;
      }
      if(isWrite){const text=(S.draft?.text||"").trim(),output=reply.answer.trim();let overlap="";
        for(let i=Math.min(text.length,9000,output.length-1);i>=20;i--){const tail=text.slice(-i);if(output.startsWith(tail)&&output.slice(i).trim()){overlap=tail;break;}}
        if(overlap){
          const original=reply.answer;reply.answer=output.slice(overlap.length).trimStart();reply.trimmedPrefix=true;
          const m=reply.literal_repeat,removed=cpLength(output)-cpLength(reply.answer);
          if(m){if(original===output&&m.candidate_offset>=removed){reply.literal_repeat={...m,candidate_offset:m.candidate_offset-removed,candidate_end:m.candidate_end-removed};}else delete reply.literal_repeat;}
        }
      }
      if(isWrite)removeProposal();
      S.partial=null;S.reply={...reply,prompt:q};
      if(isWrite){S.proposalScope=proposalScope();S.recoveredProposal=false;S.foreignProposal=null;S.olderProposal=null;writeProposal();}
      S.turns.push(isWrite?{prompt:q,note:"已在正文末尾生成续写建议。"}:S.reply);if(S.turns.length>40)S.turns.shift();S.editingCandidate=false;if(S.question.trim()===q)S.question="";
    }catch(e){if(live()){S.err=e.message||"生成请求中断。";S.conversationId=null;if(S.partial)S.partial.state="error";if(isWrite&&S.err.includes("稿件已在其他页面修改"))S.conflict=true;}}
    finally{if(live()){S.busy=false;S.controller=null;if(S.partial?.state==="streaming")S.partial=null;render("f-question");if(sel("f-transcript"))sel("f-transcript").scrollTop=sel("f-transcript").scrollHeight;if(isWrite){if(S.reply&&matchMedia("(max-width:760px)").matches){S.echo=false;render();}sel("f-candidate-preview")?.scrollIntoView({block:"nearest"});}}}
  }
  window.addEventListener("beforeunload",e=>{if(dirty()|| (S.mode==="write"&&((S.reply&&!writeProposal()&&!proposalBackedUp())||S.partial?.text))){e.preventDefault();e.returnValue="";}});
  window.addEventListener("ink:leave-view",e=>{if(e.detail.from!=="home")return;
    if(!canLeave()){e.preventDefault();return;}
    if(S.busy){cancelGeneration();render();}
  });
  window.addEventListener("keydown",e=>{if(document.body.dataset.workspaceView!=="home"||e.key!=="Escape"||document.querySelector("dialog[open]"))return;
    if(sel("f-context-actions")){sel("f-context-actions").remove();return;}const m=root.querySelector("details[open]");if(m){m.open=false;m.querySelector("summary")?.focus();return;}
    if(S.echo){S.echo=false;render();}});
  document.addEventListener("pointerdown",e=>{const pop=sel("f-context-actions");if(pop&&!pop.contains(e.target)&&!sel("f-original")?.contains(e.target))pop.remove();});
  window.addEventListener("scroll",()=>sel("f-context-actions")?.remove(),{passive:true});
  new MutationObserver(()=>{if(document.body.dataset.workspaceView==="home"&&!S.book&&!S.loading)guard(async()=>{await refreshBooks();render();});}).observe(document.body,{attributes:true,attributeFilter:["data-workspace-view"]});
  shelf(true);
})();
