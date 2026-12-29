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
    busy:false,loading:true,importing:false,loaded:false,msg:"",err:"",screen:0,request:0,anchor:null,bookError:false};
  const dirty=()=>!!S.draft && S.edit!==S.draft.text;
  const canLeave=()=> (!S.reply || S.mode!=="write" || window.confirm("放下这段未采纳的建议？")) &&
    (!dirty() || window.confirm("手稿有未保存的修改。放弃这些修改？"));
  const clearEcho=()=>{S.request++;S.busy=false;S.reply=null;S.question="";S.selected="";S.selectionEnd=null;S.selectionStart=null;S.anchor=null;};
  const status=(msg,error=false)=>{S.err=error?msg:"";S.msg=error?"":msg;const out=sel("f-status");if(out){out.textContent=msg;out.classList.toggle("error",error);}};
  const guard=async(fn)=>{try{await fn();}catch(e){status(e.message||"操作未完成",true);}};
  const run=fn=>()=>guard(fn);
  const jump=()=>window.scrollTo({top:0,behavior:"instant"});
  const advance=()=>{S.backlink=null;S.screen++;S.loading=false;S.bookError=false;clearEcho();S.msg="";S.err="";return S.screen;};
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
    root.replaceChildren(head(),S.book?desk():library(),el("div",{id:"f-status",role:"status",className:"f-status"+(S.err?" error":"")},S.err||S.msg));
    if(focusId)sel(focusId)?.focus({preventScroll:true});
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
  async function openBook(id,force=false){
    if(!force && !canLeave())return;const token=advance();S.loading=true;S.book=null;S.draft=null;S.edit="";S.chapter=null;S.echo=false;render();
    try{const {book}=await api(endpoint("book",{novel_space_id:id}));if(token!==S.screen)return;
      S.book=book;S.tab="read";S.mode="ask";
      const stored=getLocal("inkecho.cursor."+id), ch=book.chapters.find(c=>c.id===stored?.id)||book.chapters[0];
      if(ch){await loadPage(ch.id,stored?.id===ch.id&&stored?.revision===book.revision?stored.offset:0,true);}
      else{S.loading=false;render();status("这份作品暂时没有可读章节，请到「管理作品」检查原文。",true);}
    }catch(e){if(token===S.screen){S.loading=false;render();status(e.message,true);}}
    jump();
  }
  async function loadPage(id,offset=0,force=false,source=null){
    if(!force&&!canLeave())return;
    S.backlink=source && S.reply && S.mode==="ask"?{chapter:S.chapter.id,offset:S.chapter.offset,reply:S.reply,selected:S.selected,selectionEnd:S.selectionEnd,selectionStart:S.selectionStart,scroll:window.scrollY}:null;
    const previous=S.chapter;const token=++S.screen;S.loading=true;clearEcho();S.err="";S.msg="";S.tab="read";S.draft=null;S.edit="";render();
    try {
      const {chapter}=await api(endpoint("chapter",{novel_space_id:S.book.id,chapter_id:id,offset:offset||0}));if(token!==S.screen)return;
      if(chapter.source_revision!==S.book.revision)throw Error("原文已更新，请回书架重新打开，以免引用错版。");
      S.chapter=chapter;S.anchor=source;if(source)S.echo=false;putLocal("inkecho.cursor."+S.book.id,{revision:S.book.revision,id,title:chapter.title,offset:chapter.offset});S.loading=false;render();
      if(source)sel("f-target")?.scrollIntoView({block:"center"});else jump();
    }catch(e){if(token===S.screen){S.loading=false;S.chapter=previous;render();status(e.message,true);}}
  }
  async function returnToAnswer(){
    const back=S.backlink;if(!back)return;
    await loadPage(back.chapter,back.offset,true);
    if(S.chapter?.id!==back.chapter || S.chapter.offset!==back.offset)return;
    S.echo=true;S.mode="ask";S.reply=back.reply;S.selected=back.selected;S.selectionEnd=back.selectionEnd;S.selectionStart=back.selectionStart;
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
    const choose=el("select",{id:"f-chapters","aria-label":"章节目录",disabled:S.loading,on:{change:e=>{const id=e.target.value;e.target.value=c?.id||"";guard(()=>loadPage(id));}}},
      b.chapters.map(ch=>el("option",{value:ch.id,selected:ch.id===c?.id},ch.title)));
    return el("label",{className:"f-chapterlabel"},el("span",{},"目录"),choose);
  }
  function echoToggle(mode){
    return button(S.echo?"收起书边助手":"书边助手",()=>{S.echo=!S.echo;S.mode=mode;render(S.echo?"f-question":null);},"f-outline",{"aria-expanded":String(S.echo),"aria-controls":"f-echo"});
  }
  function reader(b,c){
    if(!c)return el("div",{className:"f-readpad"},S.loading?"正在读入原文…":"没有可读章节");
    const ix=b.chapters.findIndex(ch=>ch.id===c.id);
    const nodes=[],text=c.text||"",target=S.anchor?.quote,loc=target?text.indexOf(target):-1;
    if(loc>=0)nodes.push(text.slice(0,loc),el("mark",{id:"f-target"},target),text.slice(loc+target.length));else nodes.push(text);
    const textNode=el("div",{id:"f-original",className:"f-prose",on:{mouseup:pickSelection,keyup:pickSelection,touchend:()=>setTimeout(pickSelection,0)}},nodes);
    return el("div",{},el("div",{className:"f-paperbar"},chapterChooser(b,c),echoToggle("ask")),el("article",{className:"f-readpad","aria-busy":String(S.loading)},
      el("p",{className:"f-kicker"},"原作 · "+String(ix+1).padStart(2,"0")+" / "+String(b.chapters.length).padStart(2,"0")),
      el("h2",{},c.title),S.backlink?button("‹ 返回答复",run(returnToAnswer),"f-text f-back"):null,textNode,
      el("div",{className:"f-foot"},button(c.offset?"上一页":"上一章",run(()=>loadPage(c.offset?c.id:b.chapters[ix-1].id,c.offset?Math.max(0,c.offset-(c.next_offset?c.next_offset-c.offset:6000)):0)),"f-text",{disabled:S.loading||(!c.offset&&ix<1)}),
      button("从此章写手稿",run(()=>newDraft(c.id)),"f-text",{disabled:S.loading}),button(c.next_offset!=null?"下一页":"下一章",run(()=>{if(c.next_offset!=null){return loadPage(c.id,c.next_offset);}return loadPage(b.chapters[ix+1].id);}),"f-text",{disabled:S.loading||(c.next_offset==null&&ix>=b.chapters.length-1)}))));
  }
  function pickSelection(){
    const range=window.getSelection(),container=sel("f-original");
    if(!range?.rangeCount||!container?.contains(range.anchorNode)||!container.contains(range.focusNode))return;
    const raw=range.toString(),t=Array.from(raw.trim()).slice(0,1200).join("");if(!t)return;
    const before=document.createRange();before.selectNodeContents(container);const start=range.getRangeAt(0);
    before.setEnd(start.startContainer,start.startOffset);
    S.selectionStart=S.chapter.offset+cpLength(before.toString())+cpLength(raw.slice(0,raw.indexOf(t)));
    S.selected=t;S.selectionEnd=S.selectionStart+cpLength(t);
    if(sel("f-selection"))sel("f-selection").textContent=t;
  }
  async function bookAgain(id){const {book}=await api(endpoint("book",{novel_space_id:id}));if(S.book?.id===id)S.book=book;}
  function editor(b,c){
    const d=S.draft;
    const actions=el("div",{className:"f-paperbar"},d?button("‹ 全部手稿",()=>{if(!canLeave())return;advance();S.draft=null;S.edit="";S.echo=false;render();},"f-text"):el("span",{className:"f-kicker"},"写作"),
      d?echoToggle("write"):null);
    if(!d)return el("div",{},actions,el("section",{className:"f-readpad"},el("h2",{},"手稿"),!b.drafts.length?el("p",{className:"f-muted"},"手稿与原作分开保存。"):null,
      el("ul",{className:"f-books"},b.drafts.map(x=>el("li",{},button([el("span",{className:"f-rowmain"},el("strong",{},x.title),el("small",{},b.chapters.find(y=>y.id===x.chapter_id)?.title||"")),el("span",{},"→")],run(()=>openDraft(x.id)),"f-bookrow")))),
      button("新建手稿",run(()=>newDraft(c?.id||b.chapters[0]?.id)),"f-primary",{disabled:!b.chapters.length})));
    const area=el("textarea",{id:"f-editor",className:"f-editor","aria-label":"手稿正文",placeholder:"从这里写下你的版本…",on:{input:e=>{
      S.edit=e.target.value;sel("f-save").disabled=!dirty();sel("f-savestate").textContent=dirty()?"尚未保存":"已保存";
    },keydown:e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="s"){e.preventDefault();if(dirty())guard(()=>mutate("save",S.edit));}}}});
    area.value=S.edit;
    return el("div",{},actions,el("section",{className:"f-readpad"},el("p",{className:"f-kicker"},"手稿 · "+(b.chapters.find(ch=>ch.id===d.chapter_id)?.title||"")),el("h2",{},d.title),
      area,el("div",{className:"f-edittools"},el("small",{id:"f-savestate",className:"f-muted"},dirty()?"尚未保存":"已保存"),
      button("保存修改",run(()=>mutate("save",S.edit)),"f-primary",{id:"f-save",disabled:!dirty()}),
      button("撤销上次保存",run(async()=>{if(!canLeave())return;await mutate("undo");}),"f-text",{disabled:(d.can_undo===false || Number(d.revision)<=1)}),
      button("导出 Markdown",exportManuscript,"f-text"),button("另存为分支",run(async()=>{if(dirty())await mutate("save",S.edit);await mutate("fork");}),"f-text"))));
  }
  function exportManuscript(){
    if(!S.draft)return;
    if(dirty()&&!window.confirm("导出当前编辑中的版本？这不会替你保存手稿。"))return;
    const title=S.draft.title;
    let name=Array.from(title.replace(/[<>:"/\\|?*]/g,"_")).filter(c=>c.charCodeAt(0)>=32).slice(0,90).join("").trim().replace(/[. ]+$/g,"")||"手稿";
    if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name))name="_"+name;
    const a=document.createElement("a"),url=URL.createObjectURL(new Blob(["# "+title.replace(/[\r\n]+/g," ")+"\n\n"+S.edit+"\n"],{type:"text/markdown;charset=utf-8"}));
    a.href=url;a.download=name+".md";document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
  function populateDraft(d){S.draft=d;S.edit=d.text||"";S.tab="draft";S.mode="write";}
  async function newDraft(ch){
    if(!ch || !canLeave())return;const id=S.book.id;const anchor=S.chapter?.id===ch?(S.selectionEnd??(S.chapter.offset+cpLength(S.chapter.text))):null;
    const b=S.book;const reveal=()=>{const dlg=el("dialog",{className:"f-dialog","aria-label":"新建手稿"},el("form",{method:"dialog"},el("label",{},"手稿名",el("input",{id:"f-new-title",maxlength:80,value:"手稿 "+(b.drafts.length+1),required:true,autocomplete:"off"})),
        el("div",{className:"f-edittools"},button("取消",()=>dlg.close(),"f-text"),el("button",{type:"submit",value:"ok",className:"f-primary"},"开始写"))));document.body.append(dlg);dlg.addEventListener("close",()=>{const title=dlg.querySelector("input").value.trim();dlg.remove();
        if(dlg.returnValue==="ok"&&title&&S.book?.id===id)guard(async()=>{const t=advance();const {draft}=await api("/api/studio/draft",{action:"create",novel_space_id:id,source_revision:b.revision,chapter_id:ch,title,...(anchor!=null?{visible_until:anchor}:{})});
          if(t!==S.screen)return;populateDraft(draft);await bookAgain(id);S.echo=false;render("f-editor");jump();});});dlg.showModal();dlg.querySelector("input").select();};reveal();
  }
  async function openDraft(id){
    if(!canLeave())return;const t=advance(),bid=S.book.id;const {draft}=await api(endpoint("draft",{novel_space_id:bid,draft_id:id}));if(t!==S.screen)return;
    populateDraft(draft);S.echo=false;render("f-editor");
  }
  let writing=false;
  async function mutate(action,text){
    if(writing)throw Error("正在保存，请稍候。");
    const d=S.draft,b=S.book;if(!d||!b)throw Error("请先打开手稿。");
    const t=S.screen, priorEdit=S.edit;writing=true;
    try{const {draft}=await api("/api/studio/draft",{action,novel_space_id:b.id,source_revision:b.revision,chapter_id:d.chapter_id,draft_id:d.id,expected_revision:d.revision,
        ...(text!==undefined?{text}:{}),...(action==="fork"?{title:d.title+" · 分支"}:{})});
      if(t!==S.screen || S.draft?.id!==d.id)return;
      const concurrentEdit=S.edit!==priorEdit?S.edit:null;populateDraft(draft);if(concurrentEdit!=null)S.edit=concurrentEdit;
      S.reply=null;await bookAgain(b.id);render();status(({save:"已保存",accept:"已采纳，可撤销",undo:"已撤销上次保存",fork:"已打开新分支"})[action]);
    }finally{writing=false;}
  }
  function echoPanel(){
    const isWrite=S.mode==="write",c=isWrite?S.book.chapters.find(ch=>ch.id===S.draft?.chapter_id):S.chapter;
    const input=el("textarea",{id:"f-question",rows:"3",maxlength:"6000","aria-label":isWrite?"写作要求":"原作问题",placeholder:isWrite?"想让下一段发生什么？":"哪里没读懂？",on:{input:e=>{S.question=e.target.value;sel("f-send").disabled=S.busy||!S.question.trim();},keydown:e=>{if((e.metaKey||e.ctrlKey)&&e.key==="Enter"&&!S.busy){e.preventDefault();guard(ask);}}}});input.value=S.question;
    const quote=el("blockquote",{id:"f-selection",className:"f-selection"},S.selected||"");
    const reply=S.reply;
    const repeated=answer=>{const normalize=v=>v.normalize("NFC").replace(/\s+/gu,"").trim();
      const a=normalize(answer||""),d=normalize(S.edit||"");return !!a && d.endsWith(a);};
    const candidateHint=()=>repeated(reply.answer)?"没有生成新文字，请修改要求后重试，或直接改写候选段落。":(reply.truncated?"候选段落未生成完整，请编辑后再决定是否采纳。":"");

    const answer=reply?(isWrite?el("div",{className:"f-answer"},el("label",{for:"f-candidate"},"候选段落"),el("textarea",{id:"f-candidate",rows:8,"aria-label":"编辑候选段落",on:{input:e=>{reply.answer=e.target.value;sel("f-adopt").disabled=!reply.answer.trim()||repeated(reply.answer);sel("f-hint").textContent=candidateHint();}}},reply.answer),el("p",{id:"f-hint",className:"f-cite-note"},candidateHint()),
      el("div",{className:"f-edittools"},button("采纳到文末",run(async()=>{if(!reply.answer.trim()||repeated(reply.answer))return;await mutate("accept",[S.edit.trimEnd(),reply.answer.trim()].filter(Boolean).join("\n\n"));}),"f-primary",{id:"f-adopt",disabled:!reply.answer.trim()||repeated(reply.answer)}),button("舍弃",()=>{S.reply=null;render("f-question");},"f-text"))):
      el("div",{className:"f-answer"},el("p",{className:"f-lastquestion"},reply.prompt||"答复"),el("p",{className:"f-response"},reply.answer),!reply.sources?.some(src=>src.cited)?el("p",{className:"f-cite-note"},"模型未标注依据。"):null,reply.truncated?el("p",{className:"f-cite-note"},"答复因长度限制中断。"):null,reply.unknown_citations?.length?el("p",{className:"f-muted"},"这段答复包含无法定位的引文编号。"):null,reply.sources?.length?el("details",{className:"f-sources"},el("summary",{},reply.sources.some(src=>src.cited)?"查阅原文":"核对原文"),el("small",{className:"f-muted"},"引文可以定位，不代表原文支持全部结论。"),reply.sources.map(src=>button([el("strong",{},(src.label?"["+src.label+"] ":"")+src.title+(src.cited?" · 答复引用":"")),el("span",{},src.quote)],run(()=>loadPage(src.chapter_id,src.offset||0,false,src)),"f-cite"))):null)):null;
    return el("aside",{id:"f-echo",className:"f-echo","aria-label":"书边助手"},el("h2",{},"书边助手"),el("p",{className:"f-muted"},"只参考读到的章节"+(c?" · "+c.title:"")),(!isWrite?el("div",{className:"f-quotearea"},quote,button("取消选段",()=>{S.selected="";S.selectionEnd=null;S.selectionStart=null;render("f-question");},"f-text f-clearquote")):null),input,
      el("div",{className:"f-sendrow"},button(S.busy?"正在写…":isWrite?"起草一段":"提问",run(ask),"f-primary",{id:"f-send",disabled:S.busy||!S.question.trim()}),button("模型设置",()=>openTools("settings"),"f-text")),answer);
  }
  const consents=new Set();
  async function ask(){
    const b=S.book,d=S.draft,isWrite=S.mode==="write",ch=isWrite?d?.chapter_id:S.chapter?.id,q=S.question.trim();
    if(!q||!ch||S.busy)return;
    if(isWrite&&S.reply&&!window.confirm("重新起草会替换未采纳的段落，继续吗？"))return;
    // The client never sends a chapter after the cursor, the full book, or old conversations.
    const saved=getLocal("inkecho.service.v1",{}),pv=saved.provider,mo=saved.model;
    const t=++S.request,screen=S.screen;S.busy=true;S.err="";S.msg="";render();
    const live=()=>t===S.request && screen===S.screen;
    try{
      const cfg={...(pv?{provider:pv}:{}),...(mo?{model:mo}:{})};
      const payload={novel_space_id:b.id,source_revision:b.revision,chapter_id:ch,question:q,mode:isWrite?"write":"ask",
        ...(!isWrite?{visible_until:S.selectionEnd??(S.chapter.offset+cpLength(S.chapter.text))}:(Number.isInteger(d?.visible_until)?{visible_until:d.visible_until}:{})),
        ...(S.selected&&!isWrite?{selected_text:S.selected,selected_offset:S.selectionStart}:{}),...(d&&isWrite?{draft_id:d.id}:{}),...cfg};
      const health=await api("/api/health?"+new URLSearchParams({novel_space_id:b.id,...cfg}));
      if(!live())return;
      if(health.transport==="unconfigured")throw Error("尚未配置模型。可在「模型设置」中选择服务；阅读和写手稿无需模型。");
      if(health.transport!=="loopback"){
        const target=(health.provider||pv||"模型服务")+(mo?" / "+mo:""),scope=[b.id,isWrite?"write":"ask",target].join("|");
        if(!consents.has(scope)){
          if(!window.confirm("将问题、相关原文片段"+(isWrite?"及当前手稿片段":"")+"发送至网络模型「"+target+"」。允许本次打开书桌期间，为这部作品使用此服务吗？"))return;
          consents.add(scope);
        }
      }
      if(isWrite&&dirty())await mutate("save",S.edit);
      if(!live())return;
      const reply=await api("/api/studio/ask",payload);
      if(t!==S.request||screen!==S.screen)return;
      if(typeof reply.answer!=="string"||!reply.answer.trim())throw Error("模型未返回可读内容。");S.reply={...reply,prompt:q};S.question="";
    }catch(e){if(t===S.request && screen===S.screen)S.err=e.message;}
    finally{if(t===S.request && screen===S.screen){S.busy=false;render();}}
  }
  window.addEventListener("beforeunload",e=>{if(dirty() || (S.reply && S.mode==="write")){e.preventDefault();e.returnValue="";}});
  window.addEventListener("ink:leave-view",e=>{if(e.detail.from!=="home")return;
    if(!canLeave()){e.preventDefault();return;}
    if(S.busy){S.request++;S.busy=false;render();}
  });
  window.addEventListener("keydown",e=>{if(document.body.dataset.workspaceView!=="home"||e.key!=="Escape"||document.querySelector("dialog[open]"))return;
    const m=root.querySelector("details[open]");if(m){m.open=false;m.querySelector("summary")?.focus();return;}
    if(S.echo){S.echo=false;render();}});
  new MutationObserver(()=>{if(document.body.dataset.workspaceView==="home"&&!S.book&&!S.loading)guard(async()=>{await refreshBooks();render();});}).observe(document.body,{attributes:true,attributeFilter:["data-workspace-view"]});
  shelf(true);
})();
