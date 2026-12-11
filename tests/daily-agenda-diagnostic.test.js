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
  const date='2026-12-11';
  const [{item,slot}] = ctx.plannedStudyEntries(date);
  assert.equal(ctx.dailyStudyAction(date).type,'video');
  ctx.__getState().videoPlayer.watched[slot.videoId]=true;
  ctx.getDayLog(date).lessonMinutes=56;
  assert.equal(ctx.dailyStudyTargets(date).remaining,64);
  assert.equal(ctx.dailyStudyAction(date).type,'questions');
  assert.match(ctx.renderStudyPlanDay(date),/56 min de conteúdo · 49 min de questões da aula/);
  ctx.__getUi().shortStudySession={date,target:81};
  const short = ctx.dailyStudyAction(date);
  assert.equal(short.type,'previous');
  assert.equal(short.minutes,25);
  assert.equal(item.topic,'Medidas de Associação');
});

test('antes da retomada Hoje antecipa a pauta e a Trilha abre na semana de início', () => {
  const ctx = loadPlannerSandbox();
  ctx.__setOfficialSchedule(require('../official_schedule.json').items);
  ctx.__setVideoCatalog(require('../video_library/catalog.json').lessons);
  ctx.normalizeSyncedPlannerState();
  const sunday='2026-12-06';
  const start='2026-12-11';
  ctx.studyDateKey=()=>sunday;
  const dashboard=ctx.renderDashboardStudyPlan(sunday);
  assert.match(dashboard,/Estudo de 11\/12\/2026/);
  assert.match(dashboard,/Medidas de Associação/);
  assert.match(dashboard,/data-study-budget-date="2026-12-06"/);
  assert.doesNotMatch(dashboard,/data-study-budget-date="2026-12-11"/);
  assert.doesNotMatch(ctx.renderDashboardStudyPlan('2026-12-05'),/Medidas de Associação/);
  assert.equal(ctx.scheduleWeekAnchor(),start);
  assert.match(ctx.renderScheduleDayPicker(),/Videoaulas na semana · 56min/);
  assert.match(ctx.renderScheduleDayPicker(),/data-schedule-day="2026-12-11"/);
  ctx.__getUi().scheduleWeekAnchor=sunday;
  assert.equal(ctx.scheduleWeekAnchor(),sunday);
  ctx.__getUi().scheduleWeekAnchor='2026-12-14';
  assert.match(ctx.renderScheduleDayPicker(),/Videoaulas na semana · 5h 32min/);
});

test('a agenda usa a posição mais recente do vídeo para exibir e estimar o trecho pendente',()=>{
  const ctx=loadPlannerSandbox();
  ctx.__setOfficialSchedule(require('../official_schedule.json').items);
  ctx.__setVideoCatalog(require('../video_library/catalog.json').lessons);
  ctx.normalizeSyncedPlannerState();
  const date='2026-12-11';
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

test('Começar abre uma sessão de flashcards se a meta de questões da aula já foi cumprida',async()=>{
  const ctx=loadPlannerSandbox();
  ctx.__setOfficialSchedule(require('../official_schedule.json').items);
  ctx.__setVideoCatalog(require('../video_library/catalog.json').lessons);
  ctx.normalizeSyncedPlannerState();
  const date='2026-12-11';
  const {item,slot}=ctx.plannedStudyEntries(date)[0];
  const state=ctx.__getState();
  state.videoPlayer.watched[slot.videoId]=true;
  item.manualQ=10;
  ctx.getDayLog(date).lessonMinutes=56;
  const card={id:'card-da-aula',scheduleId:item.id,front:'Frente do teste',back:'Verso do teste',waiting:true};
  state.flashcardLibrary=[card];
  state.flashcardSettings.newLimit=1;
  assert.equal(ctx.statusOf(item),'Concluído');
  assert.equal(ctx.dailyStudyAction(date).type,'flashcards');
  const tabs=[];
  ctx.navigateToTab=tab=>tabs.push(tab);
  await ctx.startDailyStudyAction(date);
  assert.deepEqual(tabs,['flashcards']);
  assert.equal(ctx.__getUi().flashcardCustomSessionIds[0],card.id);
  assert.equal(ctx.__getUi().flashcardStudySession.plannedMinutes,49);
  assert.equal(card.waiting,false);
  state.flashcardSettings.newLimit=0;
  assert.notEqual(ctx.dailyStudyAction(date).type,'flashcards');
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
