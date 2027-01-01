'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {loadPlannerSandbox} = require('./planner-sandbox');

test('tempo realizado soma apenas a parcela do cronômetro que ainda não foi gravada', () => {
  const ctx = loadPlannerSandbox();
  const date = ctx.studyDateKey();
  const log = ctx.getDayLog(date);
  Object.assign(log,{lessonMinutes:7,questionMinutes:0,flashcardMinutes:0,materialMinutes:0,simuladoMinutes:0});
  ctx.__setStudyTimeTracker({kind:'video',elapsedSeconds:600,committedSeconds:420});
  assert.equal(ctx.dailyStudySnapshot(date).totalMinutes,10);
});

test('pauta mantém os minutos originais de prática quando o vídeo é concluído', () => {
  const ctx = loadPlannerSandbox();
  ctx.__setOfficialSchedule(require('../official_schedule.json').items);
  ctx.__setVideoCatalog(require('../video_library/catalog.json').lessons);
  ctx.normalizeSyncedPlannerState();
  const date='2027-01-04';
  const [{item,slot}] = ctx.plannedStudyEntries(date);
  assert.equal(ctx.dailyStudyAction(date).type,'video');
  for(const entry of ctx.plannedStudyEntries(date)) ctx.__getState().videoPlayer.watched[entry.slot.videoId]=true;
  ctx.getDayLog(date).lessonMinutes=124;
  assert.equal(ctx.dailyStudyTargets(date).remaining,106);
  assert.equal(ctx.dailyStudyAction(date).type,'questions');
  assert.match(ctx.renderStudyPlanDay(date),/124 min de conteúdo · 86 min de questões da aula · 20 min de revisão/);
  ctx.__getUi().shortStudySession={date,target:149};
  const short = ctx.dailyStudyAction(date);
  assert.equal(short.type,'questions');
  assert.equal(short.minutes,25);
  assert.equal(item.topic,'Medidas de Associação');
});

test('antes da retomada Hoje antecipa a pauta e a Trilha abre na semana de início', () => {
  const ctx = loadPlannerSandbox();
  ctx.__setOfficialSchedule(require('../official_schedule.json').items);
  ctx.__setVideoCatalog(require('../video_library/catalog.json').lessons);
  ctx.normalizeSyncedPlannerState();
  const sunday='2027-01-03';
  const start='2027-01-04';
  ctx.studyDateKey=()=>sunday;
  const dashboard=ctx.renderDashboardStudyPlan(sunday);
  assert.match(dashboard,/Estudo de 04\/01\/2027/);
  assert.match(dashboard,/Medidas de Associação/);
  assert.match(dashboard,/data-study-budget-date="2027-01-03"/);
  assert.doesNotMatch(dashboard,/data-study-budget-date="2027-01-04"/);
  assert.doesNotMatch(ctx.renderDashboardStudyPlan('2027-01-02'),/Medidas de Associação/);
  assert.equal(ctx.scheduleWeekAnchor(),start);
  assert.match(ctx.renderScheduleDayPicker(),/Videoaulas na semana · 15h 9min/);
  assert.match(ctx.renderScheduleDayPicker(),/data-schedule-day="2027-01-04"/);
  ctx.__getUi().scheduleWeekAnchor=sunday;
  assert.equal(ctx.scheduleWeekAnchor(),sunday);
});

test('a agenda usa a posição mais recente do vídeo para exibir e estimar o trecho pendente',()=>{
  const ctx=loadPlannerSandbox();
  ctx.__setOfficialSchedule(require('../official_schedule.json').items);
  ctx.__setVideoCatalog(require('../video_library/catalog.json').lessons);
  ctx.normalizeSyncedPlannerState();
  const date='2027-01-04';
  const {item,slot}=ctx.plannedStudyEntries(date)[0];
  const player=ctx.__getState().videoPlayer;
  player.progress[slot.videoId]={currentTime:slot.end,updatedAt:`${date}T13:00:00Z`};
  player.resume[slot.videoId]=360;
  player.resumeUpdatedAt[slot.videoId]=`${date}T15:00:00Z`;
  assert.equal(ctx.plannedVideoOptions(item,slot).done,false);
  assert.equal(ctx.dailyStudyAction(date).type,'video');
  assert.equal(ctx.dailyStudyAction(date).minutes,Math.ceil((slot.end-360)/60));
  assert.doesNotMatch(ctx.renderStudyPlanDay(date),/min · visto/);
});

test('a pauta termina após vídeo e questões, mesmo com flashcards disponíveis',()=>{
  const ctx=loadPlannerSandbox();
  ctx.__setOfficialSchedule(require('../official_schedule.json').items);
  ctx.__setVideoCatalog(require('../video_library/catalog.json').lessons);
  ctx.normalizeSyncedPlannerState();
  const date='2027-01-04';
  const {item,slot}=ctx.plannedStudyEntries(date)[0];
  const state=ctx.__getState();
  state.videoPlayer.watched[slot.videoId]=true;
  item.manualQ=10;
  for(const entry of ctx.plannedStudyEntries(date)) {
    state.videoPlayer.watched[entry.slot.videoId]=true;
    entry.item.manualQ=10;
  }
  ctx.getDayLog(date).lessonMinutes=124;
  const card={id:'card-da-aula',scheduleId:item.id,front:'Frente do teste',back:'Verso do teste',waiting:true};
  state.flashcardLibrary=[card];
  state.flashcardSettings.newLimit=1;
  assert.equal(ctx.statusOf(item),'Concluído');
  for(const review of ctx.previousBlockReviewSchedule().filter(row=>row.date===date)) ctx.setPreviousBlockReview(review.key,true);
  assert.equal(ctx.dailyStudyAction(date),null);
  assert.equal(card.waiting,true);
});

test('questões da aula e busca exibem só o curso, inclusive sem comentário',async()=>{
  const ctx=loadPlannerSandbox();
  ctx.__setOfficialSchedule(require('../official_schedule.json').items);
  ctx.applyOfficialSchedule();
  const item=ctx.__getState().schedule.find(row=>row.block===12 && row.lessonOrder===1);
  const official={id:'curso',collectionBlock:12,topic:item.topic,scheduleId:item.id,stem:'Enunciado da questão semanal original?',options:{A:'Sim',B:'Não'},answer:'A',source:'QUESTÕES BLOCO 12 (SEMANAIS).txt'};
  const extra={...official,id:'extra',source:'Questões complementares - Bloco 12',comment:'Comentário complementar mais longo para a mesma questão.'};
  const personal={...official,id:'pessoal',personalImport:true};
  const external={...official,id:'externa',collectionBlock:'anki:cardiologia'};
  const dedup=ctx.deduplicateQuestions([extra,official]);
  assert.equal(dedup[0].id,official.id);
  ctx.__setQuestionBank([official,extra,personal,external]);
  const tabs=[];
  ctx.navigateToTab=tab=>tabs.push(tab);
  await ctx.openQuestionsForSchedule(item.id,{maxQuestions:10,reviewWhenDone:true});
  assert.deepEqual(tabs,['questoes']);
  assert.deepEqual(Array.from(ctx.filteredQuestions(),q=>q.id),['curso']);
  assert.equal(ctx.availableQuestionsForLesson(item),1);
  ctx.__getState().questionProgress.curso={answeredAt:'2026-12-15T15:00:00Z',scheduleId:item.id,correct:true};
  ctx.openMaterialsForSchedule=()=>{throw new Error('a pauta não deve abrir leitura ao esgotar as questões');};
  await ctx.openQuestionsForSchedule(item.id,{maxQuestions:10,reviewWhenDone:true});
  assert.deepEqual(tabs,['questoes']);
});

test('diagnóstico exclui itens respondidos ou repetidos e cobre Saúde Mental e Saúde Coletiva', () => {
  const ctx = loadPlannerSandbox();
  const question = (id,area,stem) => ({id,area,stem,source:'Banco de teste',options:{A:'A1',B:'B1'},answer:'A',comment:'Comentário suficiente para o diagnóstico com correção.'});
  const source = [
    question('seen','Clínica Médica','Enunciado já resolvido'),
    question('same-stem','Clínica Médica','Enunciado já resolvido!'),
    question('other-seen','Pediatria','Questão já vista em outro simulado'),
    question('mental','Saúde Mental','Questão nova de saúde mental'),
    question('public','Saúde Coletiva','Questão nova de saúde coletiva'),
    question('clinical','Clínica Médica','Questão nova de clínica médica')
  ];
  ctx.__setQuestionBank(source);
  const state = ctx.__getState();
  state.questionProgress={seen:{answeredAt:'2026-11-15T12:00:00Z',correct:true}};
  state.simuladoRuns=[{answers:{'other-seen':'A'}}];
  const selected=ctx.buildDiagnosticSimulado(12);
  assert.deepEqual(Array.from(selected,q=>q.id).sort(),['clinical','mental','public']);
  const result=ctx.simuladoResult({sourceType:'generated',questionIds:Array.from(selected,q=>q.id),answers:{mental:'A'}});
  assert.equal(result.byArea.find(area=>area.area==='Saúde Mental').correct,1);
  assert.equal(result.byArea.find(area=>area.area==='Saúde Coletiva').total,1);
});

test('o sábado mostra simulado de uma hora e permite retomar ou corrigir a tentativa',()=>{
  const ctx=loadPlannerSandbox();
  ctx.__setOfficialSchedule(require('../official_schedule.json').items);
  ctx.__setVideoCatalog(require('../video_library/catalog.json').lessons);
  ctx.normalizeSyncedPlannerState();
  const date='2027-01-09';
  ctx.__getUi().scheduleWeekAnchor=date;
  assert.match(ctx.renderScheduleDayPicker(),/09\/01\/2027: .*simulado/);
  assert.ok(ctx.plannedStudyEntries(date).length>0);
  assert.match(ctx.renderStudyPlanDay(date),/60 min de simulado e correção/);
  assert.doesNotMatch(ctx.renderStudyPlanDay('2027-01-02'),/Começar simulado/);
  assert.doesNotMatch(ctx.renderStudyPlanDay('2027-01-10'),/Começar simulado/);
  assert.match(ctx.renderStudyPlanDay(date),/12 questões do curso · 36 min de prova · 24 min de correção/);
  const run={id:'simulado-sabado',studyPlanDate:date};
  ctx.__getState().simuladoRuns=[run];
  assert.match(ctx.renderStudyPlanDay(date),/Retomar simulado/);
  run.finishedAt='2027-01-09T13:00:00Z';
  assert.match(ctx.renderStudyPlanDay(date),/Corrigir simulado/);
  const course={id:'curso',collectionBlock:12,area:'Clínica Médica',stem:'Enunciado inédito do curso?',options:{A:'A1',B:'B1'},answer:'A',source:'QUESTÕES BLOCO 12 (SEMANAIS).txt',comment:'Comentário suficiente para o diagnóstico com correção.'};
  ctx.__setQuestionBank([course,{...course,id:'complementar',stem:'Enunciado complementar?',source:'Questões complementares - Bloco 12'}]);
  assert.deepEqual(Array.from(ctx.buildDiagnosticSimulado(12,{courseOnly:true}),q=>q.id),['curso']);
});

test('cartão-resposta do Inep corrige só itens válidos e mantém o número original', () => {
  const ctx = loadPlannerSandbox();
  const exam = structuredClone(require('../imported_simulados/enamed-2025-inep-caderno-01.json'));
  exam.questions.forEach(q=>{q.answerSheetOnly=true;q.sourceType='imported';q.importedSimId=exam.id;});
  ctx.exam = exam;
  vm.runInContext('importedSimulados=[exam];',ctx);
  const run={sourceType:'imported',importedSimId:exam.id,questionIds:exam.questions.map(q=>q.id),answers:{[exam.questions[0].id]:'A',[exam.questions[1].id]:'B'}};
  const result=ctx.simuladoResult(run);
  assert.equal(result.total,90);
  assert.equal(result.correct,1);
  assert.equal(result.skipped.length,89);
  assert.match(ctx.renderSimuladoResult(run,exam.questions),/10 itens fora da pontuação/);
  assert.match(ctx.renderSimuladoExam(run,exam.questions,exam.questions[0]),/Abrir PDF na página da questão/);
});
