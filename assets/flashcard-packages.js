(function(root,factory){
  'use strict';
  if(typeof module==='object' && module.exports) module.exports=factory;
  else root.ENAMED_FLASHCARD_PACKAGES=factory(root);
})(typeof globalThis!=='undefined'?globalThis:this,function(env){
  'use strict';
  const DATABASE='soqueromed-flashcard-packages-v1';
  const MAX_ENTRY_BYTES=32*1024*1024;
  const MAX_PACKAGE_BYTES=1024*1024*1024;
  const allowedTags=new Set(['MAIN','ARTICLE','SECTION','DIV','P','SPAN','STRONG','B','EM','I','U','S','DEL','MARK','SMALL','SUB','SUP','BR','HR','UL','OL','LI','TABLE','THEAD','TBODY','TFOOT','TR','TH','TD','BLOCKQUOTE','PRE','CODE','H1','H2','H3','H4','H5','H6','IMG','DETAILS','SUMMARY','FIGURE','FIGCAPTION']);
  const discardTags=new Set(['SCRIPT','STYLE','IFRAME','OBJECT','EMBED','SVG','MATH','FORM','INPUT','BUTTON','SELECT','TEXTAREA','META','LINK','BASE','TEMPLATE']);
  const allowedStyle=new Set(['color','background-color','font-weight','font-style','text-decoration','text-align','vertical-align','white-space','border-collapse','border-color','border-style','border-width']);
  let accountId='';
  let localAllowed=false;
  let manifest=null;
  let source='';
  let packageId='';
  let initialized=false;
  let generation=0;
  let databasePromise;
  let onChange=()=>{};
  let importRunning=false;
  const loaded=new Map();
  const pending=new Map();
  const blobUrls=new Map();
  const imageUrls=new Set();

  function safePath(value) {
    const path=String(value||'').replace(/^\.\//,'');
    if(!path || path.startsWith('/') || path.includes('\\') || path.split('/').some(part=>!part || part==='.' || part==='..') || /[\x00-\x1f:?%#]/.test(path)) throw new Error('Caminho inválido no pacote de flashcards.');
    return path;
  }
  function keyForLesson(block,order) {
    return `${String(Number(block)).padStart(2,'0')}-${String(Number(order)).padStart(2,'0')}`;
  }
  function validateManifest(value) {
    if(value?.version!==1 || !String(value.id||'').trim() || !Array.isArray(value.lessons) || !value.lessons.length) throw new Error('O arquivo não contém um catálogo de flashcards válido.');
    const keys=new Set();
    let count=0;
    const lessons=value.lessons.map(lesson=>{
      const block=Number(lesson.block),order=Number(lesson.lessonOrder);
      if(!Number.isInteger(block) || block<1 || block>30 || !Number.isInteger(order) || order<1) throw new Error('Aula inválida no catálogo de flashcards.');
      const key=keyForLesson(block,order);
      const cardCount=Number(lesson.cardCount);
      const file=safePath(lesson.file);
      if(keys.has(key) || !file.startsWith('topics/') || !file.endsWith('.json') || !Number.isInteger(cardCount) || cardCount<0) throw new Error('Tópico inválido ou repetido no catálogo de flashcards.');
      keys.add(key);
      count+=cardCount;
      return {...lesson,key,block,lessonOrder:order,file,cardCount};
    });
    if(Number(value.cardCount)!==count || Number(value.lessonCount)!==lessons.length) throw new Error('As contagens do catálogo de flashcards divergem.');
    return {...value,lessons,cardCount:count,lessonCount:lessons.length};
  }
  function validateTopic(value,lesson) {
    if(!Array.isArray(value?.cards) || value.cards.length!==lesson.cardCount) throw new Error(`O tópico ${lesson.title||lesson.key} está incompleto.`);
    const ids=new Set();
    for(const card of value.cards) {
      if(typeof card.id!=='string' || !/^[a-zA-Z0-9_.:-]+$/.test(card.id) || ids.has(card.id) || typeof card.front!=='string' || !card.front.trim() || typeof card.back!=='string' || !card.back.trim()) throw new Error('O tópico contém um flashcard inválido ou repetido.');
      ids.add(card.id);
    }
    return value.cards;
  }
  function openDatabase() {
    if(databasePromise) return databasePromise;
    databasePromise=new Promise((resolve,reject)=>{
      if(!env.indexedDB) { reject(new Error('O armazenamento de flashcards está indisponível neste navegador.')); return; }
      const request=env.indexedDB.open(DATABASE,1);
      request.onupgradeneeded=()=>{
        const database=request.result;
        database.createObjectStore('files',{keyPath:['accountId','packageId','path']});
        database.createObjectStore('packages',{keyPath:'accountId'});
      };
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
      request.onblocked=()=>reject(new Error('Feche outras janelas do planner para preparar a biblioteca.'));
    }).catch(error=>{databasePromise=null;throw error;});
    return databasePromise;
  }
  async function getRecord(store,key) {
    const database=await openDatabase();
    return new Promise((resolve,reject)=>{
      const transaction=database.transaction(store,'readonly');
      const request=transaction.objectStore(store).get(key);
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
  }
  async function putRecord(store,record) {
    const database=await openDatabase();
    return new Promise((resolve,reject)=>{
      const transaction=database.transaction(store,'readwrite');
      transaction.objectStore(store).put(record);
      transaction.oncomplete=()=>resolve();
      transaction.onerror=()=>reject(transaction.error || new Error('Não foi possível gravar os flashcards.'));
      transaction.onabort=()=>reject(transaction.error || new Error('A gravação dos flashcards foi interrompida.'));
    });
  }
  async function deletePackageFiles(owner,id) {
    if(!id) return;
    const database=await openDatabase();
    return new Promise((resolve,reject)=>{
      const transaction=database.transaction('files','readwrite');
      const request=transaction.objectStore('files').openCursor();
      request.onsuccess=()=>{
        const cursor=request.result;
        if(!cursor) return;
        if(cursor.value.accountId===owner && cursor.value.packageId===id) cursor.delete();
        cursor.continue();
      };
      transaction.oncomplete=resolve;
      transaction.onerror=()=>reject(transaction.error);
    });
  }
  function assertGeneration(token) {
    if(token!==generation) throw new Error('A conta foi alterada durante o carregamento dos flashcards.');
  }
  function notify() { onChange({ready:initialized,manifest,counts:counts()}); }
  function reset() {
    generation++;
    for(const url of blobUrls.values()) {if(url.startsWith('blob:')) env.URL?.revokeObjectURL(url);}
    loaded.clear();
    pending.clear();
    blobUrls.clear();
    imageUrls.clear();
    manifest=null;
    packageId='';
    source='';
    accountId='';
    initialized=false;
    onChange=()=>{};
  }
  async function init(options={}) {
    reset();
    accountId=String(options.accountId||'');
    localAllowed=Boolean(options.allowLocal);
    onChange=typeof options.onChange==='function'?options.onChange:()=>{};
    const token=generation;
    if(accountId) {
      let record;
      try {record=await getRecord('packages',accountId);}
      catch(error) {if(!localAllowed) throw error;}
      assertGeneration(token);
      if(record) {
        manifest=validateManifest(record.manifest);
        packageId=record.packageId;
        source='private';
      }
    }
    if(!manifest && localAllowed) {
      const response=await env.fetch('flashcard_library/manifest.json',{cache:'no-store'});
      assertGeneration(token);
      if(response.ok) {
        manifest=validateManifest(await response.json());
        assertGeneration(token);
        source='local';
        packageId=manifest.id;
      } else if(response.status!==404) throw new Error('Não foi possível carregar o catálogo local de flashcards.');
    }
    initialized=true;
    notify();
    return manifest;
  }
  function counts() {
    return {cards:manifest?.cardCount||0,lessons:manifest?.lessonCount||0,loadedCards:cards().length,loadedLessons:loaded.size};
  }
  function cards() { return [...loaded.values()].flat(); }
  function hasLesson(block,order) {
    const key=keyForLesson(block,order);
    return Boolean(manifest?.lessons.some(lesson=>lesson.key===key && lesson.cardCount>0));
  }
  function mimeFor(path) {
    const extension=path.split('.').at(-1)?.toLowerCase();
    return {png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',avif:'image/avif'}[extension]||'application/octet-stream';
  }
  function htmlDocument(html) {
    if(!env.DOMParser) throw new Error('O navegador não oferece leitura segura dos flashcards.');
    return new env.DOMParser().parseFromString(String(html||''),'text/html');
  }
  function imagePaths(html) {
    const document=htmlDocument(html);
    const result=[];
    for(const image of document.querySelectorAll('img[src]')) {
      const raw=image.getAttribute('src');
      try {
        const path=safePath(raw);
        if(path.startsWith('media/') && mimeFor(path)!=='application/octet-stream') result.push(path);
      } catch(error) {}
    }
    return result;
  }
  function sanitizeHtml(html) {
    const document=htmlDocument(html);
    function clean(node) {
      if(node.nodeType===3) return document.createTextNode(node.textContent);
      if(node.nodeType!==1 || discardTags.has(node.tagName)) return document.createTextNode('');
      const children=[...node.childNodes];
      if(!allowedTags.has(node.tagName)) {
        const fragment=document.createDocumentFragment();
        for(const child of children) fragment.appendChild(clean(child));
        return fragment;
      }
      const element=document.createElement(node.tagName.toLowerCase());
      if(node.tagName==='IMG') {
        const raw=node.getAttribute('src')||'';
        const resolved=blobUrls.get(raw)||raw;
        if(!imageUrls.has(resolved)) return document.createTextNode(node.getAttribute('alt')||'');
        element.setAttribute('src',resolved);
        element.setAttribute('alt',node.getAttribute('alt')||'');
        element.setAttribute('loading','lazy');
        element.setAttribute('decoding','async');
      }
      for(const property of allowedStyle) {
        const value=node.style.getPropertyValue(property);
        if(value && !/url\s*\(|expression\s*\(|[<>]/i.test(value)) element.style.setProperty(property,value);
      }
      if(['TD','TH'].includes(node.tagName)) {
        for(const attr of ['colspan','rowspan']) {
          const value=Number(node.getAttribute(attr));
          if(Number.isInteger(value) && value>=1 && value<=20) element.setAttribute(attr,String(value));
        }
      }
      for(const child of children) element.appendChild(clean(child));
      return element;
    }
    const container=document.createElement('div');
    for(const child of [...document.body.childNodes]) container.appendChild(clean(child));
    return container.innerHTML;
  }
  async function loadImage(path,token,owner,id,mode) {
    if(blobUrls.has(path)) return;
    if(mode==='local') {
      const url=`flashcard_library/${safePath(path)}`;
      blobUrls.set(path,url);
      imageUrls.add(url);
      return;
    }
    const record=await getRecord('files',[owner,id,path]);
    assertGeneration(token);
    if(!record?.blob) return;
    const url=env.URL.createObjectURL(record.blob);
    blobUrls.set(path,url);
    imageUrls.add(url);
  }
  async function topicPayload(lesson,token,owner,id,mode) {
    if(mode==='private') {
      const record=await getRecord('files',[owner,id,lesson.file]);
      assertGeneration(token);
      if(!record?.blob) throw new Error(`Os flashcards de ${lesson.title} não foram encontrados neste aparelho.`);
      return JSON.parse(await record.blob.text());
    }
    const response=await env.fetch(`flashcard_library/${lesson.file}`,{cache:'no-store'});
    if(!response.ok) throw new Error(`Não foi possível carregar os flashcards de ${lesson.title}.`);
    assertGeneration(token);
    return response.json();
  }
  async function loadLesson(block,order) {
    if(!initialized) throw new Error('A biblioteca de flashcards ainda está sendo preparada.');
    const key=keyForLesson(block,order);
    if(loaded.has(key)) return loaded.get(key);
    if(pending.has(key)) return pending.get(key);
    const lesson=manifest?.lessons.find(item=>item.key===key);
    if(!lesson) return [];
    const token=generation,owner=accountId,id=packageId,mode=source;
    const promise=(async()=>{
      const input=validateTopic(await topicPayload(lesson,token,owner,id,mode),lesson);
      assertGeneration(token);
      const paths=new Set(input.flatMap(card=>[...imagePaths(card.front),...imagePaths(card.back)]));
      for(const path of paths) await loadImage(path,token,owner,id,mode);
      assertGeneration(token);
      const output=input.map(card=>({
        ...card,front:sanitizeHtml(card.front),back:sanitizeHtml(card.back),format:'html',
        block:lesson.block,lessonOrder:lesson.lessonOrder,packageKey:key,sourceType:'package',staticPackage:true
      }));
      loaded.set(key,output);
      notify();
      return output;
    })().finally(()=>{if(token===generation) pending.delete(key);});
    pending.set(key,promise);
    return promise;
  }
  async function loadAll() {
    const token=generation;
    for(const lesson of manifest?.lessons || []) {
      assertGeneration(token);
      await loadLesson(lesson.block,lesson.lessonOrder);
    }
    return cards();
  }
  async function importFile(file) {
    if(importRunning) throw new Error('Uma importação de flashcards já está em andamento.');
    if(!accountId) throw new Error('Entre na sua conta antes de importar a biblioteca privada.');
    if(!file?.stream || !env.fflate?.Unzip) throw new Error('O navegador não oferece importação de ZIP neste momento.');
    importRunning=true;
    const owner=accountId,token=generation;
    const id=`package-${env.crypto?.randomUUID?.()||Date.now()}`;
    const oldPackageId=source==='private'?packageId:'';
    const paths=new Set();
    const entryNames=new Set();
    let manifestBlob;
    let published=false;
    let totalBytes=0;
    let failure;
    let queue=Promise.resolve();
    const reader=file.stream().getReader();
    const unzip=new env.fflate.Unzip(entry=>{
      if(entry.name.endsWith('/')) return;
      const path=safePath(entry.name);
      if(entryNames.has(path)) throw new Error('O ZIP contém arquivos repetidos.');
      entryNames.add(path);
      if(path!=='manifest.json' && !/^topics\/[a-zA-Z0-9_.-]+\.json$/.test(path) && !(path.startsWith('media/') && mimeFor(path)!=='application/octet-stream')) return;
      paths.add(path);
      if(paths.size>20000) throw new Error('O pacote contém arquivos demais.');
      const chunks=[];
      let bytes=0;
      entry.ondata=(error,data,final)=>{
        if(error) { failure=error; return; }
        bytes+=data.length;
        totalBytes+=data.length;
        if(bytes>MAX_ENTRY_BYTES || totalBytes>MAX_PACKAGE_BYTES) { failure=new Error('O pacote excedeu o tamanho permitido para este aparelho.'); entry.terminate(); return; }
        if(data.length) chunks.push(data);
        if(final) {
          const blob=new env.Blob(chunks,{type:path.endsWith('.json')?'application/json':mimeFor(path)});
          if(path==='manifest.json') manifestBlob=blob;
          queue=queue.then(()=>{
            assertGeneration(token);
            return putRecord('files',{accountId:owner,packageId:id,path,blob});
          }).catch(error=>{failure=error;});
        }
      };
      entry.start();
    });
    unzip.register(env.fflate.UnzipInflate);
    try {
      while(true) {
        const {done,value}=await reader.read();
        assertGeneration(token);
        if(done) {unzip.push(new Uint8Array(),true);break;}
        unzip.push(value,false);
        await queue;
        if(failure) throw failure;
      }
      await queue;
      if(failure) throw failure;
      if(!manifestBlob) throw new Error('O ZIP não contém manifest.json na raiz.');
      const nextManifest=validateManifest(JSON.parse(await manifestBlob.text()));
      const cardIds=new Set();
      for(const lesson of nextManifest.lessons) {
        if(!paths.has(lesson.file)) throw new Error(`O ZIP está sem o tópico ${lesson.title}.`);
        const record=await getRecord('files',[owner,id,lesson.file]);
        assertGeneration(token);
        const topic=validateTopic(JSON.parse(await record.blob.text()),lesson);
        for(const card of topic) {
          if(cardIds.has(card.id)) throw new Error('O ZIP contém identificadores de flashcards repetidos entre tópicos.');
          cardIds.add(card.id);
          for(const path of [...imagePaths(card.front),...imagePaths(card.back)]) {
            if(!paths.has(path)) throw new Error('Uma imagem referenciada pelos flashcards está ausente do ZIP.');
          }
        }
      }
      assertGeneration(token);
      await putRecord('packages',{accountId:owner,packageId:id,manifest:nextManifest});
      published=true;
      assertGeneration(token);
      for(const url of blobUrls.values()) {if(url.startsWith('blob:')) env.URL.revokeObjectURL(url);}
      loaded.clear();pending.clear();blobUrls.clear();imageUrls.clear();
      manifest=nextManifest;packageId=id;source='private';
      notify();
      if(oldPackageId) deletePackageFiles(owner,oldPackageId).catch(()=>{});
      return manifest;
    } catch(error) {
      await reader.cancel().catch(()=>{});
      await queue;
      if(!published) await deletePackageFiles(owner,id).catch(()=>{});
      throw error;
    } finally {
      importRunning=false;
      reader.releaseLock();
    }
  }
  return {
    init,loadLesson,loadAll,hasLesson,cards,counts,importFile,reset,dispose:reset,sanitizeHtml,
    validateManifest,validateTopic,safePath,
    get ready(){return initialized;},
    get metadata(){return manifest;}
  };
});
