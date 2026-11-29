'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadPlannerSandbox } = require('./planner-sandbox');

const legacyVersion = 'block12-duration-2026-11-16-v1';
const firstDay = '2026-11-16';
const restartDay = '2026-11-30';
const nextDay = '2026-12-01';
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
  assert.equal(ctx.ensureDurationStudyPlan('2026-11-29'),true);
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
  assert.equal(ctx.ensureDurationStudyPlan(restartDay),false);
  const reviews = ctx.previousBlockReviewSchedule();
  assert.equal(reviews[0].date,firstDay);
  assert.equal(reviews[0].done,true);
  assert.equal(reviews[1].date,restartDay);
  for(const {date,minutes} of ctx.previousBlockReviewSchedule()) {
    if(date<restartDay) continue;
    const planned = ctx.plannedStudyEntries(date).filter(({slot})=>!slot.practice).reduce((sum,{slot})=>sum+slot.minutes,0);
    assert.ok(planned<=90);
    assert.ok(120-planned-minutes>=20);
  }
});

test('mantém o dia já iniciado e aplica os limites a partir do próximo dia útil',()=>{
  const {ctx,state,first,second,video} = plannerWithLegacyDay();
  for(const item of [first,second]) {
    item.date=restartDay;
    item.studySlots[0].date=restartDay;
  }
  const slots=plain([first.studySlots,second.studySlots]);
  state.videoPlayer.resume[video.id]=600;
  state.videoPlayer.resumeUpdatedAt[video.id]='2026-11-30T15:00:00Z';
  assert.equal(ctx.ensureDurationStudyPlan(restartDay),true);
  assert.equal(state.reschedule.effectiveFrom,nextDay);
  assert.deepEqual(plain([first.studySlots,second.studySlots]),slots);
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
  ctx.ensureDurationStudyPlan('2026-11-29');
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
  ctx.ensureDurationStudyPlan(restartDay);
  assert.equal(first.studySlots[0].end,600);
  assert.equal(first.studySlots[1].start,600);
});

test('dois aparelhos que migraram separadamente adotam as datas da primeira migração',()=>{
  const {ctx,state,first} = plannerWithLegacyDay();
  ctx.ensureDurationStudyPlan('2026-11-29');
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

test('replaneja um plano v2 em 30/11 e conserva os slots de aulas concluídas',()=>{
  const {ctx,state,first,video} = plannerWithLegacyDay();
  const oldVersion='block12-duration-2026-11-16-v2';
  state.schedulePlanVersion=oldVersion;
  state.reschedule.version=oldVersion;
  const completedSlots=plain(first.studySlots);
  state.videoPlayer.watched[video.id]=true;
  first.manualQ=10;
  first.manualFC=10;
  state.previousBlockReviews={'1:1':{done:true,updatedAt:'2026-11-18T15:00:00Z'}};
  ctx.ensureDurationStudyPlan('2026-11-29');
  assert.equal(state.reschedule.version,'block12-duration-2026-11-29-v3');
  assert.deepEqual(plain(first.studySlots),completedSlots);
  const reviews=ctx.previousBlockReviewSchedule();
  assert.equal(reviews[0].date,firstDay);
  const pending=reviews.filter(review=>!review.done);
  assert.equal(pending[0].date,restartDay);
  assert.equal(new Set(pending.map(review=>review.date)).size,pending.length);
  assert.ok(pending.every(review=>review.date>=restartDay));
});

test('uma posição antiga não faz o calendário tratar o dia atual como já iniciado',()=>{
  const {ctx,state,first,video} = plannerWithLegacyDay();
  first.date=restartDay;
  first.studySlots[0].date=restartDay;
  state.videoPlayer.resume[video.id]=600;
  state.videoPlayer.resumeUpdatedAt[video.id]='2026-11-18T15:00:00Z';
  ctx.ensureDurationStudyPlan(restartDay);
  assert.equal(state.reschedule.effectiveFrom,restartDay);
  const moved=first.studySlots.find(slot=>slot.date===restartDay);
  assert.equal(moved.start,600);
});
