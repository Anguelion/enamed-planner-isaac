'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const createPackages=require('../assets/flashcard-packages');

function manifest() {
  return {version:1,id:'test-pack',title:'Biblioteca de teste',cardCount:1,lessonCount:1,lessons:[
    {block:1,lessonOrder:1,title:'Tema',cardCount:1,file:'topics/01-01.json'}
  ]};
}

test('catálogo aceita os tópicos vinculados e rejeita caminho ou contagem inconsistente',()=>{
  const packages=createPackages({});
  const input=manifest();
  const result=packages.validateManifest(input);
  assert.equal(result.lessons[0].key,'01-01');
  for(const path of ['../dados.json','topics/../dados.json','topics\\arquivo.json','/topics/x.json','https://host/x','topics/%2e%2e/x.json']) {
    assert.throws(()=>packages.safePath(path),/Caminho inválido/);
  }
  assert.throws(()=>packages.validateManifest({...input,cardCount:2}),/contagens/);
  assert.throws(()=>packages.validateManifest({...input,lessons:[...input.lessons,...input.lessons],lessonCount:2,cardCount:2}),/repetido/);
});

test('o índice local carrega metadados sem colocar o corpo dos cards no estado pessoal',async()=>{
  const calls=[];
  const packages=createPackages({fetch:async path=>{
    calls.push(path);
    return {ok:true,json:async()=>manifest()};
  }});
  await packages.init({allowLocal:true});
  assert.deepEqual(calls,['flashcard_library/manifest.json']);
  assert.equal(packages.ready,true);
  assert.equal(packages.hasLesson(1,1),true);
  assert.equal(packages.hasLesson(1,2),false);
  assert.deepEqual(packages.cards(),[]);
  assert.deepEqual(packages.counts(),{cards:1,lessons:1,loadedCards:0,loadedLessons:0});
  assert.deepEqual(await packages.loadLesson(1,2),[]);
});

test('a biblioteca privada nunca tenta buscar o pacote no site público',async()=>{
  let calls=0;
  const packages=createPackages({fetch:async()=>{calls++;throw new Error('rede inesperada');}});
  await packages.init({accountId:'',allowLocal:false});
  assert.equal(calls,0);
  assert.equal(packages.ready,true);
  assert.equal(packages.metadata,null);
  assert.deepEqual(packages.cards(),[]);
});

test('trocar a conta cancela o índice pendente e limpa metadados da anterior',async()=>{
  let finish;
  const packages=createPackages({fetch:()=>new Promise(resolve=>{finish=resolve;})});
  const before=packages.init({allowLocal:true});
  packages.reset();
  await packages.init({allowLocal:false});
  finish({ok:true,json:async()=>manifest()});
  await assert.rejects(before,/conta foi alterada/);
  assert.equal(packages.metadata,null);
  assert.equal(packages.hasLesson(1,1),false);
  assert.deepEqual(packages.cards(),[]);
});

test('tópico valida IDs sem aceitar duplicados ou cartões incompletos',()=>{
  const packages=createPackages({});
  const lesson={cardCount:1,title:'Tema'};
  const card={id:'test-123-0',front:'<b>Frente</b>',back:'Verso'};
  assert.deepEqual(packages.validateTopic({cards:[card]},lesson),[card]);
  assert.throws(()=>packages.validateTopic({cards:[{...card,id:'"><script>'}]},lesson),/inválido/);
  assert.throws(()=>packages.validateTopic({cards:[{...card,back:''}]},lesson),/inválido/);
  assert.throws(()=>packages.validateTopic({cards:[card,card]},{cardCount:2}),/repetido/);
});
