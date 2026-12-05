    let sentences=[],currentIdx=0,isPlaying=false,isPaused=false,fullText='';
    let lastFileBuf=null,lastFileName='';
    let lastOpenedPath=''; // 当前打开文件的绝对路径（Electron 环境）
    let currentPage=0,totalPages=1;
    let chapters=[],sentenceChapter=new Int32Array(0);
    let speechChunks=[],speechChunkIdx=0,speechRetried=false,speechHadError=false;
    const PAGESIZE=500;
    const $=id=>document.getElementById(id);

    function detectEncoding(buf){
        if(buf.length>=3&&buf[0]===0xEF&&buf[1]===0xBB&&buf[2]===0xBF)return 'utf-8';
        if(buf.length>=2&&buf[0]===0xFF&&buf[1]===0xFE)return 'utf-16le';
        if(buf.length>=2&&buf[0]===0xFE&&buf[1]===0xFF)return 'utf-16be';
        try{new TextDecoder('utf-8',{fatal:true}).decode(buf);return 'utf-8'}catch(e){}
        try{new TextDecoder('gb18030',{fatal:true}).decode(buf);return 'gb18030'}catch(e){}
        try{new TextDecoder('big5',{fatal:true}).decode(buf);return 'big5'}catch(e){}
        try{new TextDecoder('gbk',{fatal:true}).decode(buf);return 'gbk'}catch(e){}
        let best='utf-8',bestRate=1;
        for(const enc of ['utf-8','gb18030','gbk','big5']){
            try{
                const t=new TextDecoder(enc).decode(buf);
                const r=((t.match(/\uFFFD/g)||[]).length)/Math.max(t.length,1);
                if(r<bestRate){bestRate=r;best=enc}
            }catch(e){}
        }
        return best;
    }
    function decodeBuf(buf,enc){
        try{const t=new TextDecoder(enc).decode(buf);return t.charCodeAt(0)===0xFEFF?t.slice(1):t}catch(e){return null}
    }
    function reloadWithEncoding(){
        if(!lastFileBuf)return;
        const sel=$('encSelect').value;
        const enc=sel==='auto'?detectEncoding(lastFileBuf):sel;
        const t=decodeBuf(lastFileBuf,enc);
        if(t==null){showStatus('⚠️ 浏览器不支持 '+enc+'，已回退 UTF-8');fullText=decodeBuf(lastFileBuf,'utf-8')||'';$('encSelect').value='utf-8'}
        else{fullText=t;if(sel==='auto'){$('encSelect').value=enc}}
        parseText(fullText);
        showStatus('✅ 重新解码 ['+enc+']');
    }
    function showStatus(msg){const s=$('status');s.textContent=msg;s.classList.add('show');setTimeout(()=>s.classList.remove('show'),2000)}
    let voiceRetry=0;
    const VOICE_KEY='eb_voice';
    function loadVoices(){
        const voices=speechSynthesis.getVoices();
        const sel=$('voiceSelect');sel.innerHTML='';
        const zhVoices=voices.filter(v=>v.lang.startsWith('zh'));
        const all=zhVoices.length?zhVoices:voices;
        all.forEach(v=>{
            const opt=document.createElement('option');
            opt.value=v.name;
            opt.textContent=(v.lang.startsWith('zh')?'🇨🇳':'🌐')+' '+v.name+(v.localService?' (本地)':' (在线)');
            sel.appendChild(opt);
        });
        if(!all.length){
            const opt=document.createElement('option');
            opt.textContent='（系统语音未就绪，请稍后重试）';
            sel.appendChild(opt);
            if(voiceRetry<5){voiceRetry++;setTimeout(loadVoices,400)}
            return;
        }
        voiceRetry=0;
        let saved='';
        try{saved=localStorage.getItem(VOICE_KEY)||''}catch(e){}
        if(saved&&all.some(v=>v.name===saved))sel.value=saved;
    }
    speechSynthesis.onvoiceschanged=loadVoices;
    loadVoices();

    async function handleFile(file){
        if(!file)return;
        stopSpeak();
        $('nowReading').classList.remove('show');
        const fileNameLower = file.name.toLowerCase();
        lastFileName = file.name;
        // 捕获绝对路径（Electron 拖入/选择文件时）
        if(window.electronAPI&&electronAPI.getPathForFile){
            const p=electronAPI.getPathForFile(file);
            if(p)lastOpenedPath=p;
        }

        // PDF
        if(fileNameLower.endsWith('.pdf')){
            const reader = new FileReader();
            reader.onload = async function(e){
                try{
                    const arrayBuffer = e.target.result;
                    const loadingTask = pdfjsLib.getDocument(arrayBuffer);
                    const pdfDoc = await loadingTask.promise;
                    const pageTexts = [];
                    // 遍历所有页面提取文本
                    for(let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++){
                        const page = await pdfDoc.getPage(pageNum);
                        const textContent = await page.getTextContent();
                        pageTexts.push(textContent.items.map(item => item.str).join(" "));
                    }
                    fullText = pageTexts.join("\n");
                    $('bookTitle').textContent = file.name;
                    $('dropZone').style.display='none';
                    $('bookshelf').style.display='none';
                    $('reader').style.display='flex';
                    const mb=(file.size/1048576).toFixed(2);
                    $('sizeText').textContent=`${mb}MB · PDF · ${fullText.length}字`;
                    const outline = await pdfDoc.getOutline().catch(() => null);
                    const outlineFlat = outline ? EB.core.flattenOutline(outline) : [];
                    applyBookParts(EB.core.buildPdfBook(pageTexts, await EB.core.mapPdfOutline(pdfDoc, outlineFlat)));
                    touchBook(file.name,"pdf",sentences.length,lastOpenedPath);
                    const b=getBooks().find(x=>x.name===file.name);
                    if(b){
                        currentIdx = EB.core.clampIndex(b.idx||0, sentences.length);
                        renderCurrentHighlight();
                        goToCurrent();
                        showStatus(`↩️恢复阅读位置 ${currentIdx}句`);
                    }else{
                        showStatus("✅ PDF加载完成："+file.name);
                    }
                }catch(err){
                    showStatus("❌PDF解析失败:"+err.message);
                    console.error(err);
                }
            };
            reader.readAsArrayBuffer(file);
            return;
        }


        // EPUB
        if(fileNameLower.endsWith('.epub')){
            const reader = new FileReader();
            reader.onload = async function(e){
                try{
                    const book = ePub(e.target.result);
                    await book.opened;
                    const nav = await book.loaded.navigation.catch(() => null);
                    const tocFlat = EB.core.flattenToc((nav && nav.toc) || []);
                    const spineTexts = [], spineHrefs = [];
                    for(let item of book.spine.items){
                        if (!item.href) continue;
                        const chapterDoc = await book.load(item.href);
                        const root = chapterDoc.body || chapterDoc.documentElement;
                        spineTexts.push(root?.textContent || "");
                        spineHrefs.push(item.href);
                    }
                    fullText = spineTexts.join("\n");
                    $('bookTitle').textContent = file.name;
                    $('dropZone').style.display='none';
                    $('bookshelf').style.display='none';
                    $('reader').style.display='flex';
                    const mb=(file.size/1048576).toFixed(2);
                    $('sizeText').textContent=`${mb}MB · EPUB · ${fullText.length}字`;
                    applyBookParts(EB.core.buildEpubBook(spineTexts, EB.core.matchTocToSpine(spineHrefs, tocFlat)));
                    touchBook(file.name,"epub",sentences.length,lastOpenedPath);
                    const b=getBooks().find(x=>x.name===file.name);
                    if(b){
                        currentIdx = EB.core.clampIndex(b.idx||0, sentences.length);
                        renderCurrentHighlight();
                        goToCurrent();
                        showStatus(`↩️恢复阅读位置 ${currentIdx}句`);
                    }else{
                        showStatus("✅ EPUB加载完成："+file.name);
                    }
                }catch(err){
                    showStatus("❌EPUB解析失败:"+err.message);
                    console.error(err);
                }
            };
            reader.readAsArrayBuffer(file);
            return;
        }



        // TXT原有逻辑
        if(!fileNameLower.endsWith('.txt')&&file.type!=='text/plain'){
            showStatus('⚠️ 请选择 TXT / EPUB / PDF 文件');
            return;
        }
        const reader=new FileReader();
        reader.onload=e=>{
            lastFileBuf=new Uint8Array(e.target.result);
            const sel=$('encSelect').value;
            const enc=sel==='auto'?detectEncoding(lastFileBuf):sel;
            let t=decodeBuf(lastFileBuf,enc);
            if(t==null){showStatus('⚠️ 浏览器不支持 '+enc+'，已回退 UTF-8');t=decodeBuf(lastFileBuf,'utf-8')||'';$('encSelect').value='utf-8'}
            else if(sel==='auto'){$('encSelect').value=enc}
            fullText=t;
            $('bookTitle').textContent=file.name;
            $('dropZone').style.display='none';
            $('bookshelf').style.display='none';
            $('reader').style.display='flex';
            const mb=(lastFileBuf.length/1048576).toFixed(2);
            $('sizeText').textContent=mb+'MB · '+enc+' · '+fullText.length+'字';
            parseText(fullText);
            touchBook(file.name,enc,sentences.length,lastOpenedPath);
            if(pendingResumeName===file.name){tryResume(file.name,enc);pendingResumeName=null}
            else{const b=getBooks().find(x=>x.name===file.name);if(b)tryResume(file.name,enc)}
            showStatus('✅ 已加载: '+file.name+' ['+enc+'] '+mb+'MB');
        };
        reader.readAsArrayBuffer(file);
    }

    function parseText(text){
        applyBookParts(EB.core.buildTxtBook(text));
    }
    // 用解析结果替换全局状态并重新分页（行为与旧 parseText 一致）
    function applyBookParts(parts){
        sentences=parts.sentences;
        sentenceChapter=parts.sentenceChapter;
        chapters=parts.chapters;
        if(!isPlaying) currentIdx=0;
        totalPages=Math.max(1,Math.ceil(sentences.length/PAGESIZE));
        currentPage=0;
        renderPage(0,true);
        updateProgress();
    }
    function renderPage(page,resetScroll){
        page=Math.max(0,Math.min(page,totalPages-1));
        currentPage=page;
        const c=$('content');
        c.innerHTML='';
        const start=page*PAGESIZE;
        const end=Math.min(start+PAGESIZE,sentences.length);
        const frag=document.createDocumentFragment();
        for(let i=start;i<end;i++){
            const d=document.createElement('div');
            d.className='sentence';
            if(i<currentIdx)d.classList.add('read');
            if(i===currentIdx&&isPlaying)d.classList.add('reading');
            d.textContent=sentences[i];
            d.dataset.idx=i;
            d.onclick=()=>jumpTo(i);
            frag.appendChild(d);
        }
        c.appendChild(frag);
        if(resetScroll)c.scrollTop=0;
        $('pageInfo').textContent='第 '+(page+1)+' / '+totalPages+' 页 · '+(start+1)+'~'+end+'句 / 共'+sentences.length+'句';
    }
    function goPage(p){renderPage(p,true);if(lastFileName)upsertBook(lastFileName,$('encSelect').value,currentPage,currentIdx,sentences.length)}
    function getPageOfIdx(idx){return Math.floor(idx/PAGESIZE)}
    function ensurePageForIdx(idx){
        const p=getPageOfIdx(idx);
        if(p!==currentPage){renderPage(p,false);return true}
        return false;
    }
    function goToCurrent(){ensurePageForIdx(currentIdx);scrollToSentence(currentIdx)}
    function togglePlay(){
        if(isPlaying&&!isPaused){return}
        if(isPaused){speechSynthesis.resume();isPaused=false;$('btnPlay').textContent='▶️ 继续';$('btnPause').disabled=false;return}
        if(currentIdx>=sentences.length)currentIdx=0;
        isPlaying=true;
        $('btnPlay').disabled=true;
        $('btnPause').disabled=false;
        $('btnStop').disabled=false;
        speakCurrent();
    }
    function speakCurrent(){
        if(currentIdx>=sentences.length){stopSpeak();showStatus('✅ 全文朗读完毕');return}
        ensurePageForIdx(currentIdx);
        speechChunks=EB.speech.splitForSpeech(sentences[currentIdx],180);
        speechChunkIdx=0;
        speechRetried=false;
        speechHadError=false;
        speakChunk();
    }
    function speakChunk(){
        if(!isPlaying)return;
        if(speechChunkIdx>=speechChunks.length){
            currentIdx++;
            updateProgress();
            if(currentIdx<sentences.length){speakCurrent()}
            else if(speechHadError){stopSpeak();showStatus('⚠️ 已到结尾，最后一句朗读失败')}
            else{stopSpeak();showStatus('✅ 全文朗读完毕')}
            return;
        }
        const utter=new SpeechSynthesisUtterance(speechChunks[speechChunkIdx]);
        utter.lang='zh-CN';
        const vname=$('voiceSelect').value;
        const voices=speechSynthesis.getVoices();
        const v=voices.find(x=>x.name===vname);
        if(v)utter.voice=v;
        utter.rate=parseFloat($('rateSlider').value);
        utter.pitch=parseFloat($('pitchSlider').value);
        utter.volume=parseFloat($('volumeSlider').value);
        utter.onstart=()=>{if(speechChunkIdx===0)highlight(currentIdx)};
        utter.onend=()=>{
            if(!isPlaying)return;
            speechChunkIdx++;
            speechRetried=false;
            speakChunk();
        };
        utter.onerror=e=>{
            const action=EB.speech.errorOutcome(e.error,speechRetried);
            if(action==='ignore')return;
            if(action==='retry'){speechRetried=true;speakChunk();return}
            console.error('Speech error:',e);
            speechHadError=true;
            showStatus('⚠️ 朗读失败，已跳过第 '+(currentIdx+1)+' 句');
            speechChunkIdx=speechChunks.length;
            speakChunk();
        };
        speechSynthesis.speak(utter);
    }
    function scrollToSentence(idx){
        const el=document.querySelector('.sentence[data-idx="'+idx+'"]');
        if(el){
            el.scrollIntoView({behavior:'smooth',block:'center'});
        }
    }
    function highlight(idx){
        document.querySelectorAll('.sentence').forEach(el=>{
            const i=parseInt(el.dataset.idx);
            el.classList.remove('reading');
            if(i<idx)el.classList.add('read');
            if(i===idx)el.classList.add('reading');
        });
        const el=document.querySelector('.sentence[data-idx="'+idx+'"]');
        if(el)el.scrollIntoView({behavior:'smooth',block:'center'});
        showNowReading(idx);
        markCurrentChapter();
    }
    function showNowReading(idx){
        if(idx>=sentences.length)return;
        $('nrText').textContent=sentences[idx];
        $('nowReading').classList.add('show');
    }
    function escapeHtml(s){
        const d=document.createElement('div');
        d.textContent=String(s==null?'':s);
        return d.innerHTML;
    }
    function togglePanel(tab){
        const p=$('sidePanel');
        if(p.classList.contains('show')){closePanel();return}
        p.classList.add('show');
        switchTab(tab||'toc');
        renderToc();
    }
    function switchTab(tab){
        document.querySelectorAll('.sp-tab').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));
        $('tocList').style.display=tab==='toc'?'block':'none';
        $('searchPane').style.display=tab==='search'?'block':'none';
        if(tab==='toc')renderToc();
        else $('searchInput').focus();
    }
    function closePanel(){$('sidePanel').classList.remove('show')}
    function renderToc(){
        const el=$('tocList');
        if(!chapters.length){el.innerHTML='<div class="sp-empty">未识别到章节</div>';return}
        el.innerHTML=chapters.map((c,i)=>'<div class="toc-item" style="padding-left:'+(12+c.level*14)+'px" data-idx="'+c.startIdx+'" data-ch="'+i+'">'+escapeHtml(c.title)+'</div>').join('');
        el.querySelectorAll('.toc-item').forEach(n=>{n.onclick=()=>jumpTo(+n.dataset.idx)});
        markCurrentChapter();
    }
    function markCurrentChapter(){
        const cur=sentenceChapter[currentIdx]??-1;
        document.querySelectorAll('.toc-item').forEach(n=>{n.classList.toggle('active',+n.dataset.ch===cur)});
    }
    function runSearch(){
        const q=$('searchInput').value;
        const results=EB.core.searchSentences(sentences,sentenceChapter,chapters,lastFileName||'本书',q,200);
        renderSearchResults(results);
    }
    function renderSearchResults(results){
        const el=$('searchResults');
        if(!$('searchInput').value.trim()){el.innerHTML='';return}
        if(!results.length){el.innerHTML='<div class="sr-empty">没有找到匹配内容</div>';return}
        const head='<div class="sr-count">共 '+results.length+' 条'+(results.length>=200?'（只显示前 200 条）':'')+'</div>';
        el.innerHTML=head+results.map(r=>'<div class="sr-item" data-idx="'+r.idx+'"><div class="sr-ch">'+escapeHtml(r.chapterTitle)+'</div><div class="sr-text">'+escapeHtml(r.snippet)+'</div></div>').join('');
        el.querySelectorAll('.sr-item').forEach(n=>{n.onclick=()=>{jumpTo(+n.dataset.idx);flashSentence(+n.dataset.idx)}});
    }
    function flashSentence(idx){
        const el=document.querySelector('.sentence[data-idx="'+idx+'"]');
        if(!el)return;
        el.classList.add('flash');
        setTimeout(()=>el.classList.remove('flash'),1200);
    }
    const TYPO_KEY='eb_typography';
    let typography={fontSize:17,lineHeight:1.9,width:860};
    function loadTypography(){
        try{const t=JSON.parse(localStorage.getItem(TYPO_KEY)||'null');if(t)typography=Object.assign(typography,t)}catch(e){}
    }
    function applyTheme(name){
        document.documentElement.dataset.theme=name;
        try{localStorage.setItem('eb_theme',name)}catch(e){}
        document.querySelectorAll('.dp-theme').forEach(b=>b.classList.toggle('active',b.dataset.theme===name));
    }
    function applyTypography(cfg){
        typography=Object.assign(typography,cfg||{});
        const s=document.documentElement.style;
        s.setProperty('--reader-font-size',typography.fontSize+'px');
        s.setProperty('--reader-line-height',String(typography.lineHeight));
        s.setProperty('--reader-width',typography.width+'px');
        $('fontSizeSlider').value=typography.fontSize;
        $('fontSizeVal').textContent=typography.fontSize;
        $('lineHeightSlider').value=typography.lineHeight;
        $('lineHeightVal').textContent=Number(typography.lineHeight).toFixed(1);
        document.querySelectorAll('.dp-width').forEach(b=>b.classList.toggle('active',+b.dataset.width===typography.width));
        try{localStorage.setItem(TYPO_KEY,JSON.stringify(typography))}catch(e){}
    }
    function pickTheme(name){applyTheme(name)}
    function pickWidth(w){applyTypography({width:w})}
    function onTypoChange(){applyTypography({fontSize:+$('fontSizeSlider').value,lineHeight:+$('lineHeightSlider').value})}
    function toggleDisplayPanel(){$('displayPanel').classList.toggle('show')}
    function initDisplay(){
        loadTypography();
        applyTheme(document.documentElement.dataset.theme||'dark');
        applyTypography(typography);
        document.addEventListener('click',e=>{
            const p=$('displayPanel');
            if(!p.classList.contains('show'))return;
            if(p.contains(e.target)||e.target.id==='btnDisplay')return;
            p.classList.remove('show');
        });
    }
    function pauseSpeak(){
        if(!isPlaying)return;
        speechSynthesis.pause();
        isPaused=true;
        $('btnPlay').textContent='▶️ 继续';
        $('btnPlay').disabled=false;
        $('btnPause').disabled=true;
    }
    // 供 Electron 全局快捷键调用：播放中→暂停；暂停/未播放→播放或继续
    function toggleSpeak(){
        if(isPlaying&&!isPaused){pauseSpeak()}
        else{togglePlay()}
    }
    function stopSpeak(){
        speechSynthesis.cancel();
        speechChunks=[];speechChunkIdx=0;speechRetried=false;
        isPlaying=false;isPaused=false;
        $('btnPlay').textContent='▶️ 播放';
        $('btnPlay').disabled=false;
        $('btnPause').disabled=true;
        $('btnStop').disabled=true;
        $('nowReading').classList.remove('show');
    }
    function jumpTo(idx){
        currentIdx=idx;
        if(isPlaying){speechSynthesis.cancel();speakCurrent()}
        else{ensurePageForIdx(idx);renderCurrentHighlight();scrollToSentence(idx);updateProgress();showNowReading(idx);markCurrentChapter()}
    }
    function renderCurrentHighlight(){
        document.querySelectorAll('.sentence').forEach(el=>{
            const i=parseInt(el.dataset.idx);
            el.classList.remove('reading');
            if(i<currentIdx)el.classList.add('read');
            if(i===currentIdx)el.classList.add('reading');
        });
    }
    function updateProgress(){
        const pct=sentences.length?(currentIdx/sentences.length)*100:0;
        $('progressFill').style.width=pct+'%';
        $('progressText').textContent=(currentIdx)+' / '+sentences.length;
    }
    $('rateSlider').oninput=function(){$('rateValue').textContent=parseFloat(this.value).toFixed(1)};
    $('pitchSlider').oninput=function(){$('pitchValue').textContent=parseFloat(this.value).toFixed(1)};
    $('volumeSlider').oninput=function(){$('volumeValue').textContent=parseFloat(this.value).toFixed(1)};
    $('voiceSelect').onchange=()=>{try{localStorage.setItem(VOICE_KEY,$('voiceSelect').value)}catch(e){}};
    $('dropZone').onclick=()=>$('fileInput').click();
    $('fileInput').onchange=e=>handleFile(e.target.files[0]);
    $('dropZone').ondragover=e=>{e.preventDefault();$('dropZone').classList.add('dragover')};
    $('dropZone').ondragleave=()=>$('dropZone').classList.remove('dragover');
    $('dropZone').ondrop=e=>{e.preventDefault();$('dropZone').classList.remove('dragover');handleFile(e.dataTransfer.files[0])};

    const BS_KEY='txt_reader_books_v1';
    function getBooks(){try{return JSON.parse(localStorage.getItem(BS_KEY)||'[]')}catch(e){return[]}}
    function saveBooks(b){try{localStorage.setItem(BS_KEY,JSON.stringify(b))}catch(e){}}
    function inferFormat(name){const n=String(name||'').toLowerCase();if(n.endsWith('.pdf'))return 'pdf';if(n.endsWith('.epub'))return 'epub';return 'txt'}
    function upsertBook(name,enc,page,idx,total,filePath){
        const books=getBooks();
        const now=Date.now();
        let b=books.find(x=>x.name===name);
        if(!b){b={name,enc,page:0,idx:0,total:0,times:0,firstOpen:now};books.unshift(b)}
        b.enc=enc;b.page=page;b.idx=idx;b.total=total;b.lastRead=now;b.times=(b.times||0)+1;
        b.format=inferFormat(name);
        // 记录绝对路径，供下次直接打开（Electron 环境）
        if(filePath){b.path=filePath}
        books.sort((a,c)=>(c.lastRead||0)-(a.lastRead||0));
        saveBooks(books.slice(0,30));
    }
    // 打开书籍时更新元数据（编码/总句数/路径/时间），不覆盖已有阅读位置
    function touchBook(name,enc,total,filePath){
        const books=getBooks();
        const now=Date.now();
        let b=books.find(x=>x.name===name);
        if(!b){b={name,enc,page:0,idx:0,total,times:0,firstOpen:now};books.unshift(b)}
        b.enc=enc;b.total=total;b.lastRead=now;b.times=(b.times||0)+1;
        b.format=inferFormat(name);
        if(filePath){b.path=filePath}
        books.sort((a,c)=>(c.lastRead||0)-(a.lastRead||0));
        saveBooks(books.slice(0,30));
    }
    // 按绝对路径直接打开书籍（Electron 环境）
    async function openBookFromPath(filePath){
        if(!window.electronAPI||!electronAPI.readFileByPath)return false;
        showStatus('⏳ 正在从书架打开…');
        const res=await electronAPI.readFileByPath(filePath);
        if(!res||!res.ok){return false}
        try{
            const file=new File([res.data],res.name,{type:''});
            lastOpenedPath=filePath;
            await handleFile(file);
            return true;
        }catch(e){
            console.error('openBookFromPath error:',e);
            return false;
        }
    }
    function deleteBook(name){
        const books=getBooks().filter(b=>b.name!==name);
        saveBooks(books);
        showBookshelf();
    }
    function fmtTime(ts){if(!ts)return'未知';const d=new Date(ts);return(d.getMonth()+1)+'/'+d.getDate()+' '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')}
    function showHome(){
        $('reader').style.display='none';
        $('dropZone').style.display='block';
        $('bookshelf').style.display='block';
        stopSpeak();
    }
    function showBookshelf(){
        showHome();
        const books=getBooks();
        const el=$('bookshelf');
        if(!books.length){el.innerHTML='<h3>📚 我的书架</h3><div class="bs-empty">还没有阅读记录，拖入 TXT / EPUB / PDF 开始吧</div>';return}
        el.innerHTML='<h3>📚 我的书架 ('+books.length+')</h3><div class="bs-list" id="bsList"></div><div class="bs-open-hint">提示：点击书籍直接打开并恢复上次位置；若文件已移动，会提示重新选择</div>';
        const list=$('bsList');
        books.forEach(b=>{
            const pct=Math.round(((b.idx||0)/Math.max(b.total||1,1))*100);
            const div=document.createElement('div');
            div.className='bs-item';
            div.innerHTML='<div class="bs-icon">📄</div><div class="bs-info"><div class="bs-name">'+b.name+'</div><div class="bs-meta">'+(b.enc||'?')+' · '+(b.total||0)+'句 · '+fmtTime(b.lastRead)+'</div></div><div class="bs-progress">'+pct+'%</div><button class="bs-del" data-name="'+encodeURIComponent(b.name)+'">✕</button>';
            div.onclick=async e=>{
                if(e.target.classList.contains('bs-del'))return;
                // 有记录路径则直接打开；失败（文件被移动/删除）回退到文件选择框
                if(b.path&&window.electronAPI){
                    const ok=await openBookFromPath(b.path);
                    if(ok)return;
                    showStatus('⚠️ 文件已移动或删除，请重新选择：'+b.name);
                }
                $('fileInput').click();
                pendingResumeName=b.name;
                $('fileInput').value='';
            };
            list.appendChild(div);
        });
        list.querySelectorAll('.bs-del').forEach(btn=>{
            btn.onclick=e=>{e.stopPropagation();deleteBook(decodeURIComponent(btn.dataset.name))};
        });
    }
    let pendingResumeName=null;
    function tryResume(name,enc){
        const b=getBooks().find(x=>x.name===name);
        if(!b)return;
        // epub/pdf不走编码逻辑
        if(["epub","pdf"].includes(b.enc)) return;
        if(b.enc&&b.enc!==enc){$('encSelect').value=b.enc;reloadWithEncoding();return}
        if(sentences.length){
            const idx=EB.core.clampIndex(b.idx||0,sentences.length);
            const p=Math.floor(idx/PAGESIZE);
            renderPage(p,true);
            currentIdx=idx;
            renderCurrentHighlight();
            scrollToSentence(currentIdx);
            updateProgress();
            showStatus('↩️ 已恢复到第'+(currentIdx)+'句 ('+Math.round((currentIdx/Math.max(sentences.length,1))*100)+'%)');
        }
    }
    setInterval(()=>{if(isPlaying&&sentences.length&&lastFileName){upsertBook(lastFileName,$('encSelect').value,currentPage,currentIdx,sentences.length)}},5000);
    window.toggleSpeak=toggleSpeak;
    initDisplay();
    showBookshelf();
    $('progressBar').onclick=e=>{
        if(!sentences.length)return;
        const r=e.currentTarget.getBoundingClientRect();
        const ratio=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));
        const idx=Math.floor(ratio*sentences.length);
        jumpTo(idx);
    };
