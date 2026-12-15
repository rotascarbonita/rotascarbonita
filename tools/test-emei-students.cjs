// Playwright, sem rede. O argumento opcional aponta para o script publicado antes da correção.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync(process.argv[2]||'script.js','utf8')
  .replace('void initializeRotas();','startRotasInterface();');
function mock({nome,allowed}){
  const routes=['r1','r2'].map(id=>({id,nome:'Rota '+id,escolaIds:['outra'],ativo:true}));
  const students=routes.map(r=>({id:r.id,nome:'Aluno '+r.id,rotaId:r.id,escolaId:'outra',turnos:['MANHA'],ativo:true}));
  const linked=[{id:'v',nome:'Vinculado',escolaId:'e',ordem:1,turnos:['TARDE']}];
  const pending=[{id:'emei-pendente-2',nome:'Pendente',pendente:true,ordem:2,turnos:['TARDE']}];
  window.requests=[];
  window.rotasBackend={hasSession:()=>true,api:async(action,p)=>{
    requests.push([action,p]);
    if(action==='snapshot')return {year:p.year||'2026',years:['2026','2025'],day:p.day,
      user:{perfil:'monitor',nome},routes,students,schools:[{id:'e',nome:'EMEI'},{id:'outra',nome:'Outra escola'}]};
    if(action==='emei:available')return {available:allowed};
    if(action==='emei:snapshot'&&allowed)return {students:[...linked,...pending],calls:[]};
    if(action==='emei:manage'&&allowed){
      if(p.action==='list')return {vinculados:linked,pendentes:pending,candidatos:[{id:'c',nome:'Candidato'},{id:'d',nome:'Adicional'}].filter(c=>!linked.some(s=>s.id===c.id))};
      const student=[...linked,...pending].find(s=>s.ordem===p.payload?.ordem);
      if(p.action==='studentGet'&&student)return {...student};
      if(p.action==='studentSave'&&student){student.nome=p.payload.item.nome;return {};}
      if(p.action==='add'&&p.payload.studentId==='d'){
        linked.push({id:'d',nome:'Adicional',ordem:3,escolaId:'e',turnos:['TARDE']});return {};
      }
      if(p.action==='remove'&&p.payload.studentId==='d'){linked.pop();return {};}
      if(p.action==='link'&&p.payload.ordem===2&&p.payload.studentId==='c'){
        pending.pop();linked.push({id:'c',nome:'Candidato',ordem:2,escolaId:'e',turnos:['TARDE']});
        return {};
      }
    }
    if(action==='updates')return {changed:false};
    throw Error('RPC inesperada '+action);
  }};
}
async function run(browser,nome,allowed){
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(3500);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.addInitScript(mock,{nome,allowed});
  await page.route('**/*',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/')return route.fulfill({path:'index.html'});
    if(path==='/script.js')return route.fulfill({body:source,contentType:'application/javascript; charset=utf-8'});
    if(['/styles.css','/assets/monitor-dock.css'].includes(path))return route.fulfill({path:path.slice(1)});
    return route.fulfill({body:'',contentType:'application/javascript'});
  });
  await page.goto('http://rotas.test/');
  await page.locator('[data-act="nav"][data-view="students"]:visible').first().click();
  const routes=page.locator('#filterRoute'), school=page.locator('#filterSchool');
  const option=routes.locator('option[value="emei-tarde"]');
  const cards=page.locator('#studentResults .student-card');
  assert.equal(await option.count(),Number(allowed));
  for(const id of ['r1','r2']){
    await routes.selectOption(id);
    assert.deepEqual(await cards.evaluateAll(nodes=>nodes.map(n=>n.dataset.studentId)),[id]);
  }
  await school.selectOption('e');
  if(process.argv[2]){
    console.log('Publicado, EMEI selecionada, opções EMEI-Tarde:',await option.count());
    await page.close();return;
  }
  assert.equal(await option.count(),Number(allowed));
  if(allowed){
    await routes.selectOption('emei-tarde');
    await page.locator('#emeiStudent').waitFor();
    assert.equal(await cards.count(),2);
    assert.equal(await cards.locator('[data-act="emeiEdit"]').count(),2);
    await page.selectOption('#filterShift','MANHA');
    assert.equal(await cards.count(),0);
    await page.selectOption('#filterShift','TARDE');
    assert.equal(await cards.count(),2);
    for(const id of ['v','emei-pendente-2']){
      const card=page.locator('[data-student-id="'+id+'"]');
      await card.locator('[data-act="emeiEdit"]').click();
      await page.fill('#modalForm [name="nome"]','Editado '+id);
      await page.locator('#modalForm').evaluate(form=>form.requestSubmit());
      await card.filter({hasText:'Editado '+id}).waitFor();
    }
    await page.selectOption('#emeiPending','2');
    await page.selectOption('#emeiStudent','c');
    await page.click('[data-act="emeiLink"]');
    await cards.filter({hasText:'Candidato'}).waitFor();
    assert.equal(await page.locator('#emeiPending option').count(),1);
    assert.equal(await page.locator('[data-act="emeiRemove"]').count(),2);
    await page.selectOption('#emeiStudent','d');
    await page.click('[data-act="emeiAdd"]');
    await cards.filter({hasText:'Adicional'}).waitFor();
    page.once('dialog',dialog=>dialog.accept());
    await page.click('[data-act="emeiRemove"][data-id="d"]');
    await cards.filter({hasText:'Adicional'}).waitFor({state:'detached'});
    assert.equal(await cards.count(),2);
    await page.click('[data-act="resetFilters"]');
    assert.equal(await page.locator('#emeiStudent').count(),0);
    await school.selectOption('outra');
    assert.equal(await option.count(),0);
    await page.selectOption('#yearSelect','2025');
    await page.waitForFunction(()=>document.querySelector('#filterSchool')?.value==='');
    assert.equal(await option.count(),0);
  }else{
    assert.equal(await page.locator('#emeiStudent').count(),0);
    assert.equal(await page.evaluate(()=>requests.some(([a])=>['emei:snapshot','emei:manage'].includes(a))),false);
  }
  assert.deepEqual(errors,[]);
  console.log(nome,'OK');
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH||undefined});
  try{
    for(const nome of ['Carla','Elenice','Letícia','Sem autorização']) {
      await run(browser,nome,nome!=='Sem autorização');
      if(process.argv[2])break;
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
