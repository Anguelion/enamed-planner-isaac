'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadPlannerSandbox } = require('./planner-sandbox');

const legacyVersion = 'block12-duration-2026-11-16-v1';
const firstDay = '2026-11-16';
const restartDay = '2027-01-04';
const nextDay = '2027-01-05';
const plain = value=>JSON.parse(JSON.stringify(value));

function plannerWithLegacyDay() {
  const ctx = loadPlannerSandbox();
  ctx.__setOfficialSchedule(require('../official_schedule.json').items);
  ctx.__setVideoCatalog(require('../video_library/catalog.json').lessons);
  ctx.applyOfficialSchedule();
  const state = ctx.__getState();
  const [first,second] = state.schedule.filter(item=>item.block===12);
  const {video} = ctx.studyPlanParts(first)[0];
  for(const item of [first,second]) {
    const part = ctx.studyPlanParts(item)[0].video;
    item.date=firstDay;
    item.studySlots=[{date:firstDay,videoId:part.id,start:0,end:part.durationSeconds,minutes:Math.ceil(part.durationSeconds/60)}];
  }
  state.schedulePlanVersion=legacyVersion;
  state.reschedule={version:legacyVersion,restartDate:firstDay,dailyMinutes:120};
  return {ctx,state,first,second,video};
}

test('migra o trecho pendente do vídeo e mantém a parte estudada na data anterior',()=>{
  const {ctx,state,first,second,video} = plannerWithLegacyDay();
  const priorReview = {done:true,updatedAt:'2026-11-16T16:30:00Z'};
  state.previousBlockReviews={'1:1':priorReview};
  state.videoPlayer.resume[video.id]=650;
  state.videoPlayer.progress[video.id]={currentTime:700};
  first.notes='Minha anotação';
  first.hours=1;
  const originalId=first.id;
  assert.equal(ctx.ensureDurationStudyPlan(),true);
  assert.equal(state.reschedule.effectiveFrom,restartDay);
  assert.equal(first.id,originalId);
  assert.equal(first.notes,'Minha anotação');
  assert.equal(first.hours,1);
  assert.equal(state.previousBlockReviews['1:1'],priorReview);
  assert.equal(first.studySlots[0].date,firstDay);
  assert.equal(first.studySlots[0].end,700);
  assert.equal(first.studySlots[1].date,restartDay);
  assert.equal(first.studySlots[1].start,700);
  assert.equal(first.studySlots[1].end,video.durationSeconds);
  assert.ok(second.date>=restartDay);
  assert.equal(state.videoPlayer.resume[video.id],650);
  assert.equal(state.videoPlayer.progress[video.id].currentTime,700);
  assert.equal(ctx.ensureDurationStudyPlan(),false);
  const reviews = ctx.previousBlockReviewSchedule();
  assert.equal(reviews[0].date,firstDay);
  assert.equal(reviews[0].done,true);
  assert.equal(reviews[1].date,restartDay);
  for(const {date,minutes} of ctx.previousBlockReviewSchedule()) {
    if(date<restartDay) continue;
    const planned = ctx.plannedStudyEntries(date).filter(({slot})=>!slot.practice).reduce((sum,{slot})=>sum+slot.minutes,0);
    const reserved=ctx.previousBlockReviewSchedule().filter(r=>r.date===date).length*minutes+ctx.studyPlanSimuladoMinutes(date);
    assert.ok(state.reschedule.dailyMinutes-planned-reserved>=20);
  }
});

test('recalcula a pauta de 04/01 e retoma do ponto salvo',()=>{
  const {ctx,state,first,second,video} = plannerWithLegacyDay();
  for(const item of [first,second]) {
    item.date=restartDay;
    item.studySlots[0].date=restartDay;
  }
  state.videoPlayer.resume[video.id]=600;
  state.videoPlayer.resumeUpdatedAt[video.id]=`${restartDay}T15:00:00Z`;
  assert.equal(ctx.ensureDurationStudyPlan(),true);
  assert.equal(state.reschedule.effectiveFrom,restartDay);
  assert.equal(first.studySlots[0].start,600);
  assert.equal(state.videoPlayer.resume[video.id],600);
});

test('um plano anterior na sincronização não restaura slots removidos pelo novo plano',()=>{
  const {ctx,state,first,video} = plannerWithLegacyDay();
  first.studySlots[0].date=nextDay;
  first.date=nextDay;
  const oldPlan=structuredClone(state);
  state.videoPlayer.watched[video.id]=true;
  first.manualQ=10;
  first.manualFC=10;
  delete first.studySlots;
  ctx.ensureDurationStudyPlan();
  assert.equal(first.studySlots,undefined);
  const merged=ctx.mergePlannerActivityState(state,oldPlan,true);
  const fromOld=ctx.mergePlannerActivityState(oldPlan,state,false);
  assert.equal(merged.schedulePlanVersion,state.schedulePlanVersion);
  assert.equal(fromOld.schedulePlanVersion,state.schedulePlanVersion);
  for(const result of [merged,fromOld]) {
    const lesson=result.schedule.find(item=>item.id===first.id);
    assert.equal(lesson.studySlots,undefined);
    assert.equal(lesson.manualQ,10);
    assert.equal(result.videoPlayer.watched[video.id],true);
  }
});

test('na migração vence a posição mais recente de uma retomada de vídeo',()=>{
  const {ctx,state,first,video} = plannerWithLegacyDay();
  state.videoPlayer.progress[video.id]={currentTime:900,updatedAt:'2026-11-16T16:10:00Z'};
  state.videoPlayer.resume[video.id]=600;
  state.videoPlayer.resumeUpdatedAt[video.id]='2026-11-16T16:15:00Z';
  ctx.ensureDurationStudyPlan();
  assert.equal(first.studySlots[0].end,600);
  assert.equal(first.studySlots[1].start,600);
});

test('dois aparelhos que migraram separadamente adotam as datas da primeira migração',()=>{
  const {ctx,state,first} = plannerWithLegacyDay();
  ctx.ensureDurationStudyPlan();
  state.reschedule.migratedAt='2026-11-29T16:00:00Z';
  const other=structuredClone(state);
  other.reschedule.migratedAt='2026-11-30T16:00:00Z';
  other.reschedule.effectiveFrom=nextDay;
  const otherFirst=other.schedule.find(item=>item.id===first.id);
  otherFirst.date=nextDay;
  otherFirst.studySlots[0].date=nextDay;
  const synced=ctx.mergePlannerActivityState(state,other,true);
  assert.equal(synced.reschedule.effectiveFrom,restartDay);
  assert.equal(synced.schedule.find(item=>item.id===first.id).studySlots[0].date,restartDay);
});

test('replaneja um plano v2 e conserva os slots de aulas concluídas',()=>{
  const {ctx,state,first,video} = plannerWithLegacyDay();
  const oldVersion='block12-duration-2026-11-16-v2';
  state.schedulePlanVersion=oldVersion;
  state.reschedule.version=oldVersion;
  const completedSlots=plain(first.studySlots);
  state.videoPlayer.watched[video.id]=true;
  first.manualQ=10;
  first.manualFC=10;
  state.previousBlockReviews={'1:1':{done:true,updatedAt:'2026-11-18T15:00:00Z'}};
  ctx.ensureDurationStudyPlan();
  assert.equal(state.reschedule.version,'block12-duration-2027-01-04-v9');
  assert.deepEqual(plain(first.studySlots),completedSlots);
  const reviews=ctx.previousBlockReviewSchedule();
  assert.equal(reviews[0].date,firstDay);
  const pending=reviews.filter(review=>!review.done);
  assert.ok(pending[0].date>=restartDay);
  const byDate=Map.groupBy(pending,review=>review.date);
  assert.equal(byDate.size,56);
  assert.ok([...byDate.values()].every(reviews=>reviews.length<=2));
  assert.ok(pending.every(review=>review.date>=restartDay));
});

test('uma posição antiga não faz o calendário tratar o dia atual como já iniciado',()=>{
  const {ctx,state,first,video} = plannerWithLegacyDay();
  first.date=restartDay;
  first.studySlots[0].date=restartDay;
  state.videoPlayer.resume[video.id]=600;
  state.videoPlayer.resumeUpdatedAt[video.id]='2026-11-18T15:00:00Z';
  ctx.ensureDurationStudyPlan();
  assert.equal(state.reschedule.effectiveFrom,restartDay);
  const moved=first.studySlots.find(slot=>slot.date===restartDay);
  assert.equal(moved.start,600);
});

test('a migração do plano de 30/11 abre em 04/01 pela ordem oficial e tira Bradiarritmias da abertura',()=>{
  const {ctx,state} = plannerWithLegacyDay();
  const oldVersion='block12-duration-2026-11-29-v3';
  state.schedulePlanVersion=oldVersion;
  state.reschedule={version:oldVersion,restartDate:'2026-11-30',effectiveFrom:'2026-11-30'};
  const lessons=state.schedule.filter(item=>item.block===12);
  const oldDates=['2026-11-30','2026-12-01','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-07'];
  lessons.forEach((item,index)=>{
    const {video}=ctx.studyPlanParts(item)[0];
    item.date=oldDates[index];
    item.studySlots=[{date:item.date,videoId:video.id,start:0,end:video.durationSeconds,minutes:Math.ceil(video.durationSeconds/60)}];
  });
  assert.deepEqual(plain(ctx.plannedStudyEntries('2026-12-07').map(({item})=>item.lessonOrder)),[7]);
  ctx.ensureDurationStudyPlan();
  assert.deepEqual(plain(ctx.plannedStudyEntries(restartDay).map(({item})=>item.lessonOrder)),[1,2,3]);
  assert.deepEqual(plain(ctx.plannedStudyEntries(nextDay).map(({item})=>item.lessonOrder)),[4,4,5,6]);
  assert.equal(lessons[6].studySlots[0].date,'2027-01-06');
  assert.equal(state.reschedule.plannedFinishDate,'2027-02-28');
  assert.match(ctx.renderStudyPlanDay(restartDay),/Medidas de Associação/);
  assert.doesNotMatch(ctx.renderStudyPlanDay(restartDay),/Bradiarritmias/);
});

test('reconhece a prática concluída com MedCof mesmo antes de o pacote ser carregado',()=>{
  const {ctx,state,first,video} = plannerWithLegacyDay();
  state.videoPlayer.watched[video.id]=true;
  state.flashcardProgress['medcof-12-01-teste']={packageKey:'12-01',reviews:10};
  first.manualQ=10;
  ctx.ensureDurationStudyPlan();
  assert.equal(ctx.completedFlashcards(first),10);
  assert.ok(first.studySlots.every(slot=>slot.date<restartDay));
  assert.equal(ctx.plannedStudyEntries(restartDay)[0].item.lessonOrder,2);
});

test('a retomada mantém a ordem quando uma parte de Dor Pélvica já consta como vista no bloco 9',()=>{
  const {ctx,state}=plannerWithLegacyDay();
  ctx.markCompletedLessonsThroughBlockNine();
  ctx.ensureDurationStudyPlan();
  const lessons=state.schedule.filter(item=>item.block===12);
  assert.equal(lessons[3].studySlots.length,1);
  assert.equal(lessons[3].studySlots[0].date,nextDay);
  assert.equal(lessons[5].studySlots[0].date,nextDay);
  assert.equal(lessons[6].studySlots[0].date,'2027-01-06');
  assert.equal(state.reschedule.plannedFinishDate,'2027-02-28');
});

test('na retomada do plano de 15/12, as questões pendentes da primeira aula vêm antes da próxima aula',()=>{
  const {ctx,state,first,second,video}=plannerWithLegacyDay();
  state.schedulePlanVersion='block12-duration-2026-12-15-v7';
  state.reschedule={version:state.schedulePlanVersion,restartDate:'2026-12-15',effectiveFrom:'2026-12-15'};
  first.studySlots[0].date='2026-12-15';
  state.videoPlayer.watched[video.id]=true;
  first.manualQ=1;
  ctx.ensureDurationStudyPlan();
  assert.equal(first.studySlots[0].date,'2026-12-15');
  assert.ok(first.studySlots.some(slot=>slot.date===restartDay && slot.practice));
  assert.equal(ctx.dailyStudyAction(restartDay).item.id,first.id);
  assert.equal(ctx.dailyStudyAction(restartDay).limit,9);
  first.manualQ=10;
  assert.equal(ctx.dailyStudyAction(restartDay).item.id,second.id);
});

test('a Trilha usa a próxima data e mantém as datas anteriores de estudo no histórico',()=>{
  const {ctx,state}=plannerWithLegacyDay();
  ctx.ensureDurationStudyPlan();
  const [first,,,,peri,taqui,bradi]=state.schedule.filter(item=>item.block===12);
  const oldDates=['2026-12-04','2026-11-19'];
  for(const [index,item] of [peri,taqui].entries()){
    const planned=item.studySlots[0];
    const historical={...planned,date:oldDates[index],end:480,minutes:8};
    item.studySlots=[historical,{...planned,start:480,minutes:Math.ceil((planned.end-480)/60)}];
    item.date=historical.date;
  }
  const completedSlot={...bradi.studySlots[0],date:'2026-11-20'};
  bradi.studySlots=[completedSlot];
  bradi.date=completedSlot.date;
  state.videoPlayer.watched[completedSlot.videoId]=true;
  bradi.manualQ=10;
  bradi.manualFC=10;
  const ui=ctx.__getUi();
  ui.tab='cronograma';
  ui.scheduleBlock='12';
  const before=plain([peri.studySlots,taqui.studySlots,bradi.studySlots]);

  assert.equal(ctx.ensureDurationStudyPlan(),true);
  assert.equal(peri.date,peri.studySlots[1].date);
  assert.equal(taqui.date,taqui.studySlots[1].date);
  assert.deepEqual(plain([peri.studySlots,taqui.studySlots,bradi.studySlots]),before);
  assert.equal(ctx.ensureDurationStudyPlan(),false);
  const rows=ctx.filteredSchedule();
  assert.deepEqual(plain(rows.map(item=>item.lessonOrder)),[1,2,3,4,5,6,7]);
  assert.equal(ctx.scheduleTableDate(first),restartDay);
  assert.equal(ctx.scheduleTableDate(taqui),taqui.studySlots[1].date);
  assert.equal(ctx.scheduleTableDate(bradi),'');
  assert.equal(ctx.scheduleContentEstimate(taqui),` · ${ctx.formatStudyHours(taqui.studySlots[1].minutes/60)} no plano`);
  const html=ctx.renderScheduleTable(rows,true);
  assert.doesNotMatch(html,/19\/11\/2026|04\/12\/2026|20\/11\/2026|class="muted">undefined/);
  assert.match(ctx.renderScheduleTableDate(bradi),/Concluída/);
  ui.scheduleDay=oldDates[1];
  assert.equal(ctx.scheduleTableDate(taqui),oldDates[1]);
  assert.deepEqual(plain(ctx.filteredSchedule().map(item=>item.id)),[taqui.id]);
});

test('preserva a revisão concluída e mantém acessível uma pendência com a mesma data',()=>{
  const {ctx,state}=plannerWithLegacyDay();
  const done={done:true,updatedAt:'2026-12-09T15:00:00Z'};
  state.reschedule.previousReviewDates={'1:1':restartDay};
  state.previousBlockReviews={'1:1':done};
  ctx.ensureDurationStudyPlan();
  assert.equal(state.previousBlockReviews['1:1'],done);
  assert.equal(state.reschedule.previousReviewDates['1:1'],restartDay);
  assert.equal(state.reschedule.previousReviewDates['1:2'],restartDay);
  // Reproduz o calendário já salvo por uma versão que permitia a colisão.
  state.reschedule.previousReviewDates['1:2']=restartDay;
  assert.equal(ctx.previousBlockReviewForDate(restartDay).key,'1:2');
  assert.match(ctx.renderStudyPlanDay(restartDay),/Aleitamento Materno/);
  const target={...ctx.dailyStudyTargets(restartDay),short:true,remaining:15};
  const action=ctx.dailyStudyAction(restartDay,target);
  assert.equal(action.type,'previous');
  assert.equal(action.item.lessonOrder,2);
});

test('a Trilha avança para o próximo dia de uma aula dividida e preserva a data do calendário',()=>{
  const {ctx,state}=plannerWithLegacyDay();
  ctx.ensureDurationStudyPlan();
  const item=state.schedule.find(row=>row.studySlots?.every(slot=>slot.videoId)
    && new Set(row.studySlots.map(slot=>slot.date)).size>1);
  const firstDate=item.studySlots[0].date;
  for(const slot of item.studySlots.filter(part=>part.date===firstDate)) {
    state.videoPlayer.progress[slot.videoId]={currentTime:slot.end,updatedAt:`${firstDate}T15:00:00Z`};
  }
  const next=item.studySlots.find(slot=>slot.date>firstDate);
  const ui=ctx.__getUi();
  ui.tab='cronograma';
  assert.equal(ctx.scheduleTableDate(item),next.date);
  assert.equal(item.date,firstDate);
  ui.scheduleDay=firstDate;
  assert.equal(ctx.scheduleTableDate(item),firstDate);
});

test('a retomada reaproveita o que já foi concluído no plano anterior sem exigir flashcards',()=>{
  const {ctx,state,first,video}=plannerWithLegacyDay();
  const old='block12-duration-2026-12-10-v5';
  state.schedulePlanVersion=old;
  state.reschedule={version:old,restartDate:'2026-12-10',effectiveFrom:'2026-12-10'};
  first.date='2026-12-10';
  first.studySlots[0].date=first.date;
  state.videoPlayer.watched[video.id]=true;
  first.manualQ=10;
  first.manualFC=0;
  ctx.ensureDurationStudyPlan();
  assert.equal(first.studySlots[0].date,'2026-12-10');
  assert.equal(ctx.statusOf(first),'Concluído');
  assert.equal(ctx.plannedStudyEntries(restartDay)[0].item.lessonOrder,2);
  assert.equal(ctx.dailyStudyAction(restartDay).item.lessonOrder,2);
});

test('equilibra dias consecutivos sem trocar a ordem das videoaulas',()=>{
  const ctx=loadPlannerSandbox();
  const lessons=[45,42,20].map((duration,index)=>({id:`aula-${index}`,duration,manualQ:10}));
  const {days}=ctx.studyPlanCalendar(restartDay,nextDay,[]);
  const plan=ctx.buildStudyPlan(lessons,item=>[{video:{id:item.id,durationSeconds:item.duration*60}}],days);
  const slots=plain([...plan.slotsByLesson.values()].flat());
  assert.deepEqual([...new Set(slots.map(slot=>slot.videoId))],lessons.map(item=>item.id));
  const load=[restartDay,nextDay].map(date=>slots.filter(slot=>slot.date===date).reduce((sum,slot)=>sum+slot.minutes,0));
  assert.equal(slots.reduce((total,slot)=>total+slot.end-slot.start,0),107*60);
  assert.ok(load[0]+load[1]>=107 && load[0]+load[1]<=108);
  assert.ok(Math.abs(load[0]-load[1])<=18);
});

test('só aula e questões contam para completar uma aula e o bloco inteiro',()=>{
  const {ctx,state}=plannerWithLegacyDay();
  const lessons=state.schedule.filter(item=>item.block===12);
  const first=lessons[0];
  first.hours=0;
  first.manualQ=0;
  first.manualFC=50;
  assert.equal(ctx.statusOf(first),'Não Iniciado');
  assert.equal(ctx.progressOf(first),0);

  ctx.__setQuestionBank([{id:'outra-semana',collectionBlock:'11',topic:'Tema de outro bloco',options:{A:'A',B:'B'}}]);
  for(const item of lessons) {
    ctx.studyPlanParts(item).forEach(part=>{state.videoPlayer.watched[part.video.id]=true;});
    item.manualQ=10;
    item.manualFC=0;
  }
  first.manualQ=9;
  assert.equal(ctx.lessonQuestionTarget(first),10);
  assert.equal(ctx.statusOf(first),'Aguardando');
  assert.equal(ctx.progressOf(first),0.95);
  assert.notEqual(ctx.blockStatus(12),'done');
  assert.ok(!ctx.completedAcademicBlockIds().includes('12'));
  first.manualQ=10;
  assert.equal(ctx.statusOf(first),'Concluído');
  assert.equal(ctx.blockStatus(12),'done');
  assert.ok(ctx.completedAcademicBlockIds().includes('12'));
});
