'use strict';
const $ = id => document.getElementById(id);
const box = $('content');
const titles = ['需求分析','系统设计','项目代码','验收对比','需求追踪','协作记录'];
const names = ['需求 Agent','设计 Agent','编码 Agent','执行验收','项目交付'];
const icons = [
 'M5 4h14v17H5z M9 2h6v4H9z M9 11h6 M9 15h4',
 'M8 3h8v6H8z M12 9v4 M5 17v-4h14v4 M2 17h6v5H2z M16 17h6v5h-6z',
 'm7 7-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
 'M21 12a9 9 0 1 1-9-9h4 M8 11l4 4L22 4',
 'm3 7 9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M8 4l9 5'
];
const statuses = {running:'执行中',awaiting_confirmation:'待确认需求',awaiting_repair:'待复核失败项',
 needs_input:'待补充需求',failed:'执行异常',interrupted:'已中断',cancelled:'已取消',failed_validation:'验收未通过',approved:'验收通过'};
const exampleNames = {todo:'待办事项管理工具',library:'图书借阅管理工具',custom:'自定义项目'};
let config, state, busy=false, submitting=false, timer, tab=0, viewingHistory=false;
let review, edited, fileName, selectedVersion, diffView=false;
const versions = () => state?.iterations || [];
const spec = () => state?.confirmed_specification?.requirements ? state.confirmed_specification : state?.specification || {};
const result = v => v.passed_count + '/' + v.total;
const time = value => new Date(value).toLocaleString('zh-CN',{hour12:false});
function el(tag,text,css) {
 const n=document.createElement(tag);
 if(text!==undefined)n.textContent=text;
 if(css)n.className=css;
 return n;
}
function add(parent,...children){parent.append(...children);return parent}
function btn(text,click,css){const b=el('button',text,css);b.onclick=click;return b}
function tag(text,css=''){return el('span',text,'tag '+css)}
function muted(text){return el('p',text,'muted')}
function json(x){return el('pre',JSON.stringify(x,null,2))}
function details(title,...items){return add(el('details'),el('summary',title),...items)}
function row(...items){return add(el('div',undefined,'row'),...items)}
function item(i,title,desc){
 return add(el('div',undefined,'handoff'),el('span',String(i).padStart(2,'0'),'number'),
   add(el('div'),el('b',title),el('p',desc)));
}
function error(msg=''){$('error').hidden=!msg;$('error').textContent=msg;if(msg)$('error').scrollIntoView({block:'nearest'})}
async function api(path,data) {
 const r=await fetch('/api/'+path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{});
 const v=await r.json();
 if(!r.ok)throw Error(v.error || '请求未成功');
 return v;
}
function toggle(id,visible){$(id).hidden=!visible}
function reset(){
 review=null;edited=null;fileName=null;selectedVersion=null;diffView=false;tab=0;
}
function choose(){
 const k=$('example').value;
 $('task').readOnly=config.mode==='demo';
 $('task').value=config.examples[k] || '';
 hint(k);
}
function hint(k){
 const library=k==='library'||state?.example_id==='library';
 $('notice').textContent=config.mode==='demo'?
  (library?'离线复验历史模型初稿与人工修订版。原有 8 项业务验收，另加 12 项质量检查。':'离线使用预置的 Agent 响应，真实运行 Python 项目。初稿特意漏掉标题校验。')+
  ' 返工意见会记录并传递，离线模板不会根据文字自由改写代码。':
  '将调用 DeepSeek 并在本机执行生成代码。仅处理可信任务，执行环境不具备系统级隔离。';
}
function show(next){
 tab=next;
 for(const [i,b] of [...$('tabs').children].entries())b.classList.toggle('chosen',i===tab);
 box.replaceChildren();
 if(!state)return welcome(next);
 [requirements,design,code,validation,trace,log][next]();
}
function welcome(index){
 const texts=[
 ['需求 Agent','把描述拆成可核对的功能与验收用例。你确认后，后续阶段共用同一份规格。'],
 ['设计 Agent','接收已确认的需求，分配模块、接口与数据结构，并标出每个文件对应的需求。'],
 ['编码 Agent','根据规格和设计生成完整项目，验收失败时接收失败输入、实际输出和返工意见。'],
 ['验收执行器','独立用例在不同临时目录并行执行。同一用例的步骤按顺序重启 Python，检查数据是否保留。'],
 ['需求追踪','按需求编号关联设计文件和验收用例。初稿和修订版会分别展示结果。'],
 ['协作记录','按时间查看角色之间的输入、输出和工作流事件。']
 ];
 if(index===0){
  box.append(row(el('h2','三个 Agent 如何协作'),tag('等待启动')));
  texts.slice(0,3).forEach(([t,p],i)=>box.append(item(i+1,t,p)));
 }else box.append(el('h2',texts[index][0]),el('p',texts[index][1]),muted('开始开发后，这里会显示对应的运行产物。'));
}
function stageIndex(){
 return ({requirements:0,design:1,coding:2,repair:2,validation:3,done:state?.status==='approved'?4:3})[state?.current_step]??0;
}
function graph(){
 const current=stageIndex(), approved=state?.status==='approved';
 const complete=[!!state?.confirmed_at,!!state?.design?.files,!!Object.keys(state?.files||{}).length,approved,approved];
 const last=versions().at(-1)?.validation;
 const reviewOn=state?!!state.enable_review:$('reviewer').checked;
 const reviewData=last?.code_review;
 const gateSummary=last?result(last)+(reviewData?' · 审查'+(reviewData.passed?'通过':reviewData.blocking_count+'高危'):' 通过'):(reviewOn?'验收∥审查':'等待验收');
 const summaries=[(spec().requirements||[]).length+' 项需求',(state?.design?.files||[]).length+' 个文件',
   '第 '+(1+(state?.repair_count||0))+' 版',gateSummary,'可下载'];
 const pending=['整理规格','规划模块','生成代码',reviewOn?'验收 ∥ 审查':'并行测试','打包导出'];
 const stageNames=[...names];
 if(reviewOn)stageNames[3]='验收 ∥ 代码审查';
 $('nodes').replaceChildren();
 stageNames.forEach((name,i)=>{
  let css=complete[i]?'done':'',label=complete[i]?summaries[i]:pending[i];
  if(state&&i===current&&!approved){
   css=state.status==='running'?'active':'blocked';
   label=state.status==='awaiting_confirmation'?'待确认':state.status==='awaiting_repair'||state.status==='failed_validation'?summaries[3]:statuses[state.status]||'';
  }
  const b=btn('',()=>{if(i===4&&approved){$('download').click();return}show(i===4?4:i)},'stage '+css);
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  const path=document.createElementNS(svg.namespaceURI,'path');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');
  svg.setAttribute('stroke-width','1.7');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('stroke-linecap','round');
  path.setAttribute('d',icons[i]);svg.append(path);
  $('nodes').append(add(b,svg,el('span',name),el('small',label)));
 });
 $('loopText').textContent=state?'返工 '+(state.repair_count||0)+' 次':'失败后返工';
}
function render(){
 const status=state?.status;
 const loading=busy||submitting;
 $('title').textContent=spec().project_name||'开发工作台';
 $('sub').textContent=state?(viewingHistory?'历史任务 · ':'')+time(state.created_at)+' · '+(state.mode==='demo'?'离线演示':state.mode==='deepseek'?'DeepSeek':state.mode):
 '从需求确认到项目交付，跟踪每次协作与验收。';
 $('id').textContent=state?.run_id?.slice(0,8)||'';
 $('status').textContent=statuses[status]||'等待开始';
 $('status').className=status==='approved'?'good':status==='running'?'live':!status?'':status.startsWith('failed')?'bad':'wait';
 for(const id of ['new','history','start','retry','example','policy','repairs','reviewer'])$(id).disabled=loading;
 toggle('example',!state);toggle('exampleLabel',!state);toggle('start',!state);toggle('switches',!state);
 $('task').readOnly=!!state||config.mode==='demo'||loading;
 if(state&&$('task').value!==state.task)$('task').value=state.task;
 const reviewOn=state?!!state.enable_review:$('reviewer').checked;
 const maxRepairs=state?.max_repairs??Number($('repairs').value);
 $('budget').textContent=((state?.repair_policy||$('policy').value)==='manual'?'人工复核':'自动返工')+
  ' · 最多返工 '+maxRepairs+' 次'+(reviewOn?' · 并行代码审查':'');
 hint(state?state.example_id:$('example').value);
 toggle('cancel',busy&&status==='running'&&!viewingHistory);
 toggle('retry',!loading&&['interrupted','failed','cancelled'].includes(status)&&state.mode===config.mode);
 toggle('report',!!state&&!loading);toggle('download',!!state&&!loading&&!!Object.keys(state.files||{}).length);
 $('report').href='/api/report/'+state?.run_id;
 $('download').href='/api/download/'+state?.run_id;
 $('download').textContent=status==='approved'?'下载项目 ↓':'下载未通过版 ↓';
 graph();show(tab);
}
async function poll(){
 try{
  const r=await api('status');
  busy=r.busy;
  if(!viewingHistory){
   const changed=state?.run_id!==r.state?.run_id||state?.status!==r.state?.status||state?.current_step!==r.state?.current_step;
   state=r.state;
   if(changed)tab=state?.status==='approved'?3:stageIndex();
   if(state?.status==='awaiting_repair'&&!review)review={revision:versions().at(-1).revision,
    case_ids:versions().at(-1).validation.cases.filter(c=>!c.passed).map(c=>c.id),note:''};
   render();
   error();
   if(r.error||state?.error)error(r.error||state.error);
  }
  if(busy)timer=setTimeout(poll,320);
 }catch(e){error('连接中断，正在重试。'+e.message);timer=setTimeout(poll,1800)}
}
async function submit(data,start=false){
 if(submitting)return;
 clearTimeout(timer);submitting=true;error();render();
 try{
  await api(start?'run':'actions/'+state.run_id,data);
  viewingHistory=false;
  if(start){reset();state=null;}
  else{review=null;edited=null;selectedVersion=null;diffView=false;}
 }catch(e){error(e.message);submitting=false;render();if(busy)timer=setTimeout(poll,300);return}
 submitting=false;
 await poll();
}
function requirements(){
 const s=spec(), editable=state.status==='awaiting_confirmation'&&!busy&&state.mode===config.mode;
 if(state.status==='needs_input'){
  if(state.mode!==config.mode){box.append(muted('请切换到任务原有的模型模式继续。'));return}
  const a=el('textarea');a.placeholder='写下你的补充说明';
  box.append(el('h2','补充需求'),...s.questions.map(q=>el('p',q)),a,btn('补充并继续',()=>submit({action:'clarify',answer:a.value}),'primary'));return;
 }
 if(!s.requirements){box.append(muted(state.error||'等待需求 Agent 完成分析。'));return}
 const heading=row(el('h2',editable?'确认需求与验收条件':'需求规格'),tag(s.requirements.length+' 项需求 · '+s.acceptance.length+' 项验收'));
 if(editable)heading.append(btn('确认并继续开发 →',()=>{
  try{submit({action:'confirm',specification:edited===null?s:JSON.parse(edited)})}
  catch(e){error('规格 JSON 格式无效，'+e.message)}
 },'primary'));
 box.append(heading,el('p',s.summary));
 if(editable&&config.mode!=='demo'){
  const field=el('textarea',undefined,'editor');field.value=edited??JSON.stringify(s,null,2);
  field.oninput=()=>edited=field.value;
  box.append(details('编辑完整规格与用例（JSON）',field,muted('确认时会校验并使用这里的内容。')));
 }
 if(s.assumptions?.length)box.append(details('实现假设',...s.assumptions.map(t=>el('p',t))));
 s.requirements.forEach(r=>box.append(add(el('p'),tag(r.id),' '+r.description)));
 box.append(el('h3','验收条件'));
 for(const c of s.acceptance)box.append(details(c.id+' · '+c.description,json(c.steps)));
 if(state.requirement_history?.length)box.append(details('规格变更记录',json(state.requirement_history)));
}
function design(){
 const d=state.design;
 if(!d?.files){box.append(muted('确认规格后生成文件清单、接口和数据结构。'));return}
 box.append(el('h2','模块与接口'),el('p',d.summary));
 d.files.forEach(f=>box.append(add(el('p'),tag(f.path),' '+f.purpose)));
 box.append(el('h3','接口约定'),...d.interfaces.map(x=>el('p',x)),el('h3','数据结构'),el('p',d.data_model));
}
function chooseVersion(){
 const all=versions();
 const index=selectedVersion??all.length-1;
 const group=el('div',undefined,'choices');
 all.forEach((v,i)=>group.append(btn((i?'返工 '+i:'初稿')+' · '+result(v.validation),
  ()=>{selectedVersion=i;show(tab)},i===index?'chosen':'')));
 box.append(group);
 return all[index];
}
function code(){
 const v=chooseVersion(), files=v?.files||state.files||{};
 if(!Object.keys(files).length){box.append(muted(v?.validation?.error||'暂无可查看的代码。'));return}
 if(!Object.hasOwn(files,fileName))fileName=Object.keys(files)[0];
 const list=el('div',undefined,'choices');
 for(const f of Object.keys(files))list.append(btn(f,()=>{fileName=f;diffView=false;show(2)},!diffView&&f===fileName?'chosen':''));
 if(v?.revision)list.append(btn('与上一版对比',()=>{diffView=true;show(2)},diffView?'chosen':''));
 box.append(list);
 if(!diffView||!v?.revision){box.append(el('pre',files[fileName]));return}
 const target=el('div','正在读取差异…');box.append(target);
 api('diffs/'+state.run_id).then(r=>{
  target.replaceChildren();
  const changes=r.diffs[v.revision].changes;
  if(!changes.length)target.append(muted('与上个有效版本一致。'));
  for(const change of changes){
   const patch=el('pre');
   for(const line of change.diff.split('\n'))patch.append(el('span',line,line.startsWith('+')?'ins':line.startsWith('-')?'del':''));
   target.append(el('h3',change.file),patch);
  }
 }).catch(e=>target.textContent=e.message);
}
function reviewForm(v){
 const failed=v.validation.cases.filter(c=>!c.passed);
 if(!review)review={revision:v.revision,case_ids:failed.map(c=>c.id),note:''};
 const form=el('div',undefined,'review');
 form.append(el('h3','提交返工意见'),muted('勾选优先处理的失败项。未勾选的问题仍会传给编码 Agent，修改后全量复验。'));
 for(const c of failed){
  const input=el('input');input.type='checkbox';input.checked=review.case_ids.includes(c.id);
  input.onchange=()=>{review.case_ids=review.case_ids.filter(id=>id!==c.id);if(input.checked)review.case_ids.push(c.id)};
  const text=add(el('span'),c.id+' · '+c.description);
  text.append(el('small',c.steps.at(-1)?.difference||'未通过','reason'));
  form.append(add(el('label',undefined,'check'),input,text));
 }
 const field=el('textarea');field.maxLength=1200;field.placeholder='补充返工意见（可选）';field.value=review.note;
 field.oninput=()=>review.note=field.value;
 form.append(field,btn('交回编码 Agent →',()=>submit({action:'repair',review}),'primary'));
 box.append(form);
}
function validation(){
 const v=chooseVersion();
 if(busy&&state.current_step==='validation'){
  const live=state.events.at(-1);box.append(muted('正在验收第 '+(versions().length+1)+' 版 · '+live.message));
 }
 if(!v){if(!busy)box.append(muted('代码生成后会自动启动验收。'));return}
 const report=v.validation, old=versions()[v.revision-1]?.validation;
 const heading=row(el('h2',(old?result(old)+' → ':'')+result(report)+' 通过'),
  tag(report.passed?'全部通过':'未通过',report.passed?'good':'bad'));
 if(v.revision&&v.files&&Object.keys(v.files).length)heading.append(btn('查看代码差异',()=>{diffView=true;show(2)}));
 box.append(heading,muted(v.summary));
 if(report.error)box.append(el('p',report.error,'bad'));
 for(const src of report.source_checks||[])if(!src.passed)box.append(el('pre',src.file+'\n'+src.errors.join('\n')));
 const comments=(state.reviews||[]).filter(r=>r.revision===v.revision||r.revision===v.revision-1);
 for(const r of comments)box.append(muted('第 '+(r.revision+1)+' 版返工意见 · '+r.case_ids.join('、')+' '+(r.note||'优先处理所选问题')));
 if(v===versions().at(-1)&&state.status==='awaiting_repair'&&!busy&&config.mode===state.mode)reviewForm(v);
 if(report.code_review){
  const cr=report.code_review;
  box.append(row(
   el('h3','并行代码审查（'+cr.engine+'）'),
   tag(cr.passed?'审查通过':'高风险阻断 · '+cr.blocking_count+' 项',cr.passed?'good':'bad')
  ));
  box.append(muted('检查 '+cr.files_checked.length+' 个 Python 文件，共检出 '+cr.total_issues+' 项 · '+(cr.duration_ms??0)+' ms（引文均已核对源码行号）'));
  for(const issue of cr.issues||[]){
   const sevCss=issue.severity==='高'?'bad':issue.severity==='中'?'wait':'';
   const d=el('details');
   d.append(add(el('summary'),tag(issue.severity+'风险',sevCss),issue.rule+' · '+issue.title+' ',el('small',issue.path+':'+issue.line)));
   d.append(el('pre',issue.path+':'+issue.line+'\n'+issue.quote),el('p',issue.impact),muted('建议：'+issue.suggestion));
   box.append(d);
  }
 }
 const fixed = report.cases.filter(c=>c.source==='benchmark');
 const base = report.cases.filter(c=>c.source!=='benchmark');
 const count=cases=>cases.filter(c=>c.passed).length+'/'+cases.length;
 if(report.cases.length)box.append(el('h3','规格验收 '+count(base)+(fixed.length?'　补充检查 '+count(fixed):'')));
 const rank = c=> !c.passed?0:old?.cases.find(x=>x.id===c.id)?.passed===false?1:2;
 for(const c of [...report.cases].sort((a,b)=>rank(a)-rank(b))){
  const prev=old?.cases.find(x=>x.id===c.id);
  const label=c.passed?(prev&&!prev.passed?'复验通过':'通过'):(prev?.passed?'回归失败':'失败');
  const d=el('details');
  d.append(add(el('summary'),tag(label,c.passed?'good':'bad'),c.id+' · '+c.description));
  if(!c.passed) d.append(el('p',c.steps.at(-1)?.difference,'bad'));
  for(const step of c.steps){
   d.append(muted('步骤 '+step.number+' · '+(step.duration_ms??'—')+' ms'));
   const grid=el('div',undefined,'grid');
   for(const [t,x] of [['输入',step.input],['预期',step.expected],['实际',step.actual]])
    grid.append(add(el('div'),el('small',t),json(x)));
   d.append(grid);
   if(step.stderr||step.error)d.append(el('pre',step.stderr||step.error));
   if(step.file_checks)d.append(details('核对数据文件前后内容',json(step.file_checks)));
  }
  if(prev&&!prev.passed)d.append(details('上版失败证据',json(prev.steps.at(-1))));
  box.append(d);
 }
 if(report.files_sha256)box.append(details('版本与验收集校验值',muted('代码 SHA256 '+report.files_sha256),muted('验收集 SHA256 '+(report.suite_sha256||'未记录'))));
}
function trace(){
 const s=spec();
 if(!s.requirements){box.append(muted('需求生成后可查看关联文件和验收情况。'));return}
 const table=el('table'),suite=state.suite?.length?state.suite:s.acceptance;
 const headers=['编号','需求','设计文件','验收项',...versions().map((_,i)=>i?'返工 '+i:'初稿')];
 table.append(add(el('tr'),...headers.map(t=>el('th',t))));
 for(const r of s.requirements){
  const related=x=>x.requirement_ids?.includes(r.id);
  const files=(state.design.files||[]).filter(related).map(f=>f.path);
  const ids=suite.filter(related).map(c=>c.id);
  const tr=add(el('tr'),...[r.id,r.description,files.join(' · ')||'待设计',ids.join(' · ')].map(t=>el('td',t)));
  for(const v of versions()){
   const checks=v.validation.cases.filter(c=>ids.includes(c.id));
   const passed=checks.filter(c=>c.passed).length;
   const label=checks.length===ids.length?passed+'/'+ids.length:'未完整执行';
   tr.append(add(el('td'),tag(label,passed===ids.length&&ids.length?'good':checks.length?'bad':'')));
  }
  table.append(tr);
 }
 box.append(el('h2','需求追踪矩阵'),muted('按需求编号核对关联文件与用例。关联仅表示设计覆盖，不保证所有行为正确。'),add(el('div',undefined,'trace'),table));
}
function log(){
 box.append(el('h2','角色交接'));
 if(!state.messages.length)box.append(muted('尚未交接。'));
 state.messages.forEach((m,i)=>box.append(item(i+1,m.sender+' → '+m.receiver,m.summary)));
 box.append(el('h3','运行事件'));
 for(const e of [...state.events].reverse())box.append(add(el('p'),tag('#'+e.sequence),' '+e.agent+' · '+e.message+' ',el('small',e.duration_ms!==undefined?e.duration_ms+' ms':time(e.time))));
 if(state.planning)box.append(details('前置校验与纠正记录',json(state.planning)));
}
$('close').onclick=()=>$('drawer').close();
$('history').onclick=async()=>{
 try{
  const {runs}=await api('runs');
  $('records').replaceChildren();
  if(!runs.length)$('records').append(muted('还没有运行记录。'));
  for(const r of runs){
   const b=btn(r.task.slice(0,32)+(r.task.length>32?'…':''),async()=>{
    try{
     const data=await api('runs/'+r.run_id);
     reset();state=data.state;viewingHistory=true;tab=state.status==='approved'?3:stageIndex();
     $('drawer').close();error(state.error);render();
    }catch(e){$('drawer').close();error(e.message)}
   });
   b.append(el('small',time(r.created_at)+' · '+r.mode+' · '+(statuses[r.status]||r.status)));
   $('records').append(b);
  }
  $('drawer').showModal();
 }catch(e){error(e.message)}
};
$('new').onclick=()=>{error();state=null;viewingHistory=false;reset();choose();render();$('example').focus()};
$('example').onchange=choose;
$('policy').onchange=$('repairs').onchange=$('reviewer').onchange=()=>render();
$('start').onclick=()=>{
 const task=$('task').value.trim();
 const example_id=Object.keys(config.examples).find(key=>config.examples[key]===task)??null;
 submit({
  task,
  example_id,
  repair_policy:$('policy').value,
  max_repairs:Number($('repairs').value),
  enable_review:$('reviewer').checked,
 },true);
};
$('cancel').onclick=()=>submit({action:'cancel'});
$('retry').onclick=()=>submit({action:'retry'});
async function init(){
 config=await api('health');
 $('mode').textContent=config.mode==='demo'?'离线演示':'DeepSeek';
 $('repairs').value=String(config.max_repairs??2);
 const keys=Object.keys(config.examples);
 if(config.mode!=='demo')keys.push('custom');
 for(const k of keys)$('example').append(new Option(exampleNames[k],k));
 titles.forEach((title,i)=>$('tabs').append(btn(title,()=>show(i))));
 choose();await poll();
}
init().catch(e=>error(e.message));
