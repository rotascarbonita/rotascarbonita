// Teste local da interface com respostas simuladas. Não acessa o Supabase.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('node:fs').readFileSync(require.resolve('../script.js'), 'utf8');
const noop = () => {};
const element = {addEventListener:noop, querySelector:()=>null, style:{}};
const env = {
  document:{...element, getElementById:()=>element, querySelector:()=>null, body:element},
  window:{...element, matchMedia:()=>element, rotasBackend:{hasSession:()=>false}},
  MutationObserver:class {observe(){}}, ResizeObserver:class {observe(){}},
  setInterval:noop, setTimeout:noop, requestAnimationFrame:noop, navigator:{},
  assert, noop, console
};
const code = src.slice(src.indexOf('const STORE=',src.indexOf('function startRotasInterface')),src.indexOf('if(S.token)load();else render();'));
vm.runInNewContext(code + `
(async()=>{
  todayLocal=()=> '2026-12-15';
  updateScanner=warn=noop;
  const roster={students:[{id:'v',nome:'Vinculado',escolaId:'e'},
    {id:'emei-pendente-1',nome:'Pendente',pendente:true,turnos:['TARDE']},
    {id:'emei-pendente-2',nome:'Manhã',pendente:true,turnos:['MANHA']},
    {id:'emei-pendente-3',nome:'Sem turno',pendente:true},
    {id:'emei-pendente-5',nome:'Outra escola',pendente:true,escolaId:'outra',turnos:['TARDE']},
    {id:'emei-pendente-4',nome:'Ano anterior',pendente:true,ano:2025,turnos:['TARDE']}],calls:[]};
  const regular={id:'r',nome:'Regular',ativo:true};
  let allowed=true, sent;
  api=mutate=async(action,payload)=>{
    sent={action,payload};
    if(action==='emei:available')return {available:allowed};
    if(action==='emei:snapshot')return roster;
    if(action==='emei:manage')return {pendentes:[{ordem:1,nome:'Pendente'}]};
    return {};
  };
  const refresh=()=>refreshEmei(S.data,()=>true);
  for(const nome of ['Carla','Elenice','Letícia']){
    clearEmei();
    S.year='2026'; S.day=todayLocal(); S.view='dashboard';
    S.data={year:S.year,day:S.day,user:{nome,perfil:'monitor'},routes:[regular],schools:[{id:'e',nome:'EMEI'}]};
    await refresh();
    assert.match(monitorDashboard(),/EMEI — Tarde/);
    S.route=EMEI;
    await loadEmei();
    assert.match(monitorDashboard(),/class="monitor-shift">(?:Turno: )?Tarde/);
    assert.equal(S.route,EMEI);
    S.view='attendance';
    const html=attendanceScreen();
    assert.equal(html.match(/id="emeiStudent"/g).length,1);
    assert.equal(S.emei.students.length,2);
    assert.match(html,/Vinculado/);
    assert.match(html,/Cadastro pendente/);
    S.view='students';
    S.filters.route=EMEI;
    S.filters.shift='TARDE';
    assert.equal(filteredStudents().length,2);
    S.filters.school='e';
    assert.equal(filteredStudents().length,2);
    S.data.schools.push({id:'e2',nome:'EMEI 2'});
    assert.equal(filteredStudents().length,1);
    S.data.schools.pop();
    S.filters.school='';
    S.filters.shift='MANHA';
    assert.equal(filteredStudents().length,0);
    await registerCall({studentId:'emei-pendente-1',status:'PRESENTE'});
    assert.equal(sent.action,'emei:attendance');
    assert.equal(sent.payload.turno,'TARDE');
    S.modal={routeId:EMEI,day:S.day,direction:'IDA'};
    await saveScan(S.modal,'TC:teste');
    assert.equal(sent.action,'emei:attendance');
    assert.equal(sent.payload.qr,'TC:teste');
    assert.equal(sent.payload.routeId,undefined);
    S.modal=null;
    allowed=false;
    await refresh();
    assert.doesNotMatch(monitorDashboard(),/EMEI/);
    assert.equal(S.emei,null);
    assert.equal(S.route,'r');
    await registerCall({studentId:'v'});
    assert.equal(sent.action,'attendance');
    assert.equal(sent.payload.routeId,'r');
    allowed=true;
    S.year=S.data.year='2025';
    await refresh();
    assert.equal(boardingRoutes().length,1);
    S.year=S.data.year='2026';
    S.data.routes=[];
    await refresh();
    assert.match(monitorDashboard(),/EMEI — Tarde/);
    assert.equal(S.emei.students.length,2);
    S.data.user.perfil='escola';
    await refresh();
    assert.equal(boardingRoutes().length,0);
    console.log(nome,'OK');
  }
})()`,env).catch(error=>{console.error(error);process.exitCode=1});
