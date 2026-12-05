    let sentences=[],currentIdx=0,isPlaying=false,isPaused=false,fullText='';
    let lastFileBuf=null,lastFileName='';
    let loadToken=0;
    let currentPage=0,totalPages=1;
    let chapters=[],sentenceChapter=new Int32Array(0);
    let speechChunks=[],speechChunkIdx=0,speechRetried=false,speechHadError=false;
    let speechGen=0,lastSavedIdx=-1,lastSavedBookId='';
    let currentPdfDoc=null,currentEpubBook=null;
    let speechStartTimer=null,speechEndTimer=null,speechWatchdogRetries=0,keepAwake=false,utterToken=0;
    const PAGESIZE=500;
    const $=id=>document.getElementById(id);

    function detectEncoding(buf){
        if(buf.length>=3&&buf[0]===0xEF&&buf[1]===0xBB&&buf[2]===0xBF)return 'utf-8';
        if(buf.length>=2&&buf[0]===0xFF&&buf[1]===0xFE)return 'utf-16le';
        if(buf.length>=2&&buf[0]===0xFE&&buf[1]===0xFF)return 'utf-16be';
        // 只取前 1MB 采样，避免 200MB 文件全量解码多次
        const sample=buf.length>1048576?buf.subarray(0,1048576):buf;
        let best='utf-8',bestRate=1;
        for(const enc of ['utf-8','gb18030','gbk','big5']){
            try{
                const t=new TextDecoder(enc).decode(sample);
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
        const keepIdx=currentIdx;
        const sel=$('encSelect').value;
        const enc=sel==='auto'?detectEncoding(lastFileBuf):sel;
        const t=decodeBuf(lastFileBuf,enc);
        if(t==null){showStatus('⚠️ 浏览器不支持 '+enc+'，已回退 UTF-8');fullText=decodeBuf(lastFileBuf,'utf-8')||'';$('encSelect').value='utf-8'}
        else{fullText=t;if(sel==='auto'){$('encSelect').value=enc}}
        parseText(fullText);
        if(sentences.length){
            currentIdx=EB.core.clampIndex(keepIdx,sentences.length);
            renderPage(Math.floor(currentIdx/PAGESIZE),true);
            renderCurrentHighlight();
            scrollToSentence(currentIdx);
            updateProgress();
        }
        saveProgress();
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
    // Electron 的 TTS 引擎是懒加载的：不先 speak 一次，getVoices() 永远返回空
    function warmUpVoices(){
        try{
            const u=new SpeechSynthesisUtterance(' ');
            u.volume=0;
            speechSynthesis.speak(u);
        }catch(e){}
    }
    speechSynthesis.onvoiceschanged=loadVoices;
    warmUpVoices();
    loadVoices();

    async function handleFile(file, gen){
        if(!file)return;
        const myLoad = gen == null ? ++loadToken : gen;
        stopSpeak();
        $('nowReading').classList.remove('show');
        const fileNameLower = file.name.toLowerCase();
        lastFileName = file.name;
        // 拖入/选择文件时复制进托管书库
        if(window.electronAPI&&electronAPI.getPathForFile&&electronAPI.library){
            const p=electronAPI.getPathForFile(file);
            if(p){
                try{
                    const r=await electronAPI.library.importFile(p);
                    if(myLoad!==loadToken)return;
                    if(!r||!r.ok){currentBookId='';pendingRestore=false;showStatus('⚠️ 入库失败：'+((r&&r.error)||'未知错误'));return}
                    currentBookId=r.book.id;pendingRestore=!!r.deduped;await refreshLibrary()
                }catch(e){console.error('import failed',e)}
            }
        }

        // PDF
        if(fileNameLower.endsWith('.pdf')){
            const reader = new FileReader();
            reader.onload = async function(e){
                if(myLoad!==loadToken)return;
                try{
                    if(currentPdfDoc){try{currentPdfDoc.destroy()}catch(err){}currentPdfDoc=null}
                    const arrayBuffer = e.target.result;
                    const loadingTask = pdfjsLib.getDocument(arrayBuffer);
                    const pdfDoc = await loadingTask.promise;
                    currentPdfDoc=pdfDoc;
                    const pageTexts = [];
                    // 遍历所有页面提取文本
                    for(let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++){
                        if(myLoad!==loadToken)return;
                        const page = await pdfDoc.getPage(pageNum);
                        const textContent = await page.getTextContent();
                        pageTexts.push(EB.core.joinPdfText(textContent.items));
                    }
                    fullText = pageTexts.join("\n");
                    $('bookTitle').textContent = file.name;
                    $('dropZone').style.display='none';
                    $('bookshelf').style.display='none';
                    $('reader').style.display='flex';
                    const mb=(file.size/1048576).toFixed(2);
                    $('sizeText').textContent=`${mb}MB · PDF · ${fullText.length}字`;
                    const outline = await pdfDoc.getOutline().catch(() => null);
                    if(myLoad!==loadToken)return;
                    const outlineFlat = outline ? EB.core.flattenOutline(outline) : [];
                    const parts = EB.core.buildPdfBook(pageTexts, await EB.core.mapPdfOutline(pdfDoc, outlineFlat));
                    if(myLoad!==loadToken)return;
                    applyBookParts(parts);
                    const restored=restoreReadingPosition();
                    saveProgress();
                    if(!restored)showStatus("✅ PDF加载完成："+file.name);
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
                if(myLoad!==loadToken)return;
                try{
                    if(currentEpubBook){try{currentEpubBook.destroy()}catch(err){}currentEpubBook=null}
                    const book = ePub(e.target.result);
                    await book.opened;
                    currentEpubBook=book;
                    const nav = await book.loaded.navigation.catch(() => null);
                    const tocFlat = EB.core.flattenToc((nav && nav.toc) || []);
                    const spineTexts = [], spineHrefs = [];
                    for(let item of book.spine.items){
                        if(myLoad!==loadToken)return;
                        if (!item.href) continue;
                        const chapterDoc = item.load ? await item.load(book.load.bind(book)) : await book.load(item.href);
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
                    if(myLoad!==loadToken)return;
                    applyBookParts(EB.core.buildEpubBook(spineTexts, EB.core.matchTocToSpine(spineHrefs, tocFlat)));
                    const restored=restoreReadingPosition();
                    saveProgress();
                    if(!restored)showStatus("✅ EPUB加载完成："+file.name);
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
            if(myLoad!==loadToken)return;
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
            if(!restoreReadingPosition())showStatus('✅ 已加载: '+file.name+' ['+enc+'] '+mb+'MB');
            saveProgress();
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
    function goPage(p){renderPage(p,true);saveProgress()}
    function getPageOfIdx(idx){return Math.floor(idx/PAGESIZE)}
    function ensurePageForIdx(idx){
        const p=getPageOfIdx(idx);
        if(p!==currentPage){renderPage(p,false);return true}
        return false;
    }
    function goToCurrent(){ensurePageForIdx(currentIdx);scrollToSentence(currentIdx)}
    function togglePlay(){
        if(isPlaying&&!isPaused){return}
        if(isPaused){
            isPaused=false;isPlaying=true;
            $('btnPlay').textContent='▶️ 播放';
            $('btnPlay').disabled=true;
            $('btnPause').disabled=false;
            $('btnStop').disabled=false;
            setKeepAwake(true);
            const gen=++speechGen;
            if(speechChunkIdx>=speechChunks.length)speakCurrent();
            else speakChunk(gen);
            return;
        }
        if(currentIdx>=sentences.length)currentIdx=0;
        isPlaying=true;
        $('btnPlay').disabled=true;
        $('btnPause').disabled=false;
        $('btnStop').disabled=false;
        speakCurrent();
    }
    function clearSpeechTimers(){
        if(speechStartTimer){clearTimeout(speechStartTimer);speechStartTimer=null}
        if(speechEndTimer){clearTimeout(speechEndTimer);speechEndTimer=null}
    }
    function setKeepAwake(on){
        if(on===keepAwake)return;
        keepAwake=on;
        if(window.electronAPI&&electronAPI.power)electronAPI.power.set(on).catch(()=>{});
    }
    function speakCurrent(){
        if(currentIdx>=sentences.length){stopSpeak();showStatus('✅ 全文朗读完毕');return}
        ensurePageForIdx(currentIdx);
        clearSpeechTimers();
        speechChunks=EB.speech.splitForSpeech(sentences[currentIdx],90);
        speechChunkIdx=0;
        speechRetried=false;
        speechHadError=false;
        speechWatchdogRetries=0;
        setKeepAwake(true);
        const gen=++speechGen;
        speakChunk(gen);
    }
    function speakChunk(gen){
        if(gen!==speechGen||!isPlaying||isPaused)return;
        const myToken=++utterToken;
        clearSpeechTimers();
        if(speechChunkIdx>=speechChunks.length){
            currentIdx++;
            updateProgress();
            if(currentIdx<sentences.length){speakCurrent()}
            else if(speechHadError){stopSpeak();showStatus('⚠️ 已到结尾，最后一句朗读失败')}
            else{stopSpeak();showStatus('✅ 全文朗读完毕')}
            return;
        }
        const chunk=speechChunks[speechChunkIdx];
        const rate=parseFloat($('rateSlider').value)||1;
        const utter=new SpeechSynthesisUtterance(chunk);
        utter.lang='zh-CN';
        const vname=$('voiceSelect').value;
        const voices=speechSynthesis.getVoices();
        const v=voices.find(x=>x.name===vname);
        if(v)utter.voice=v;
        utter.rate=rate;
        utter.pitch=parseFloat($('pitchSlider').value);
        utter.volume=parseFloat($('volumeSlider').value);

        let started=false;
        // 卡住自愈：没开始/没结束都重试一次，仍不行就跳过，绝不静默停住
        const onStall=()=>{
            if(gen!==speechGen||myToken!==utterToken||!isPlaying||isPaused)return;
            utterToken++;
            clearSpeechTimers();
            try{speechSynthesis.cancel()}catch(e){}
            if(speechWatchdogRetries<1){
                speechWatchdogRetries++;
                speakChunk(gen);
            }else{
                speechHadError=true;
                showStatus('⚠️ 朗读卡住，已跳过第 '+(currentIdx+1)+' 句');
                speechWatchdogRetries=0;
                speechChunkIdx=speechChunks.length;
                speakChunk(gen);
            }
        };
        speechStartTimer=setTimeout(()=>{if(!started)onStall()},3000);
        const estMs=Math.max(5000,Math.round(chunk.length*550/rate)+6000);

        utter.onstart=()=>{
            if(gen!==speechGen||myToken!==utterToken)return;
            started=true;
            if(speechStartTimer){clearTimeout(speechStartTimer);speechStartTimer=null}
            if(speechChunkIdx===0)highlight(currentIdx);
            speechEndTimer=setTimeout(onStall,estMs);
        };
        utter.onend=()=>{
            if(gen!==speechGen||myToken!==utterToken||!isPlaying)return;
            clearSpeechTimers();
            speechChunkIdx++;
            speechRetried=false;
            speechWatchdogRetries=0;
            speakChunk(gen);
        };
        utter.onerror=e=>{
            if(gen!==speechGen||myToken!==utterToken)return;
            clearSpeechTimers();
            const action=EB.speech.errorOutcome(e.error,speechRetried);
            if(action==='ignore')return;
            if(action==='retry'){speechRetried=true;speakChunk(gen);return}
            console.error('Speech error:',e);
            speechHadError=true;
            showStatus('⚠️ 朗读失败，已跳过第 '+(currentIdx+1)+' 句');
            speechRetried=false;
            speechWatchdogRetries=0;
            speechChunkIdx=speechChunks.length;
            speakChunk(gen);
        };
        // 清掉 Chromium 可能残留的 paused 状态，再入队
        try{speechSynthesis.resume()}catch(e){}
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
        isPaused=true;
        speechGen++;
        clearSpeechTimers();
        try{speechSynthesis.cancel()}catch(e){}
        setKeepAwake(false);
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
        saveProgress();
        speechGen++;
        clearSpeechTimers();
        setKeepAwake(false);
        speechSynthesis.cancel();
        speechChunks=[];speechChunkIdx=0;speechRetried=false;
        speechWatchdogRetries=0;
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
        saveProgress();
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

    // ---- 托管书库 ----
    let libraryBooks=[];
    let currentBookId='';
    let pendingRestore=false;
    async function refreshLibrary(){
        if(!window.electronAPI||!electronAPI.library){libraryBooks=[];return}
        try{libraryBooks=await electronAPI.library.list()}catch(e){libraryBooks=[]}
    }
    function saveProgress(bookId){
        const id=bookId||currentBookId;
        if(!id||!sentences.length||!window.electronAPI||!electronAPI.library)return;
        if(id===lastSavedBookId&&currentIdx===lastSavedIdx)return;
        lastSavedBookId=id;lastSavedIdx=currentIdx;
        electronAPI.library.updateProgress(id,currentIdx,sentences.length).catch(()=>{});
    }
    function restoreReadingPosition(){
        if(!pendingRestore||!currentBookId||!sentences.length)return false;
        const b=libraryBooks.find(x=>x.id===currentBookId);
        if(!b)return false;
        pendingRestore=false;
        currentIdx=EB.core.clampIndex(b.idx||0,sentences.length);
        renderPage(Math.floor(currentIdx/PAGESIZE),true);
        renderCurrentHighlight();
        scrollToSentence(currentIdx);
        updateProgress();
        if((b.idx||0)>0)showStatus('↩️ 已恢复到第 '+(currentIdx+1)+' 句');
        return true;
    }
    async function deleteBook(id){
        const b=libraryBooks.find(x=>x.id===id);
        if(!window.confirm('确定从书库删除《'+(b?b.name:id)+'》？副本文件会一并删除'))return;
        if(window.electronAPI&&electronAPI.library)await electronAPI.library.remove(id);
        if(currentBookId===id)currentBookId='';
        await refreshLibrary();
        renderBookshelf();
    }
    function fmtTime(ts){if(!ts)return'未知';const d=new Date(ts);return(d.getMonth()+1)+'/'+d.getDate()+' '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')}
    function showHome(){
        $('reader').style.display='none';
        $('dropZone').style.display='block';
        $('bookshelf').style.display='block';
        stopSpeak();
        currentBookId='';
    }
    function renderBookshelf(){
        const el=$('bookshelf');
        if(!libraryBooks.length){el.innerHTML='<h3>📚 我的书库</h3><div class="bs-empty">书库还是空的，拖入文件或点“导入文件夹”</div>';return}
        el.innerHTML='<h3>📚 我的书库 ('+libraryBooks.length+')</h3><div class="bs-list" id="bsList"></div><div class="bs-open-hint">点击直接打开并恢复上次位置；书已复制进书库，原文件移走也不影响</div>';
        const list=$('bsList');
        libraryBooks.forEach(b=>{
            const pct=Math.round(((b.idx||0)/Math.max(b.total||1,1))*100);
            const div=document.createElement('div');
            div.className='bs-item';
            const fmt=String(b.format||'txt').toUpperCase();
            const src=(b.source&&b.source!=='local')?' · '+escapeHtml(b.source):'';
            div.innerHTML='<div class="bs-icon">📄</div><div class="bs-info"><div class="bs-name">'+escapeHtml(b.name)+'</div><div class="bs-meta">'+fmt+' · '+(b.total||0)+'句 · '+fmtTime(b.lastRead)+src+'</div></div><div class="bs-progress">'+pct+'%</div><button class="bs-del" data-id="'+encodeURIComponent(b.id)+'">✕</button>';
            div.onclick=async e=>{
                if(e.target.classList.contains('bs-del'))return;
                await openLibraryBook(b.id);
            };
            list.appendChild(div);
        });
        list.querySelectorAll('.bs-del').forEach(btn=>{
            btn.onclick=async e=>{e.stopPropagation();await deleteBook(decodeURIComponent(btn.dataset.id))};
        });
    }
    async function showBookshelf(){
        showHome();
        await refreshLibrary();
        renderBookshelf();
    }
    async function openLibraryBook(id){
        if(!window.electronAPI||!electronAPI.library){showStatus('⚠️ 书库不可用');return}
        const gen=++loadToken;
        showStatus('⏳ 正在从书库打开…');
        let res;
        try{res=await electronAPI.library.open(id)}
        catch(e){showStatus('⚠️ 打开失败：'+e.message);return}
        if(gen!==loadToken)return;
        if(!res||!res.ok){showStatus('⚠️ 书库里找不到这个文件');await refreshLibrary();renderBookshelf();return}
        currentBookId=id;
        pendingRestore=true;
        await refreshLibrary();
        if(gen!==loadToken)return;
        const b=libraryBooks.find(x=>x.id===id);
        const ext='.'+((b&&b.format)||'txt');
        const base=(b&&b.name)||res.name||'book';
        const fileName=base.toLowerCase().endsWith(ext)?base:base+ext;
        const file=new File([res.data],fileName,{type:''});
        await handleFile(file,gen);
    }
    async function importFolder(){
        if(!window.electronAPI||!electronAPI.library)return;
        const r=await electronAPI.library.importFolder();
        if(!r||r.ok===false){if(r&&r.error!=='canceled')showStatus('⚠️ 导入失败：'+r.error);return}
        await refreshLibrary();renderBookshelf();
        const extra=(r.deduped?'，重复 '+r.deduped+' 本':'')+((r.failed&&r.failed.length)?'，失败 '+r.failed.length+' 个':'');
        showStatus('✅ 导入 '+r.imported+' 本'+extra);
    }
    const LEGACY_KEY='txt_reader_books_v1';
    const LEGACY_BACKUP='txt_reader_books_v1_backup';
    function migrateLegacyShelf(){
        try{
            const old=localStorage.getItem(LEGACY_KEY);
            if(old&&!localStorage.getItem(LEGACY_BACKUP))localStorage.setItem(LEGACY_BACKUP,old);
            localStorage.removeItem(LEGACY_KEY);
        }catch(e){}
    }
    window.addEventListener('beforeunload',()=>saveProgress());
    setInterval(()=>{if(isPlaying&&sentences.length){saveProgress()}},15000);
    window.toggleSpeak=toggleSpeak;
    migrateLegacyShelf();
    initDisplay();
    showBookshelf();
    $('progressBar').onclick=e=>{
        if(!sentences.length)return;
        const r=e.currentTarget.getBoundingClientRect();
        const ratio=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));
        const idx=Math.floor(ratio*sentences.length);
        jumpTo(idx);
    };
