/*
 * ROTAS CARBONITA — versão para publicação estática.
 * Edite a configuração abaixo usando os mesmos valores do config.js anterior.
 * Use apenas a Project URL e a chave PÚBLICA publishable/anon do Supabase.
 * O banco, as permissões e a Edge Function permanecem no Supabase.
 */
const ROTAS_CONFIG = Object.freeze({
  supabaseUrl: "https://nopuzcrkrserlppxhcop.supabase.co",
  supabasePublishableKey: "sb_publishable_D2p0OxJxt9UhT4E1WLYWpg_vbCHqdEr",
  routeMapSync: true
});

(function () {
'use strict';

// ============================================================================
// 1. CONEXÃO, AUTENTICAÇÃO E OPERAÇÕES DO SUPABASE
// ============================================================================
function createClient(...args) {
  if(typeof window.RotasSupabase?.createClient!=='function'){
    throw Error('Não foi possível carregar a conexão do sistema. Verifique a internet e tente novamente.');
  }
  return window.RotasSupabase.createClient(...args);
}

function loginEmail(email) {
  const value = String(email || '').trim().toLowerCase();
  if (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) || /@acesso\.rotas\.invalid$/.test(value)) {
    throw Error('Informe seu e-mail válido cadastrado para acessar o sistema.');
  }
  return value;
}

async function createBackend(url, publicKey, mapSync = false) {
  const archiveRpcs=new Map([
    ['archiveStudent','rotas_archive_student'],
    ['listArchivedStudents','rotas_list_archived_students'],
    ['restoreStudent','rotas_restore_student']
  ]);
  const client = createClient(url, publicKey, {
    auth: { storage: window.sessionStorage, storageKey: 'rotas_auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });
  let { data: { session } } = await client.auth.getSession();
  const emailSession = candidate => {
    try { return Boolean(candidate && loginEmail(candidate.user?.email)); } catch { return false; }
  };
  if (session && !emailSession(session)) {
    await client.auth.signOut({ scope: 'local' });
    session = null;
  }
  let channel, channelEpoch, sessionEpoch = 0;
  let channelQueue = Promise.resolve();
  const emit = name => window.dispatchEvent(new Event(name));
  const errorMessage = error => {
    if (/Invalid login credentials/i.test(error?.message || '')) return 'E-mail ou senha incorretos.';
    if (/Email not confirmed/i.test(error?.message || '')) return 'Seu e-mail ainda não foi confirmado no Supabase. Confirme o cadastro para entrar.';
    if (/Failed to fetch|fetch failed|NetworkError/i.test(error?.message || '')) return 'Sem conexão com o sistema. Confira a internet e tente novamente.';
    if (/JWT expired|refresh token|not authenticated/i.test(error?.message || '')) return 'Sessão expirada. Entre novamente.';
    return error?.message || 'Não foi possível concluir. Tente novamente.';
  };
  async function rpc(action, payload = {}, signal) {
    const timeout = AbortSignal.timeout(action === 'importStudents' ? 45000 : 20000);
    const requestSignal = signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : timeout;
    const archiveRpc = archiveRpcs.get(action); if(action.startsWith('emei:')){const n=action.slice(5),q=n==='manage'?'rotas_emei_tarde_gestao':'rotas_emei_tarde';const {data,error}=await client.rpc(q,n==='manage'?{action:payload.action,payload:payload.payload||{}}:{action:n,payload}).abortSignal(requestSignal);if(error)throw Error(errorMessage(error));return data;}
    const request = archiveRpc
      ? client.rpc(archiveRpc, { payload })
      : client.rpc('rotas_api', { action, payload });
    const { data, error } = await request.abortSignal(requestSignal);
    if (error) throw Object.assign(Error(errorMessage(error)), { code: error.code });
    return data;
  }
  async function syncChannel() {
    if (channel && session && channelEpoch === sessionEpoch) return;
    if (channel) {
      const previous = channel;
      channel = undefined;
      await client.removeChannel(previous);
    }
    // The SDK closes the transport asynchronously when its last channel is removed.
    while (session && client.realtime?.isDisconnecting()) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const owner = session?.user?.id;
    if (!owner) return;
    const epoch = sessionEpoch;
    const next = client.channel('rotas-sync');
    channel = next;
    channelEpoch = epoch;
    const isCurrent = () => channel === next && sessionEpoch === epoch;
    let needsCatchUp = false;
    next.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'sync_state' }, () => {
      if (isCurrent()) emit('rotas:changed');
    });
    let lastMapRevision;
    if (mapSync) next.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'map_sync_state' }, event => {
      const revision = event.new?.revision;
      if (!isCurrent() || revision == null || revision === lastMapRevision) return;
      lastMapRevision = revision;
      emit('rotas:map-changed');
    });
    next.subscribe(status => {
      if (!isCurrent()) return;
      if (status !== 'SUBSCRIBED') { needsCatchUp = true; return; }
      if (needsCatchUp) emit('rotas:changed');
      if (mapSync) emit('rotas:map-changed');
      needsCatchUp = true;
    });
  }
  function watch() {
    channelQueue = channelQueue.catch(() => {}).then(syncChannel);
    return channelQueue;
  }
  client.auth.onAuthStateChange((event, nextSession) => {
    if (event === 'SIGNED_OUT' || session?.user?.id !== nextSession?.user?.id) sessionEpoch++;
    if (nextSession && !emailSession(nextSession)) {
      sessionEpoch++;
      session = null;
      setTimeout(() => {
        void watch().catch(() => {});
        void client.auth.signOut({ scope: 'local' }).catch(() => {});
      }, 0);
      emit('rotas:signed-out');
      return;
    }
    session = nextSession;
    if (event === 'SIGNED_OUT') emit('rotas:signed-out');
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') setTimeout(() => watch().catch(() => {}), 0);
  });
  async function manageUser(item) {
    const { data, error } = await client.rpc('rotas_manage_email_user', { item: { ...item, email: loginEmail(item.email) } }).abortSignal(AbortSignal.timeout(20000));
    if (error) {
      throw Error(errorMessage(error));
    }
    if (data?.error) throw Error(data.error);
    return data;
  }
  async function api(action, data = {}, signal) {
    if (action === 'login') {
      const { data: signedIn, error } = await client.auth.signInWithPassword({ email: loginEmail(data.email), password: data.password });
      if (error) throw Error(errorMessage(error));
      if (!emailSession(signedIn.session)) {
        await client.auth.signOut({ scope: 'local' });
        throw Error('Entre com seu e-mail cadastrado. O acesso por usuário antigo foi encerrado.');
      }
      try { const user = await rpc('me'); await watch(); return { user }; }
      catch (error) {
        await client.auth.signOut({ scope: 'local' });
        if (/Sessão inválida|usuário inativo/i.test(error.message || '')) {
          throw Error('E-mail e senha confirmados. A Secretaria precisa vincular este e-mail a um perfil ativo de Secretaria, Escola ou Monitor.');
        }
        throw error;
      }
    }
    if (action === 'logout') {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw Error(errorMessage(error));
      await watch();
      return { success: true };
    }
    if (action === 'changePassword') {
      if (!data.current || !data.next || data.next.length < 12) throw Error('Informe a senha atual e uma nova senha de pelo menos 12 caracteres.');
      if (data.current === data.next) throw Error('A nova senha deve ser diferente da senha atual.');
      if (!emailSession(session)) throw Error('Sessão expirada. Entre novamente com seu e-mail.');
      const email = loginEmail(session.user.email);
      const checked = await client.auth.signInWithPassword({ email, password: data.current });
      if (checked.error) throw Error('Senha atual incorreta.');
      const updated = await client.auth.updateUser({ password: data.next });
      if (updated.error) throw Error(errorMessage(updated.error));
      return rpc('completePasswordChange');
    }
    if (action === 'createUser') return manageUser(data.item);
    if (action === 'setupMonitors') {
      const plan = await rpc('monitorSetupPreview', { year: data.year });
      let created = 0;
      for (const group of plan.groups) {
        for (const monitor of group.monitors.filter(m => !m.exists)) {
          await manageUser({ nome: monitor.nome, email: monitor.email, perfil: 'monitor' });
          created++;
        }
      }
      const result = await rpc(action, { year: data.year, routeIds: data.routeIds, schoolIds: data.schoolIds });
      result.counts.usersCreated = created;
      return result;
    }
    return rpc(action, data, signal);
  }
  async function mapApi(action, payload, signal) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 15000);
    try {
      const conditional = mapSync && action === 'read';
      const { data, error, status } = await client.rpc(conditional ? 'rotas_map_read_v2' : 'rotas_map',
        conditional ? { payload } : { action, payload }).abortSignal(controller.signal);
      if (error) {
        if (error.code === 'PGRST202') throw Error('O armazenamento de percursos ainda não está disponível.');
        throw Object.assign(Error(errorMessage(error)), { code: error.code, status });
      }
      return data;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  await watch();
  return { api, mapApi, hasSession: () => Boolean(session) };
}


// ============================================================================
// 2. RECURSOS LOCAIS CARREGADOS POR FLUXO
// ============================================================================
const assetsBase=new URL('./assets/',document.currentScript.src);
const rotasAssets={
  QRCodeVendor:['qr-generator.js?v=1',()=>typeof window.makeQrSvg==='function'],
  QRReader:['qr-reader.js?v=1',()=>typeof window.jsQR==='function'],
  ImportXlsx:['xlsx-reader.js?v=1',()=>typeof window.readStudentWorkbook==='function'],
  MonitorDock:['monitor-dock.js?v=5']
};
const pendingAssets=new Map();
window.loadRotasAsset=name=>{
  const asset=rotasAssets[name];
  if(!asset)return Promise.reject(Error('Recurso indisponível.'));
  if(asset[1]?.())return Promise.resolve();
  if(pendingAssets.has(name))return pendingAssets.get(name);
  const task=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    const fail=()=>{
      script.remove();
      reject(Error('Não foi possível carregar este recurso. Verifique a conexão e tente novamente.'));
    };
    script.src=new URL(asset[0],assetsBase);
    script.onload=()=>asset[1]&&!asset[1]()?fail():resolve();
    script.onerror=fail;
    document.head.append(script);
  }).catch(error=>{pendingAssets.delete(name);throw error;});
  pendingAssets.set(name,task);
  return task;
};

let badgeDocumentLoad, badgeDocumentAttempt=0;
function loadBadgeDocument(){
  if(!badgeDocumentLoad){
    const url=new URL('badge-document.mjs?v=1',assetsBase);
    if(badgeDocumentAttempt)url.searchParams.set('retry',String(badgeDocumentAttempt));
    badgeDocumentLoad=import(url.href).catch(()=>{
      badgeDocumentLoad=undefined;
      badgeDocumentAttempt++;
      throw Error('Não foi possível carregar o crachá. Verifique a conexão e tente novamente.');
    });
  }
  return badgeDocumentLoad;
}

// ============================================================================
// 3. INICIALIZAÇÃO
// ============================================================================
function setupLoginAppearance(contrastButton) {
  const home = contrastButton.parentElement;
  const root = document.documentElement;
  let meta = document.querySelector('meta[name="theme-color"]');
  function brandColor() {
    return getComputedStyle(root).getPropertyValue('--rc-brand').trim() || '#194b98';
  }
  function setThemeColor(color) {
    if (meta.content === color) return;
    const nextMeta = meta.cloneNode(false);
    nextMeta.content = color;
    meta.replaceWith(nextMeta);
    meta = nextMeta;
  }
  const monitorMobile = matchMedia('(max-width: 870px)');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  let preference;
  try { preference = localStorage.getItem('rc_theme'); } catch {}
  function sync() {
    const login = document.getElementById('loginForm');
    if (login) {
      login.elements.email.placeholder = monitorMobile.matches ? 'Digite seu e-mail' : 'voce@exemplo.com';
      login.elements.password.placeholder = monitorMobile.matches ? 'Digite sua senha' : 'Sua senha';
    }
    const group = (monitorMobile.matches && document.querySelector('#loginForm + .rc-appearance')) ||
      (monitorMobile.matches && document.querySelector('.monitor-shell .rc-brandbar .rc-appearance'));
    const shell = monitorMobile.matches && document.querySelector('.monitor-shell');
    if (!group && !shell) {
      if (contrastButton.parentElement !== home) home.append(contrastButton);
      const eye = document.querySelector('#loginForm .rc-eye[aria-pressed="true"]');
      if (eye) {
        eye.form.elements.password.type = 'password';
        eye.setAttribute('aria-pressed', 'false');
      }
      root.removeAttribute('data-rc-theme');
      setThemeColor(monitorMobile.matches && document.querySelector('#rotasStartup, .snapshot-startup, #loginForm')
        ? brandColor() : '#071d41');
      return;
    }
    if (!group) {
      if (contrastButton.parentElement !== home) home.append(contrastButton);
    } else if (contrastButton.parentElement !== group) {
      group.append(contrastButton);
    }
    const night = preference === 'dark' || (preference !== 'light' && dark.matches);
    root.dataset.rcTheme = night ? 'dark' : 'light';
    const themeButton = group?.querySelector('#themeToggle');
    themeButton?.setAttribute('aria-pressed', String(night));
    if (themeButton) themeButton.onclick = switchTheme;
    const lightTop = shell && ['students', 'reports', 'profile'].includes(shell.dataset.view)
      && !shell.querySelector('.scanner-body');
    setThemeColor(lightTop ? getComputedStyle(root).getPropertyValue('--rc-page').trim() : brandColor());
  }
  monitorMobile.addEventListener('change', sync);
  dark.addEventListener('change', sync);
  contrastButton.addEventListener('click', sync);
  function switchTheme() {
    preference = root.dataset.rcTheme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('rc_theme', preference); } catch {}
    sync();
  }
  return sync;
}
let syncLoginAppearance;

async function initializeRotas() {
  const toggle = document.getElementById('contrastToggle');
  let contrast = false;
  try { contrast = localStorage.getItem('rc_contrast') === 'high'; } catch {}
  function updateContrast() { document.documentElement.classList.toggle('high-contrast', contrast); toggle.setAttribute('aria-pressed', String(contrast)); }
  toggle.addEventListener('click', () => { contrast = !contrast; updateContrast(); try { localStorage.setItem('rc_contrast', contrast ? 'high' : 'normal'); } catch {} });
  updateContrast();
  syncLoginAppearance = setupLoginAppearance(toggle);
  document.getElementById('rotasStartupRetry').addEventListener('click', () => window.location.reload());
  const status = document.getElementById('rotasStartupStatus');
  const loadingTimer = setTimeout(() => { status.textContent = 'Carregando Rotas Carbonita…'; }, 300);
  try {
    const runtime = window.ROTAS_CONFIG || ROTAS_CONFIG;
    const url = String(runtime.supabaseUrl || '').trim();
    const key = String(runtime.supabasePublishableKey || '').trim();
    if (!url || !key || /SEU-PROJETO|SUA_CHAVE/.test(url + key)) throw Error('A conexão do sistema ainda precisa ser configurada pela administração.');
    window.rotasBackend = await createBackend(url, key, runtime.routeMapSync === true);
    startRotasInterface();
  } catch (error) {
    status.textContent = error.message || 'Não foi possível abrir o sistema. Tente novamente.';
    document.getElementById('rotasStartupRetry').hidden = false;
  } finally {
    clearTimeout(loadingTimer);
  }
}

// ============================================================================
// 4. INTERFACE: TELAS, CADASTROS, CHAMADAS, CRACHÁS, IMPORTAÇÃO E RELATÓRIOS
// ============================================================================
function startRotasInterface() {
/* Rotas Carbonita — interface web. Dados carregados somente após autenticação. */
(function(){'use strict';
const STORE={get:k=>{try{return sessionStorage.getItem(k)||''}catch(e){return ''}},set:(k,v)=>{try{sessionStorage.setItem(k,v)}catch(e){}},remove:k=>{try{sessionStorage.removeItem(k)}catch(e){}}};
const EMEI='emei-tarde', emeiRoute={id:EMEI,nome:'EMEI — Tarde',turno:'TARDE',ano:'2026',ativo:true};
const S={emeiAvailable:false,emei:null,emeiPending:[],token:window.rotasBackend.hasSession()?'authenticated':'',data:null,view:'',year:'',day:todayLocal(),sentido:'IDA',route:'',callSchool:'',callStop:'',filters:{search:'',school:'',route:'',stop:''},modal:null,busy:false,loading:false,loadingVisible:false,loadError:'',menu:false,checking:false};
const LABEL={profile:'Perfil',dashboard:'Visão geral',students:'Estudantes',schools:'Escolas',classes:'Turmas',routes:'Rotas',stops:'Pontos',routeMap:'Mapa de Rotas',attendance:'Chamada',users:'Acessos',reports:'Relatórios'};
const MONITOR_DOCK=[['dashboard','home'],['students','people'],['reports','chart'],['profile','person']];
const TYPE={student:'Estudante',school:'Escola',class:'Turma',route:'Rota',stop:'Ponto',user:'Usuário'};
const NAV=[['dashboard','home'],['students','people'],['schools','school'],['routes','route'],['stops','pin'],['routeMap','map'],['attendance','checklist'],['reports','chart'],['users','lock']];
const $=id=>document.getElementById(id);
const E=x=>String(x===undefined||x===null?'':x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const a=(k)=>S.data?(S.data[k]||[]):[];
const find=(key,id)=>a(key).find(r=>r.id===id);
const val=(key,id,prop='nome')=>(find(key,id)||{})[prop]||'—';
const initials=n=>String(n||'').trim().split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase();
const DIRECTION={IDA:'Para Escola',VOLTA:'Para Casa'};
const STUDENT_SHIFTS=[['MANHA','Manhã'],['TARDE','Tarde']];
const ARCHIVE_STUDENT_REASONS=[
  ['duplicado','Cadastro duplicado'],
  ['sem_transporte','Não utiliza mais o transporte escolar'],
  ['outra_rota','Não pertence a esta rota'],
  ['outro','Outro motivo']
];
const isActive=x=>x&&x.ativo!==false&&x.ativo!=='false'&&x.ativo!=='NAO';
let loadRequest=0;
let snapshotController, updatesController, refreshQueued=false;
function cancelSyncRequests(){
  snapshotController?.abort();
  updatesController?.abort();
  snapshotController=updatesController=undefined;
  refreshQueued=false;
  S.checking=false;
}
const LOAD_FEEDBACK_DELAY=300;
function hasSnapshot(){
  return Boolean(S.data?.year!=null&&String(S.data.year)===String(S.year)&&S.data.day===S.day);
}
function todayLocal(){
  const parts=new Intl.DateTimeFormat('en',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const byType=Object.fromEntries(parts.map(({type,value})=>[type,value]));
  return byType.year+'-'+byType.month+'-'+byType.day;
}
function dateHuman(s){
  const parts=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(s??''));
  return parts?`${parts[3]}/${parts[2]}/${parts[1]}`:'—';
}
function timeHuman(s){
  const date=new Date(s);
  return s&&!isNaN(date.getTime())?new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit'}).format(date):'';
}
function api(action,data={},signal){return window.rotasBackend.api(action,data,signal);}
function message(text,isError=false){
  const wrap=$('toast');if(!wrap)return;
  const t=document.createElement('div');
  t.className='toast'+(isError?' error':'');t.textContent=text;wrap.append(t);
  setTimeout(()=>t.remove(),!isError&&role()==='monitor'&&mobileMonitorDock.matches?2500:4500);
}
function sessionEnded(msg){return /Sessão expirada|Sessão inválida|Usuário (?:desativado|inativo)|usuário inativo/i.test(msg);}
function warn(e){const msg=e&&e.message||String(e);message(msg,true);if(sessionEnded(msg))logout();}
async function load(showFeedback=false){
  if(!S.token)return;
  cancelSyncRequests();
  const controller=new AbortController();
  snapshotController=controller;
  const token=S.token, request=++loadRequest;
  const context={year:S.year||undefined,day:S.day};
  const current=()=>S.token===token&&request===loadRequest;
  S.loadError='';
  S.loading=true;
  S.loadingVisible=false;
  if(!hasSnapshot()||S.view!==renderedView||document.querySelector('.snapshot-slot'))paintSnapshot();
  else updateLoadFeedback();
  const timer=setTimeout(()=>{
    if(!current())return;
    S.loadingVisible=true;
    if(!hasSnapshot())paintSnapshot();
    else if(showFeedback)updateLoadFeedback();
  },LOAD_FEEDBACK_DELAY);
  try{
    const d=await api('snapshot',context,controller.signal);
    if(current())await refreshEmei(d,current,controller.signal);
    if(!current())return;
    if(!d?.user)throw Error('O painel não recebeu os dados da sua conta.');
    const reveal=S.loadingVisible&&!hasSnapshot();
    S.loading=false;S.loadingVisible=false;
    return applySnapshot(d,reveal);
  }catch(e){
    if(!current())return;
    S.loading=false;S.loadingVisible=false;
    const msg=e&&e.message||String(e);
    if(/troca de senha/i.test(msg)){
      S.data=S.data||{user:{trocarSenha:'SIM',nome:'Usuário',perfil:'secretaria'}};
      S.modal={type:'password',mandatory:true};
      render();
      return;
    }
    if(sessionEnded(msg)){warn(e);return;}
    if(!hasSnapshot()){
      S.loadError=msg;
      paintSnapshot();
    }else{
      updateLoadFeedback();
      warn(e);
    }
  }finally{
    clearTimeout(timer);
    if(snapshotController===controller){
      snapshotController=undefined;
      if(refreshQueued)void refresh();
    }
  }
}
async function refresh(){
  const scanner=S.modal?.type==='scanner'?S.modal:null;
  if(!S.token||!hasSnapshot()||S.checking||S.busy||S.loading||(S.modal&&!scanner)||closingDialog||document.hidden)return;
  refreshQueued=false;
  const {data,token,year,day}=S, request=loadRequest;
  const current=()=>request===loadRequest&&S.data===data&&S.token===token&&S.year===year&&S.day===day;
  const controller=new AbortController();
  updatesController=controller;
  S.checking=true;
  try{
    const x=await api('updates',{version:scanner?.syncVersion??data.version,year,day},controller.signal);
    if(current()&&x.changed){
      await refreshEmei(x,current,controller.signal);
      if(!current())return;
      const openScanner=S.modal?.type==='scanner'?S.modal:null;
      if(openScanner&&!S.busy&&!S.loading){
        const profile=x.user?.perfil;
        const authorized=(profile==='monitor'||profile==='secretaria')&&
          x.user?.trocarSenha!=='SIM'&&!x.user?.exigeTroca&&
          (openScanner.routeId===EMEI?S.emeiAvailable&&!S.emei?.closed:
            isActive(x.routes?.find(route=>route.id===openScanner.routeId)));
        // Keep the scanner mounted and avoid fetching the same revision until it closes.
        if(authorized)openScanner.syncVersion=x.version;
        else{
          discardScanner();
          applySnapshot(x);
          message('O acesso à rota foi atualizado. Confira as rotas disponíveis.',true);
        }
      }else if(S.modal||closingDialog||S.busy||S.loading)refreshQueued=true;
      else applySnapshot(x);
    }
  }catch(e){
    if(current())warn(e);
  }finally{
    if(updatesController===controller){
      updatesController=undefined;
      S.checking=false;
      if(refreshQueued)void refresh();
    }
  }
}
setInterval(refresh,60000);
function refreshFromSignal(){
  if(!S.token)return;
  refreshQueued=true;
  void refresh();
}
window.addEventListener('rotas:changed',refreshFromSignal);
window.addEventListener('online',refreshFromSignal);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&refreshQueued)void refresh();});
window.addEventListener('rotas:signed-out',()=>{if(S.token)logout(false);});
function user(){return S.data&&S.data.user||null;}
function role(){return user()&&user().perfil||'';}
function canEdit(){return role()==='secretaria'||role()==='escola';}
function routeSchoolIds(route){return route?.escolaIds||[];}
function routeSchools(route){return a('schools').filter(school=>routeSchoolIds(route).includes(school.id));}
function routeSchoolNames(route){return routeSchools(route).map(school=>school.nome).join(' · ');}
function canManageStudent(student){
  return canEdit()||role()==='monitor'&&(student
    ? isActive(student)&&(student.cadastroPendenteProprio===true&&!student.rotaId
      ||Boolean(find('routes',student.rotaId))&&(!student.pontoId||find('stops',student.pontoId)?.rotaId===student.rotaId))
    : a('routes').some(isActive));
}
function canEditRoute(route){return Boolean(route&&(role()==='secretaria'||(role()==='escola'&&!route.compartilhada)));}
function canSee(name){if(name==='profile')return role()==='monitor';if(name==='routeMap')return ['secretaria','escola','monitor'].includes(role());if(name==='users'||name==='schools')return role()==='secretaria';if(role()==='monitor')return ['dashboard','students','attendance','reports'].includes(name);return true;}
let routeMapRoot, routeMapInstance, routeMapWorkspace, routeMapContext;
window.addEventListener('rotas:map-changed',()=>routeMapInstance?.refreshValidated());
function disposeRouteMap(){
  routeMapInstance?.destroy();
  routeMapInstance=undefined;
  routeMapRoot=undefined;
}
function routeMapData(){
  const schools=a('schools').filter(isActive).filter(school=>role()!=='escola'||school.id===user()?.escolaId)
    .map(school=>({id:school.id,name:school.nome}));
  const schoolIds=new Set(schools.map(school=>school.id));
  const routes=a('routes').filter(isActive).map(route=>({
    id:route.id,name:route.nome,schoolIds:routeSchoolIds(route).filter(id=>schoolIds.has(id)),
  })).filter(route=>role()!=='escola'||route.schoolIds.length);
  const allowed=new Set(routes.map(route=>route.id));
  const stops=a('stops').filter(stop=>allowed.has(stop.rotaId)&&isActive(stop))
    .map(stop=>({id:stop.id,name:stop.nome,routeId:stop.rotaId}));
  return {role:role(),routes,schools:schools.filter(school=>routes.some(route=>route.schoolIds.includes(school.id))),stops};
}
function syncRouteMap(){
  const context=S.token&&S.data?JSON.stringify([user()?.id,user()?.perfil,user()?.escolaId,S.year]):'';
  if(routeMapContext!==context){
    disposeRouteMap();
    routeMapContext=context;
    routeMapWorkspace=undefined;
  }
  const root=$('routeMap');
  if(!root||!hasSnapshot()||!canSee('routeMap')){disposeRouteMap();return;}
  if(root===routeMapRoot){routeMapInstance?.update(routeMapData());return;}
  disposeRouteMap();
  routeMapRoot=root;
  const mount=async()=>{
    const status=root.querySelector('p');
    const retry=root.querySelector('button');
    retry.hidden=true;
    status.textContent='Carregando mapa…';
    try{
      const module=await import(new URL('route-map.mjs?v=12&css=11',assetsBase).href);
      if(routeMapRoot!==root||!root.isConnected)return;
      routeMapWorkspace??=module.createWorkspace();
      routeMapInstance=module.mountRouteMap(root,routeMapData(),routeMapWorkspace,{
        gateway:(action, payload, signal)=>window.rotasBackend.mapApi(action,{...payload,year:S.year},signal),
        institutionalEndpoint:(window.ROTAS_CONFIG||ROTAS_CONFIG).routeMapOsrmUrl
      });
    }catch{
      if(routeMapRoot!==root||!root.isConnected)return;
      status.textContent='Não foi possível abrir o mapa.';
      retry.hidden=false;
    }
  };
  root.querySelector('button').addEventListener('click',mount);
  void mount();
}
function routeMapScreen(){
  const back=role()==='monitor'?'<button class="rc-small-only" type="button" data-act="nav" data-view="profile" aria-label="Voltar ao perfil">'+icon('chevron')+'</button>':'';
  const title=back?'<span class="rc-wide">Mapa de Rotas</span><span class="rc-small-only">Mapa de rotas</span>':'Mapa de Rotas';
  return '<header class="rm-heading">'+back+'<h1>'+title+'</h1>'+
    (role()==='monitor'?'':'<button class="btn small" type="button" data-act="print" aria-label="Imprimir mapa" title="Imprimir mapa">'+icon('print')+' <span>Imprimir</span></button>')+'</header>'+
    '<div id="routeMap"><p role="status">Carregando mapa…</p><button class="btn" type="button" hidden>Tentar novamente</button></div>';
}
let renderedView='', renderedModalType='', renderedMenu=false, closingDialog=false;
let renderedDisclosureContext='', renderedDisclosureModal=null;
function disclosureContext(){return JSON.stringify([role(),S.view,S.year,S.day]);}
function disclosureStates(root){
  return new Map([...(root?.querySelectorAll?.('details[data-disclosure]')||[])]
    .map(detail=>[detail.dataset.disclosure,detail.open]));
}
function syncDisclosure(detail){
  const body=detail.lastElementChild;
  if(!detail.open&&body.contains(document.activeElement))detail.firstElementChild.focus({preventScroll:true});
  body.inert=!detail.open;
}
function restoreDisclosures(root,states){
  for(const detail of root?.querySelectorAll('details[data-disclosure]')||[]){
    const key=detail.dataset.disclosure;
    if(states.has(key))detail.open=states.get(key);
    syncDisclosure(detail);
  }
}
function focusDisclosure(root,key){
  const detail=[...root.querySelectorAll('details[data-disclosure]')].find(item=>item.dataset.disclosure===key);
  detail?.firstElementChild.focus({preventScroll:true});
}
function disclosure(key,label,body,{open=false,className='',id=''}={}){
  return `<details class="disclosure ${className}" data-disclosure="${E(key)}" ${id?`id="${E(id)}"`:''} ${open?'open':''}>
    <summary><span class="disclosure-label">${label}</span></summary>
    <div class="disclosure-body" ${open?'':'inert'}><div class="disclosure-inner">${body}</div></div>
  </details>`;
}
document.addEventListener('toggle',event=>{
  if(event.target.matches?.('details[data-disclosure]'))syncDisclosure(event.target);
},true);
document.addEventListener('click',event=>{
  const detail=event.target.closest?.('.disclosure > summary')?.parentElement;
  // Prevent focus from entering a collapsing panel before the native toggle event.
  if(detail?.open&&!event.defaultPrevented){
    if(detail.lastElementChild.contains(document.activeElement))detail.firstElementChild.focus({preventScroll:true});
    detail.lastElementChild.inert=true;
  }
});
function render(){
  if(closingDialog&&S.token)return;
  disposeRouteMap();
  if(!S.token){routeMapWorkspace=undefined;routeMapContext=undefined;}
  const app=$('app');
  const reactDock=$('monitorDockReact');
  const fallbackDock=$('monitorDockFallback');
  if(S.token&&(user()?.trocarSenha==='SIM'||user()?.exigeTroca))S.modal={type:'password',mandatory:true};
  const modalType=S.modal?.type||'';
  const openingDialog=Boolean(modalType&&modalType!==renderedModalType);
  renderedModalType=modalType;
  const previousModal = openingDialog ? null : app.querySelector('.modal');
  const modalScroll = previousModal?.scrollTop ?? 0;
  const dialogOpen=S.modal?'inert':'';
  $('siteHeader')?.toggleAttribute('inert',Boolean(S.modal));
  $('siteFooter')?.toggleAttribute('inert',Boolean(S.modal));

  const showDock=Boolean(S.token&&S.data&&role()==='monitor'&&!(S.modal?.type==='password'&&!S.data.schools));
  for(const dock of [reactDock,fallbackDock]){
    dock.hidden=!showDock;
    dock.toggleAttribute('inert',Boolean(S.modal));
  }
  if(!S.token){
    S.view='';renderedView='';renderedMenu=false;renderedDisclosureContext='';renderedDisclosureModal=null;
    app.innerHTML=loginHtml();
    syncLoginAppearance();
    const form = document.getElementById('loginForm');
    const eye = form.querySelector('.rc-eye');
    eye.onclick = () => {
      const password = form.elements.password;
      const show = password.type === 'password';
      password.type = show ? 'text' : 'password';
      eye.setAttribute('aria-pressed', String(show));
    };
    const validate = ({target}) => {
      if (!target.matches('input')) return;
      const error = target.validity.valueMissing
        ? (target.id === 'email' ? 'Informe seu e-mail.' : 'Informe sua senha.')
        : target.validity.typeMismatch ? 'Digite um e-mail válido.' : '';
      target.setAttribute('aria-invalid', String(Boolean(error)));
      document.getElementById(target.id + 'Error').textContent = error;
    };
    form.addEventListener('invalid', validate, true);
    form.oninput = event => {
      form.querySelector('#loginError').textContent = '';
      if (event.target.hasAttribute('aria-invalid')) validate(event);
    };
    return;
  }
  if(S.modal&&S.modal.type==='password'&&(!S.data||!S.data.schools)){
    app.innerHTML=`<main class="splash${openingDialog?' dialog-enter':''}" id="conteudo" tabindex="-1">${modalHtml()}</main>`;
    syncLoginAppearance();
    $('modalTitle')?.focus();
    return;
  }
  if(!S.data){
    app.innerHTML=`<main class="snapshot-startup" id="conteudo" tabindex="-1">${snapshotPlaceholder()}</main>`;
    syncLoginAppearance();
    return;
  }
  const monitor=role()==='monitor';
  if(!S.view||!canSee(S.view)){
    S.view='dashboard';
  }
  if(monitor){
    syncMonitorDock(reactDock,fallbackDock);
    if(showDock)prepareMonitorAssets();
  }
  const previousMain=app.querySelector('.main');
  const context=disclosureContext();
  const panelStates=disclosureStates(context===renderedDisclosureContext?previousMain:null);
  const modalStates=disclosureStates(S.modal&&S.modal.type!=='scanner'&&S.modal===renderedDisclosureModal?previousModal:null);
  renderedDisclosureContext=context;
  renderedDisclosureModal=S.modal;
  const active=document.activeElement;
  const mainFocused=previousMain&&previousMain===active;
  const focusedId=app.contains(active)?active.id:'';
  const focusedSummary=active.matches?.('.disclosure > summary')?active.parentElement.dataset.disclosure:'';
  const sameView=S.view===renderedView;
  const mainScroll=sameView?previousMain?.scrollTop??0:0;
  const enteringView=hasSnapshot()&&S.view!==renderedView;
  const openingMenu=S.menu&&!renderedMenu;
  renderedView=S.view;
  renderedMenu=S.menu;
  const cardLists=[];
  const showCallShortcut=monitor&&S.view!=='attendance'&&
    (S.view!=='dashboard'||!boardingRoutes(true).length);
  app.innerHTML=`<div class="shell${monitor?' monitor-shell':' admin-shell'}${S.menu?' menu-open':''}${openingMenu?' menu-enter':''}${openingDialog?' dialog-enter':''}"${monitor?` data-view="${E(S.view)}"`:''}>
    ${monitor&&S.view==='dashboard'?`<header class="rc-brandbar" ${dialogOpen}>
      <strong>Rotas Carbonita</strong>
      <div class="rc-appearance" role="group" aria-label="Aparência">${themeToggleHtml()}</div>
    </header>`:''}
    ${monitor&&S.view==='attendance'?`<header class="rc-call-header" ${dialogOpen}>
      <button type="button" data-act="nav" data-view="dashboard" aria-label="Voltar à visão geral"></button>
      <h1>Chamada</h1>
    </header>`:''}
    <div class="topbar" ${dialogOpen}>
      <div class="topbar-context">
        <button id="portalMenu" class="icon-btn mobile-menu" type="button" data-act="menu" aria-label="Menu de navegação" aria-controls="portalNav" aria-expanded="${S.menu}">${icon('menu')}</button>
        ${showCallShortcut?'<button type="button" class="btn monitor-call-shortcut" data-act="todayCalls">'+icon('checklist')+' Chamada</button>':''}
        <div class="crumb"><span class="crumb-prefix">Transporte escolar ${icon('chevron')}</span><strong>${E(LABEL[S.view])}</strong></div>
      </div>
      <div class="topright">
        <select class="control" id="yearSelect" aria-label="Ano letivo">${yearOptions()}</select>
        <button class="icon-btn" type="button" data-act="refresh" aria-label="Atualizar dados" title="Atualizar dados">${icon('refresh')}</button>
        <span id="snapshotStatus" class="sr-only" role="status"></span>
        <button class="icon-btn" type="button" data-act="password" aria-label="Alterar senha" title="Alterar senha">${icon('lock')}</button>
      </div>
    </div>
    <aside class="sidebar" id="portalNav" ${dialogOpen}>
      ${portalNavigation(monitor)}
      <div class="account">
        <div class="avatar" aria-hidden="true">${E(initials(user().nome))}</div>
        <div class="account-main"><strong>${E(user().nome)}</strong><span>${E({secretaria:'Secretaria Municipal',escola:'Unidade escolar',monitor:'Monitor de transporte'}[role()])}</span></div>
        <button class="btn danger account-logout" type="button" data-act="logout">${icon('logout')} Sair</button>
      </div>
    </aside>
    <main class="main" id="conteudo" tabindex="-1" ${dialogOpen}>
      <div class="content${enteringView?' view-enter':''}">${snapshotContent(cardLists)}</div>
    </main>
    ${S.modal?modalHtml():''}
  </div>`;
  syncLoginAppearance();
  const main=$('conteudo');
  mountStudentCards(main,cardLists);
  restoreDisclosures(main,panelStates);
  restoreDisclosures(app.querySelector('.modal'),modalStates);
  main.scrollTop=mainScroll;
  if(!S.modal&&sameView){
    if(mainFocused)main.focus({preventScroll:true});
    else if(focusedId)$(focusedId)?.focus({preventScroll:true});
    else if(focusedSummary)focusDisclosure(main,focusedSummary);
  }
  updateLoadFeedback();
  observeReportTables();
  syncRouteMap();
  if (S.modal) {
    app.querySelector('.modal').scrollTop = modalScroll;
    if (openingDialog) $('modalTitle')?.focus({preventScroll:true});
    else if(focusedSummary&&modalStates.has(focusedSummary))focusDisclosure(app.querySelector('.modal'),focusedSummary);
  }
  if(S.modal?.type==='assign')syncAssignmentForm($('modalForm'));
  if(S.modal?.mandatory)$('modalTitle')?.focus();
}
const mobileMonitorDock=window.matchMedia('(max-width: 870px)');
let monitorQrPreload;
let monitorDockScheduled=false;
function prepareMonitorAssets(){
  const host=$('monitorDockReact');
  if(host.hidden||document.hidden)return;
  const connection=navigator.connection;
  if(!monitorQrPreload&&!connection?.saveData&&!['slow-2g','2g'].includes(connection?.effectiveType)){
    monitorQrPreload=window.loadRotasAsset('QRReader').catch(()=>{});
  }
  if(!mobileMonitorDock.matches||monitorDockScheduled||pendingAssets.has('MonitorDock'))return;
  monitorDockScheduled=true;
  const prepare=()=>{
    monitorDockScheduled=false;
    if(!host.hidden&&mobileMonitorDock.matches)window.loadRotasAsset('MonitorDock').catch(()=>{});
  };
  Promise.resolve(monitorQrPreload).then(()=>{
    if(window.requestIdleCallback)window.requestIdleCallback(prepare,{timeout:600});
    else requestAnimationFrame(prepare);
  });
}
mobileMonitorDock.addEventListener('change',prepareMonitorAssets);
mobileMonitorDock.addEventListener('change',()=>{
  if(S.view==='students'&&role()==='monitor'&&!S.modal&&hasSnapshot())render();
});
function mobileStudents(){
  return S.view==='students'&&role()==='monitor'&&mobileMonitorDock.matches;
}
function portalNavigation(monitor){
  const items=NAV.filter(([view])=>canSee(view));
  const buttons=items=>`${items.map(([v,ico])=>`<button type="button" class="nav-btn" ${S.view===v?'aria-current="page"':''} data-act="nav" data-view="${v}">${icon(ico)}${LABEL[v]}</button>`).join('')}`;
  if(monitor)return `<div class="nav-group">Gestão do transporte</div><nav class="nav-items" aria-label="Menu principal">${buttons(items)}</nav>`;
  const section=(title,views)=>`<div class="nav-section" role="group" aria-label="${title}"><div class="nav-group" aria-hidden="true">${title}</div><div class="nav-items">${buttons(views)}</div></div>`;
  return `<nav aria-label="Menu principal">
    ${section('Cadastros',items.filter(([view])=>!['attendance','reports','users'].includes(view)))}
    ${section('Acompanhamento',items.filter(([view])=>['attendance','reports'].includes(view)))}
    ${items.some(([view])=>view==='users')?section('Administração',items.filter(([view])=>view==='users')):''}
  </nav>`;
}
function visibleMonitorDock(){
  return [...document.querySelectorAll('#monitorDockReact nav, #monitorDockFallback nav')]
    .find(dock=>dock.offsetHeight);
}
function measureDockClearance(){
  const dock=visibleMonitorDock();
  if(dock)document.documentElement.style.setProperty('--measured-dock-clearance',
    Math.ceil(dock.parentElement.getBoundingClientRect().height+8)+'px');
}
const dockSizeObserver=new ResizeObserver(measureDockClearance);
window.addEventListener('resize',measureDockClearance);
const reactDockHost=$('monitorDockReact');
const fallbackDockHost=$('monitorDockFallback');
fallbackDockHost.addEventListener('focusin',()=>{fallbackDockHost.dataset.focused='true';});
fallbackDockHost.addEventListener('focusout',event=>{
  if(!fallbackDockHost.contains(event.relatedTarget))delete fallbackDockHost.dataset.focused;
});
new MutationObserver(()=>{
  const dock=reactDockHost.firstElementChild;
  if(dock)dockSizeObserver.observe(dock);
}).observe(reactDockHost,{childList:true});
document.addEventListener('focusin',event=>{
  const target=event.target;
  const main=target.closest?.('.monitor-shell .main');
  if(!main||target===main)return;
  requestAnimationFrame(()=>{
    if(document.activeElement!==target)return;
    const dock=visibleMonitorDock()?.getBoundingClientRect();
    if(!dock)return;
    const rect=target.getBoundingClientRect();
    const gap=8;
    const insideMain=main.scrollHeight>main.clientHeight&&getComputedStyle(main).overflowY==='auto';
    const scrollport=insideMain?main:window;
    const bounds=insideMain?main.getBoundingClientRect():{top:0,bottom:window.innerHeight};
    const top=Math.max(0,bounds.top);
    const intersectsDock=rect.right+gap>dock.left&&rect.left-gap<dock.right;
    const bottom=Math.min(window.innerHeight,bounds.bottom,intersectsDock?dock.top:Infinity);
    const below=rect.bottom+gap-bottom;
    const above=rect.top-gap-top;
    if(below>0||above<0){
      scrollport.scrollBy({top:below>0?Math.ceil(below):Math.floor(above),behavior:'instant'});
    }
  });
});
function syncMonitorDock(reactDock,fallbackDock){
  if(reactDock.dataset.view!==S.view)reactDock.dataset.view=S.view;
  if(!fallbackDock.firstElementChild){
    fallbackDock.innerHTML=`<nav class="monitor-dock dock-tabs" aria-label="Navegação da monitora">
      <span class="dock-tabs-indicator" aria-hidden="true"></span>
      ${MONITOR_DOCK.map(([view,symbol])=>`<button type="button" data-act="nav" data-view="${view}">
        ${icon(symbol)}<span>${LABEL[view]}</span>
      </button>`).join('')}
    </nav>`;
    dockSizeObserver.observe(fallbackDock.firstElementChild);
  }
  for(const button of fallbackDock.querySelectorAll('button')){
    if(button.dataset.view===S.view)button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
}
function yearOptions(){
  return a('years').map(year=>`<option value="${E(year)}" ${String(year)===String(S.year)?'selected':''}>Ano ${E(year)}</option>`).join('');
}
function updateLoadFeedback(){
  const delayed=S.loading&&S.loadingVisible;
  const button=document.querySelector('.topright [data-act=refresh]');
  const status=$('snapshotStatus');
  const text=delayed?'Atualizando os dados…':'';
  const busy=String(delayed);
  if(button&&button.getAttribute('aria-busy')!==busy)button.setAttribute('aria-busy',busy);
  if(status&&status.textContent!==text)status.textContent=text;
  const area=document.querySelector('.main .content');
  if(area)area.setAttribute('aria-busy',String(S.loading&&!hasSnapshot()));
}
function syncSelect(select,markup,value){
  const template=document.createElement('template');
  template.innerHTML=markup;
  const options=[...template.content.children];
  if(options.length!==select.length||options.some((option,index)=>!option.isEqualNode(select.options[index]))){
    select.replaceChildren(...options);
  }
  if(select.value!==String(value)){
    select.value=value;
    if(select.selectedIndex===-1)select.selectedIndex=0;
  }
}
function paintSnapshot(reveal=false){
  if(S.modal||renderedModalType||!S.data||S.view!==renderedView||!$('yearSelect')){
    render();
    if(reveal)document.querySelector('.main .content')?.classList.add('snapshot-reveal');
    return;
  }
  syncSelect($('yearSelect'),yearOptions(),S.year);
  const area=document.querySelector('.main .content');
  const main=$('conteudo'), scrolled=main.scrollTop, windowScroll=window.scrollY;
  if(!hasSnapshot()&&scrolled&&!area.style.minBlockSize)area.style.minBlockSize=area.offsetHeight+'px';
  if(hasSnapshot())area.style.removeProperty('min-block-size');
  const active=document.activeElement;
  const focusId=area.contains(active)?active.id:'';
  const template=document.createElement('template');
  const cardLists=[];
  template.innerHTML=snapshotContent(cardLists);
  const context=disclosureContext();
  const states=disclosureStates(context===renderedDisclosureContext?area:null);
  restoreDisclosures(template.content,states);
  renderedDisclosureContext=context;
  patchSections(area,template.content);
  mountStudentCards(area,cardLists);
  if(mobileStudents())restoreDisclosures(area,states);
  area.classList.toggle('snapshot-reveal',reveal);
  announceStudentResults();
  updateLoadFeedback();
  observeReportTables();
  syncRouteMap();
  if(!active.isConnected||document.activeElement!==active){
    const nextFocus=focusId&&$(focusId);
    (nextFocus||(active.isConnected?active:studentResultFocus(active)||main)).focus({preventScroll:true});
  }
  if(main.scrollTop!==scrolled)main.scrollTop=scrolled;
  if(window.scrollY!==windowScroll)window.scrollTo(0,windowScroll);
}
function patchSections(container,source){
  const oldSections=[...container.children], newSections=[...source.children];
  const retained=new Set();
  for(const [index,next] of newSections.entries()){
    const previous=oldSections[index];
    let node=next;
    if(previous?.id==='routeMap'&&next.id==='routeMap'){
      node=previous;
    }else if(previous?.id==='studentFilters'&&next.id==='studentFilters'){
      syncStudentFilters();
      node=previous;
    }else if(previous?.matches('.cards[data-student-list]')&&next.matches('.cards[data-student-list]')){
      previous.dataset.studentList=next.dataset.studentList;
      node=previous;
    }else if((previous?.matches('.report-scroll-hint')&&previous.id===next.id)||previous?.isEqualNode(next)){
      node=previous;
    }else if(previous?.matches('summary')&&next.matches('summary')){
      previous.replaceChildren(...next.childNodes);
      node=previous;
    }else if(previous&&(
      (next.dataset.disclosure&&previous.dataset.disclosure===next.dataset.disclosure&&previous.open===next.open)||
      (previous.className===next.className&&previous.id===next.id&&
        previous.matches('#studentResults,.school-roster[data-school],.monitor-home,.monitor-grid,.route-guide,.absence-panel,.disclosure-body,.disclosure-inner,.absence-list,.report-panel,.report-table')&&
        previous.dataset.school===next.dataset.school&&previous.dataset.disclosureContext===next.dataset.disclosureContext))){
      patchSections(previous,next);
      node=previous;
    }
    const current=container.children[index];
    if(current!==node){
      // A changed child in the same slot can be replaced without moving its siblings.
      if(previous&&current===previous)previous.replaceWith(node);
      else container.insertBefore(node,current||null);
    }
    retained.add(node);
  }
  for(const previous of oldSections)if(!retained.has(previous))previous.remove();
}
function applySnapshot(data,reveal=false){
  const previous=user(), next=data.user;
  const shellChanged=previous?.perfil!==next?.perfil||previous?.nome!==next?.nome||
    next?.trocarSenha==='SIM'||next?.exigeTroca;
  // A same-context response must not replace data under an active form or scanner.
  if(S.modal&&!shellChanged&&hasSnapshot()){
    updateLoadFeedback();
    return false;
  }
  S.data=data;S.year=data.year;S.day=data.day;
  if(next?.perfil!=='secretaria')archivedStudents=undefined;
  if(shellChanged){
    render();
    if(reveal)document.querySelector('.main .content')?.classList.add('snapshot-reveal');
  }else paintSnapshot(reveal);
  void loadArchivedStudents();
  return true;
}
function snapshotContent(cardLists){return hasSnapshot()?content(cardLists):snapshotPlaceholder();}
function snapshotPlaceholder(){
  const day=S.data&&S.view==='attendance'?hero('Chamada do transporte','Confira os embarques por escola, data, rota e sentido.')+
    `<div class="panel"><div class="attendance-tools"><div class="boarding-route"><label for="callDay">Data</label><input type="date" class="control" id="callDay" value="${E(S.day)}" max="${todayLocal()}"></div></div></div>`:'';
  if(S.loadError)return day+`<section class="panel snapshot-slot">
    <p role="alert">${E(S.loadError)}</p>
    <button class="btn primary" type="button" data-act="refresh">Tentar novamente</button>
    ${!S.data?'<button class="btn" type="button" data-act="logout">Voltar ao login</button>':''}
  </section>`;
  const view=S.view||'dashboard';
  const blocks=(count,classes)=>Array.from({length:count},()=>`<div class="${classes}"><i></i><i></i><i></i></div>`).join('');
  const monitorHome=view==='dashboard'&&role()==='monitor';
  const summary=['dashboard','reports'].includes(view)&&!monitorHome;
  const students=view==='students'||view==='dashboard'&&!monitorHome;
  if(mobileStudents())return `<div class="rc-students"><h1>Estudantes</h1></div>
    <div class="snapshot-slot rc-student-loading skeleton${S.loadingVisible?'':' skeleton-waiting'}" role="status">
      <span class="sr-only">Carregando estudantes…</span><i></i>${blocks(5,'student-card skeleton-card')}
    </div>`;
  const status=S.data||!S.loadingVisible?'':'<span class="sr-only" role="status">Carregando o painel…</span>';
  return day+status+`<div class="snapshot-slot skeleton${S.loadingVisible?'':' skeleton-waiting'}" aria-hidden="true">
    ${day?'':'<div class="hero skeleton-heading"><i></i><i></i></div>'}
    ${summary?`<div class="stats">${blocks(4,'stat skeleton-stat')}</div>`:''}
    ${students?`<div class="panel skeleton-filters"><i></i><div class="filters">${'<i></i>'.repeat(4)}</div></div><div class="cards">${blocks(3,'student-card skeleton-card')}</div>`:
      monitorHome?`<div class="monitor-grid">${blocks(2,'panel skeleton-table')}</div>`:`<div class="panel skeleton-table">${'<i></i>'.repeat(5)}</div>`}
  </div>`;
}
function monitorProfile(){
  return `<div class="hero"><h1>Perfil</h1></div>
    <section class="panel monitor-profile" aria-label="Conta da monitora">
      <div class="monitor-profile-identity">
        <div class="avatar" aria-hidden="true"><span class="rc-wide">${E(initials(user().nome))}</span><svg class="rc-small-only" viewBox="0 0 24 24"><circle cx="12" cy="7" r="5"/><path d="M3 22v-2c0-4 3.5-7 9-7s9 3 9 7v2Z"/></svg></div>
        <div><strong>${E(user().nome)}</strong><p>Monitor<span class="rc-small-only">(a)</span> de transporte</p></div>
      </div>
      <div class="monitor-profile-actions">
        <button class="btn" type="button" data-act="nav" data-view="routeMap">${icon('map')} <span class="rc-wide">Mapa de Rotas</span><span class="rc-small-only">Mapa de rotas<small>Rotas e pontos</small></span></button>
        <button class="btn" type="button" data-act="password">${icon('lock')} Alterar senha</button>
        <button class="btn danger" type="button" data-act="logout">${icon('logout')} <span>Sair<span class="rc-small-only"> da conta</span></span></button>
      </div>
    </section>`;
}
function loginHtml(){
  return `<main class="auth-bg" id="conteudo" tabindex="-1">
    <div class="auth-layout">
      <section class="auth-intro" aria-labelledby="loginTitle">
        <svg class="rc-mobile" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="15" rx="2"/><path d="M4 12h16M2 8h2m16 0h2M7 19v2m10-2v2M10 7h4M8 15.5h.1m7.9 0h.1"/></svg>
        <h1 id="loginTitle"><span class="rc-desktop">Transporte escolar de Carbonita</span><span class="rc-mobile">Rotas Carbonita</span></h1>
        <span class="rc-mobile">Prefeitura de Carbonita</span>
        <p>Consulte suas rotas e acompanhe os embarques dos estudantes.</p>
        <svg class="auth-route-art" viewBox="0 0 440 132" fill="none" aria-hidden="true">
          <path d="M18 103h101c29 0 36-11 51-31l5-7c13-18 25-27 49-27h173" stroke="currentColor" stroke-width="3" stroke-dasharray="3 9" stroke-linecap="round"/>
          <circle cx="18" cy="103" r="10" stroke="currentColor" stroke-width="2"/>
          <circle cx="222" cy="38" r="6" fill="currentColor"/>
          <path d="M426 28c0 14-18 30-18 30s-18-16-18-30a18 18 0 1 1 36 0Z" class="art-pin" stroke-width="2.5"/>
          <circle cx="408" cy="28" r="6" class="art-pin" stroke-width="2.5"/>
        </svg>
      </section>
      <section class="auth-card" aria-labelledby="accessTitle">
        <span class="auth-lock">${icon('lock')}</span>
        <h2 id="accessTitle"><span class="rc-desktop">Entrar no aplicativo</span><span class="rc-mobile">Acesse sua conta</span></h2>
        <p class="auth-sub">Use seu e-mail cadastrado e sua senha.</p>
        <form id="loginForm" aria-busy="${S.busy}">
          <div class="field"><label for="email">E-mail</label><input id="email" name="email" type="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="voce@exemplo.com" maxlength="254" required aria-describedby="emailError"><small class="rc-mobile" id="emailError" aria-live="polite"></small></div>
          <div class="field"><label for="password">Senha</label>
            <div class="rc-secret"><input id="password" name="password" type="password" autocomplete="current-password" placeholder="Sua senha" required aria-describedby="passwordError">
              <button class="rc-mobile rc-eye" type="button" aria-label="Mostrar senha" aria-pressed="false" aria-controls="password">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12Q12-4 22 12Q12 28 2 12Z"/><circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/></svg>
              </button>
            </div>
            <small class="rc-mobile" id="passwordError" aria-live="polite"></small>
          </div>
          <button class="btn primary auth-submit" type="submit" ${S.busy?'disabled':''}><span>${S.busy?'Entrando…':'Entrar<span class="rc-desktop"> no sistema</span>'}</span>${icon('chevron')}</button>
          <div id="loginError" role="alert"></div>
        </form>
        <div class="rc-mobile rc-appearance" role="group" aria-label="Aparência">
          ${themeToggleHtml()}
        </div>
      </section>
    </div>
  </main>`;
}
function hero(title,description,buttons=''){return `<p class="eyebrow">Ano letivo ${E(S.year)}</p><div class="hero"><div><h1>${E(title)}</h1><p>${E(description)}</p></div><div class="actions">${buttons}<button class="btn" type="button" data-act="print">${icon('print')} Imprimir</button></div></div>`;}
function plus(type){return `<button class="btn primary" type="button" data-act="new" data-type="${type}">${icon('plus')} ${type==='student'?'Novo estudante':'Adicionar '+TYPE[type].toLowerCase()}</button>`;}
function stat(title,num,symbol,foot){return `<div class="stat"><div class="stat-head">${E(title)} <span class="stat-ico">${icon(symbol)}</span></div><div class="stat-number">${E(num)}</div><div class="stat-meta">${E(foot)}</div></div>`;}
function stats(dashboard=false){
  const active=a('students').filter(isActive);
  const total=active.length;
  const assigned=active.filter(student=>!!student.rotaId).length;
  const students=stat('Estudantes',total,'people','Ativos no ano');
  const linked=stat('Com rota definida',assigned,'check',(total-assigned)+' pendentes');
  const routes=stat('Rotas ativas',a('routes').filter(isActive).length,'route','Rotas autorizadas');
  const stops=stat('Pontos de embarque',a('stops').length,'pin','Pontos cadastrados');
  return `<div class="stats${dashboard?' admin-dashboard-stats':''}">${students}${dashboard?linked+routes+stops:routes+stops+linked}</div>`;
}
function content(cardLists){switch(S.view){case 'routeMap':return routeMapScreen();case 'profile':return monitorProfile();case 'dashboard':return dashboard(cardLists);case 'students':return studentsScreen(cardLists);case 'schools':return listScreen('school','schools');case 'classes':return listScreen('class','classes');case 'routes':return listScreen('route','routes');case 'stops':return listScreen('stop','stops');case 'users':return usersScreen();case 'attendance':return attendanceScreen();case 'reports':return reportsScreen();default:return dashboard(cardLists);}}
function emeiSchool(school){
  return /\bEMEI\b/i.test(school.nome);
}
function studentRoutes(schoolId){
  const routes=S.view==='students'?boardingRoutes():a('routes');
  if(!schoolId)return routes;
  return routes.filter(route=>route.id===EMEI
    ? a('schools').some(s=>s.id===schoolId&&emeiSchool(s))||S.emei?.students?.some(s=>s.escolaId===schoolId)
    : routeSchoolIds(route).includes(schoolId));
}
function studentFilterOptions(){
  const f=S.filters,routes=studentRoutes(f.school);
  const routeIds=new Set(routes.map(r=>r.id));
  const stops=a('stops').filter(p=>routeIds.has(p.rotaId)&&(!f.route||p.rotaId===f.route));
  return [
    ['filterSchool','Todas as escolas',a('schools'),f.school],
    ['filterRoute','Todas as rotas',routes,f.route],
    ['filterStop','Todos os pontos',stops,f.stop],
    ...(S.view==='students'?[['filterShift','Todos',STUDENT_SHIFTS.map(([id,nome])=>({id,nome})),f.shift||'']]:[])
  ];
}
function filterOptions(label,items,value){return `<option value="">${label}</option>${options(items,value)}`;}
function syncStudentFilters(){
  const search=$('searchStudents');
  if(search.value!==S.filters.search)search.value=S.filters.search;
  for(const [id,label,items,value] of studentFilterOptions())syncSelect($(id),filterOptions(label,items,value),value);
  if($('f_archiveStatus'))$('f_archiveStatus').value=archiveView();
}
function announceStudentResults(){
  const status=$('studentResultStatus'),count=$('studentResultCount');
  const text=[$('studentPageRange')?.textContent,count?.textContent].filter(Boolean).join('. ');
  if(status&&status.textContent!==text)status.textContent=text;
}
const STUDENT_PAGE_SIZE=30;
let studentPage=0, studentPageContext='';
function studentResultFocus(active){
  const card=active.closest('.student-card');
  if(card&&active.matches('summary'))return document.querySelector(`#studentResults [data-student-id="${CSS.escape(card.dataset.studentId)}"] summary`)||$('studentResultsTitle');
  if(!card&&!active.closest('.student-pagination'))return null;
  const replacement=card&&document.querySelector(
    `#studentResults [data-student-id="${CSS.escape(card.dataset.studentId)}"] [data-act="${CSS.escape(active.dataset.act||'')}"]`
  );
  return replacement||$('studentResultsTitle');
}
function updateStudentResults(){
  clearTimeout(studentSearchTimer);
  const results=$('studentResults');
  if(!results||!hasSnapshot()||S.modal)return;
  const items=filteredStudents();
  const cardLists=[];
  const active=document.activeElement;
  const states=mobileStudents()?disclosureStates(results):null;
  const template=document.createElement('template');
  template.innerHTML=studentResults(S.view==='dashboard'?items.slice(0,12):items,cardLists,false);
  patchSections(results,template.content);
  mountStudentCards(results,cardLists);
  if(states)restoreDisclosures(results,states);
  if(!active.isConnected)studentResultFocus(active)?.focus({preventScroll:true});
  announceStudentResults();
}
function filtersHtml(){
  const admin=canEdit();
  const title=admin?'Filtrar estudantes':'Encontre estudantes rapidamente';
  const searchLabel='<label class="filter-label" for="searchStudents">Buscar estudante</label>';
  const selectors=studentFilterOptions().map(([id,label,items,value],index)=>{
    const name=['Escola','Rota','Ponto','Turno'][index];
    const select=`<select class="control" id="${id}" aria-label="Filtrar ${name.toLowerCase()}">${filterOptions(label,items,value)}</select>`;
    return `<div><label class="filter-label" for="${id}">${name}</label>${select}</div>`;
  }).join('');
  if(mobileStudents()){
    const filters=selectors+'<button type="button" class="btn" data-act="resetFilters">Limpar filtros</button>';
    return `<div id="studentFilters" class="rc-student-filters">
      <div class="search"><input type="search" class="control" id="searchStudents" aria-label="Buscar estudante" value="${E(S.filters.search)}" placeholder="Nome ou código do crachá" autocomplete="off"></div>
      ${disclosure('student-filters','Filtros',`<div class="filters">${filters}</div>`)}
      <span class="sr-only" id="studentResultStatus" role="status" aria-atomic="true"></span>
    </div>`;
  }
  return `<div class="panel" id="studentFilters"><div class="panel-head"><div><h2 class="panel-title">${title}</h2></div><button class="btn small" data-act="resetFilters">Limpar filtros</button></div><div class="filters"><div>${searchLabel}<div class="search"><input class="control" id="searchStudents" aria-label="Buscar estudante" value="${E(S.filters.search)}" placeholder="${admin?'Nome, turma ou crachá':'Nome ou código do crachá'}" autocomplete="off"></div></div>
  ${selectors}
  ${role()==='secretaria'&&S.view==='students'?`<div><label class="filter-label" for="f_archiveStatus">Situação</label>
    <select class="control" id="f_archiveStatus">${options([{id:'active',nome:'Ativos'},{id:'archived',nome:'Arquivados'},{id:'all',nome:'Todos'}],archiveView())}</select></div>` : ''}
  </div><span class="sr-only" id="studentResultStatus" role="status" aria-atomic="true"></span></div>`;
}
function options(items,selected){return items.map(x=>`<option value="${E(x.id)}" ${x.id===selected?'selected':''}>${E(x.nome)}</option>`).join('');}
function badgeSearchKey(value){return String(value||'').toUpperCase().replace(/[\s-]/g,'');}
const studentNameOrder=new Intl.Collator('pt-BR');
let archivedStudents;
function archiveView(){
  return role()==='secretaria'&&S.view==='students'?S.filters.archiveStatus||'active':'active';
}
function archiveKey(){return JSON.stringify([S.year,S.data?.version]);}
function currentArchive(){return archivedStudents?.key===archiveKey()?archivedStudents:null;}
async function loadArchivedStudents(retry=false){
  if(archiveView()==='active'||!hasSnapshot()||(!retry&&currentArchive()))return;
  const request={key:archiveKey()};
  archivedStudents=request;
  try{
    const rows=await api('listArchivedStudents',{year:S.year});
    if(archivedStudents!==request||role()!=='secretaria'||request.key!==archiveKey())return;
    request.rows=rows;
  }catch(error){
    if(archivedStudents!==request||role()!=='secretaria'||request.key!==archiveKey())return;
    request.error=true;
    if(sessionEnded(error.message))warn(error);
  }
  if(archiveView()!=='active')updateStudentResults();
}
function emeiStudents(){
  if(S.view!=='students'||!S.emeiAvailable||String(S.year)!==emeiRoute.ano)return [];
  // A lista de pendentes pode vir sem escola. Só inferir quando não houver ambiguidade.
  const schools=a('schools').filter(emeiSchool);
  return (S.emei?.students||[]).map(row=>{
    const student={...row,rotaId:EMEI,turnos:['TARDE']};
    if(row.pendente===true&&!student.escolaId&&schools.length===1)student.escolaId=schools[0].id;
    const pending=/^emei-pendente-(\d+)$/.exec(String(row.id));
    student.emeiOrder=pending
      ? S.emeiPending?.pendentes?.find(item=>String(item.ordem)===pending[1])?.ordem
      : S.emeiPending?.vinculados?.find(item=>item.id===row.id)?.ordem;
    return student;
  });
}
function filteredStudents(){
  const f=S.filters,term=f.search.trim().toLowerCase(),badge=badgeSearchKey(term);
  const shift=S.view==='students'?f.shift:'';
  const mode=archiveView(), active=mode==='archived'?[]:f.route===EMEI?emeiStudents():a('students').filter(isActive);
  const archived=mode==='active'?[]:currentArchive()?.rows||[];
  const items=mode==='active'?active:[...active,...archived];
  return items.filter(x=>(!f.school||x.escolaId===f.school)&&(!f.route||x.rotaId===f.route)&&(!f.stop||x.pontoId===f.stop)&&(!shift||x.turnos?.includes(shift))&&(!term||x.nome.toLowerCase().includes(term)||(badge.length>=3&&badgeSearchKey(x.crachaCodigo).includes(badge))||val('classes',x.turmaId).toLowerCase().includes(term))).sort((x,y)=>studentNameOrder.compare(x.nome,y.nome));
}
function displayPhone(value){
  const digits=String(value).replace(/\D/g,'');
  const parts=digits.match(/^(?:55)?(\d{2})(\d{4,5})(\d{4})$/);
  return parts?`(${parts[1]}) ${parts[2]}-${parts[3]}`:value;
}
function compactStudent(s,school,route,metadata,actions){
  const shifts=STUDENT_SHIFTS.filter(([value])=>s.turnos?.includes(value)).map(([,label])=>label);
  const line=[school==='—'?'Escola a definir':school,...shifts].filter(Boolean).join(' · ');
  const summary=`<span class="student-head"><span class="student-head-title"><b>${E(s.nome)}</b>
    <small>${E(line)}</small><small>${icon('pin')}${E(String(route||'Sem rota').replaceAll(' — ',' · '))}</small></span></span>`;
  const body=`${metadata?'<div class="detail-list">'+metadata+'</div>':''}<div class="student-actions">${actions}</div>`;
  return `<article class="student-card" data-student-id="${E(s.id)}">${disclosure('student:'+s.id,summary,body)}</article>`;
}
function studentCard(s,fields){
  const [pending,school,route,stop,address,canManage,canAssign,canReplace,canArchive]=fields;
  if(s.archiveId){
    const archiveDate=new Date(s.archivedAt);
    const date=Number.isFinite(archiveDate.valueOf())?archiveDate.toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):'—';
    const reason=ARCHIVE_STUDENT_REASONS.find(([id])=>id===s.archiveReason)?.[1]||'—';
    return `<article class="student-card" data-student-id="${E(s.id)}"><div class="student-head">
      <div class="student-avatar">${E(initials(s.nome))}</div><div class="student-head-title"><b>${E(s.nome)}</b><small>${E(school||'Sem escola definida')}</small></div>
      <span class="tag warn">Arquivado</span></div><div class="detail-list">
      ${detail('Rota',route||'Sem rota definida')}${detail('Arquivado em',date)}${detail('Responsável',s.archivedBy)}
      ${detail('Motivo',[reason,s.archiveDescription].filter(Boolean).join(' · '))}</div>
      <div class="student-actions"><button type="button" class="link-btn" data-act="restoreStudent" data-type="restoreStudent" data-id="${E(s.id)}">Restaurar aluno</button></div></article>`;
  }
  if(S.view==='students'&&S.filters.route===EMEI){
    const order=s.emeiOrder;
    if(mobileStudents()){
      const edit=order?`<button type="button" class="link-btn" data-act="emeiEdit" data-id="${E(order)}">Editar estudante</button>`:'';
      return compactStudent(s,school,emeiRoute.nome+(s.pendente?' · Cadastro pendente':''),detail('Cadastro',s.pendente?'Pendente':'Vinculado'),edit);
    }
    return `<article class="student-card" data-student-id="${E(s.id)}"><div class="student-head"><div class="student-avatar">${E(initials(s.nome))}</div><div class="student-head-title"><b>${E(s.nome)}</b><small>${s.pendente?'Cadastro pendente':'Vinculado'}</small></div></div><div class="student-actions">${order?`<button type="button" class="link-btn" data-act="emeiEdit" data-id="${E(order)}">Editar estudante</button>`:''}</div></article>`;
  }
  const editButton=`<button type="button" class="link-btn" data-act="edit" data-type="student" data-id="${E(s.id)}" aria-label="${E((pending?'Definir rota e ponto de ':'Alterar rota ou ponto de ')+s.nome)}">${pending?'Definir rota e ponto':'Alterar rota ou ponto'}</button>`;
  const hasBadge=Boolean(s.qrToken&&s.crachaCodigo);
  const badge=hasBadge?`<button type="button" class="link-btn" data-act="badge" data-id="${E(s.id)}">${mobileStudents()?'Emitir crachá':'▦ Crachá QR'}</button>`:'';
  const replacement=hasBadge&&canReplace?`<button type="button" class="link-btn" data-act="replaceBadge" data-id="${E(s.id)}">Substituir crachá perdido</button>`:'';
  const archive=canArchive?`<div class="student-removal-actions">${replacement}<button type="button" class="link-btn student-remove" data-act="archiveStudent" data-type="archiveStudent" data-id="${E(s.id)}">${icon('trash')} Excluir aluno</button></div>`:replacement;
  const actions=canManage?`<button type="button" class="link-btn" data-act="edit" data-type="student" data-id="${E(s.id)}">${mobileStudents()?'Editar':'Editar estudante'}</button>${badge}${archive}`:canAssign?editButton:'';
  if(mobileStudents()){
    const metadata=detail('Crachá',s.crachaCodigo||'Atualize os dados')+detail('Turma',find('classes',s.turmaId)?.nome?.trim()||'Não informada')+
      (address?detail('Logradouro',address):'')+detail('Ponto',stop)+
      (s.responsavel?detail('Responsável',s.responsavel):'')+(s.celular?detail('Celular',displayPhone(s.celular)):'');
    return compactStudent(s,school,pending?'Sem rota':route,metadata,actions);
  }
  return `<article class="student-card" data-student-id="${E(s.id)}"><div class="student-head"><div class="student-avatar">${E(initials(s.nome))}</div><div class="student-head-title"><b title="${E(s.nome)}">${E(s.nome)}</b><small>${E(school)}</small></div><span class="tag ${pending?'warn':''}">${pending?'Sem rota':'Vinculado'}</span></div><div class="detail-list">${detail('Código do crachá',s.crachaCodigo||'Atualize os dados')}${detail('Rota',route)}${address?detail('Logradouro',address):''}${detail('Ponto',stop)}${s.responsavel?detail('Responsável',s.responsavel):''}${s.celular?detail('Celular',s.celular):''}</div><div class="student-actions">${actions}</div></article>`;
}
function detail(label,value){return `<div class="detail-item"><span>${E(label)}</span><b title="${E(value)}">${E(value)}</b></div>`;}
function schoolGroups(items, schoolOf = item=>item.escolaId){
  const groups=new Map();
  for(const item of items){
    const schoolId=schoolOf(item);
    if(!groups.has(schoolId))groups.set(schoolId,[]);
    groups.get(schoolId).push(item);
  }
  return [...groups].sort(([first],[second])=>val('schools',first).localeCompare(val('schools',second),'pt-BR'));
}
function schoolGroupHeading(schoolId,count){
  const name=find('schools',schoolId)?.nome||'Escola a definir';
  return `<h3 class="school-roster-title">${E(name)} <span>${count} ${count===1?'estudante':'estudantes'}</span></h3>`;
}
// Render plans live only for the current render. Stored cards stay in the DOM
// while their displayed fields and actions remain identical.
const studentCardState=new WeakMap();
function mountStudentCards(root,cardLists){
  if(!cardLists.length)return;
  for(const grid of root.querySelectorAll('.cards[data-student-list]')){
    const previous=new Map([...grid.children].map(card=>[card.dataset.studentId,card]));
    const changed=[];
    const cards=cardLists[grid.dataset.studentList].map(student=>{
      const pending=!student.rotaId;
      const fields=[pending,val('schools',student.escolaId),val('routes',student.rotaId),
        val('stops',student.pontoId),canEdit()?student.logradouro:'',canManageStudent(student),
        role()==='monitor'&&pending,isActive(student),role()==='monitor'&&canManageStudent(student)];
      const state=JSON.stringify([mobileStudents()?[student.turnos,val('classes',student.turmaId)]:null,S.view,S.filters.route,student.emeiOrder,student.pendente,...fields,student.nome,student.crachaCodigo,
        Boolean(student.qrToken),student.responsavel,student.celular,student.archiveId,student.archivedAt,
        student.archivedBy,student.archiveReason,student.archiveDescription]);
      const node=previous.get(String(student.id));
      const entry={node:node&&studentCardState.get(node)===state?node:null,previous:node,state};
      if(!entry.node){
        entry.markup=studentCard(student,fields);
        changed.push(entry);
      }
      previous.delete(String(student.id));
      return entry;
    });
    if(changed.length){
      const template=document.createElement('template');
      template.innerHTML=changed.map(entry=>entry.markup).join('');
      [...template.content.children].forEach((node,index)=>{
        changed[index].node=node;
        studentCardState.set(node,changed[index].state);
        changed[index].previous?.replaceWith(node);
      });
      if(!grid.firstElementChild)grid.append(template.content);
    }
    for(const node of previous.values())node.remove();
    for(const [index,entry] of cards.entries()){
      const current=grid.children[index];
      if(current!==entry.node)grid.insertBefore(entry.node,current||null);
    }
    while(grid.children.length>cards.length)grid.lastElementChild.remove();
  }
}
function studentResults(items,cardLists,keepFocused=true){
  const waitingOnArchive=archiveView()!=='active'&&!currentArchive()?.rows;
  const groups=S.filters.route?schoolGroups(items):[];
  const cards=students=>`<div class="cards" data-student-list="${cardLists.push(students)-1}"></div>`;
  const paginated=S.view==='students';
  const ordered=groups.length>1?groups.flatMap(([,students])=>students):items;
  const pages=Math.max(1,Math.ceil(items.length/STUDENT_PAGE_SIZE));
  if(paginated){
    const context=JSON.stringify([S.year,S.filters]);
    if(context!==studentPageContext){studentPageContext=context;studentPage=0;}
    const focusedId=keepFocused&&document.activeElement?.closest('#studentResults [data-student-id]')?.dataset.studentId;
    const focusedIndex=focusedId?ordered.findIndex(student=>String(student.id)===focusedId):-1;
    if(focusedIndex>=0)studentPage=Math.floor(focusedIndex/STUDENT_PAGE_SIZE);
    studentPage=Math.min(studentPage,pages-1);
  }
  const offset=paginated?studentPage*STUDENT_PAGE_SIZE:0;
  const visible=paginated?ordered.slice(offset,offset+STUDENT_PAGE_SIZE):ordered;
  const results=groups.length>1?schoolGroups(visible).map(([schoolId,students])=>`<section class="school-roster" data-school="${E(schoolId)}">${schoolGroupHeading(schoolId,groups.find(([id])=>id===schoolId)[1].length)}${cards(students)}</section>`).join(''):cards(visible);
  const pagination=paginated&&pages>1?`<nav class="actions student-pagination" aria-label="Paginação de estudantes">
    <button type="button" class="btn small" data-act="studentPage" data-step="-1" ${studentPage===0?'disabled':''}>Anterior</button>
    <span id="studentPageRange">${offset+1}–${offset+visible.length} de ${items.length}</span>
    <button type="button" class="btn small" data-act="studentPage" data-step="1" ${studentPage===pages-1?'disabled':''}>Próxima</button>
  </nav>`:'';
  const archiveFeedback=waitingOnArchive?(currentArchive()?.error
    ? '<p role="status">Não foi possível carregar os arquivados. <button class="btn small" type="button" data-act="retryArchivedStudents">Tentar novamente</button></p>'
    : '<p role="status">Carregando estudantes arquivados…</p>'):'';
  return `<div class="section-line"><h2 id="studentResultsTitle" tabindex="-1">Estudantes <span id="studentResultCount">${items.length} ${items.length===1?'registro':'registros'}</span></h2><button class="btn small" data-act="export" data-what="students" ${waitingOnArchive?'disabled':''}>${canEdit()?'Baixar CSV':'↓ CSV'}</button></div>${archiveFeedback}${items.length?results:waitingOnArchive?'':empty('Nenhum estudante encontrado','Experimente limpar os filtros ou cadastre novos estudantes.')}${pagination}`;
}
function empty(t,p){return `<div class="empty"><div class="empty-icon">◎</div><b>${E(t)}</b><div>${E(p)}</div></div>`;}
function dashboard(cardLists){
  if(role()==='monitor')return monitorDashboard();
  return hero('Visão geral',role()==='escola'?'Acompanhe os estudantes e as rotas da sua unidade.':'Acompanhe os estudantes e as rotas da rede municipal.',canEdit()?plus('student'):'')+stats(true)+filtersHtml()+`<div id="studentResults">${studentResults(filteredStudents().slice(0,12),cardLists)}</div>`;
}
function studentsScreen(cardLists){
  const actions = (canManageStudent() ? plus('student') : '') + (canEdit() ? '<button class="btn" data-act="studentImport">Importar planilha</button>' : '');
  if(mobileStudents()){
    const add=canManageStudent()?`<button class="btn primary" type="button" data-act="new" data-type="student">${icon('plus')} Cadastrar</button>`:'';
    return `<div class="rc-students"><h1>Estudantes</h1>${add}</div>`+filtersHtml()+
      `<div id="studentResults">${studentResults(filteredStudents(),cardLists)}</div>`+'<button class="btn small" type="button" data-act="print">Imprimir lista</button>'+(S.filters.route===EMEI?emeiManagement():'');
  }
  return hero('Estudantes transportados','Cadastros e informações de transporte organizados por escola e rota.',actions) + filtersHtml() + `<div id="studentResults">${studentResults(filteredStudents(),cardLists)}</div>`+(S.filters.route===EMEI?emeiManagement():'');
}
function subtitles(type,obj){switch(type){case 'school':return 'Escola ativa';case 'class':return val('schools',obj.escolaId)+' · '+obj.ano;case 'route':return [routeSchoolNames(obj),obj.veiculo,!isActive(obj)?'Inativa':''].filter(Boolean).join(' · ');case 'stop':return val('routes',obj.rotaId)+' · Ordem '+obj.ordem;default:return '';}}
function listScreen(type,key){
  const data=a(key);
  const title={school:'Escolas',class:'Turmas',route:'Rotas',stop:'Pontos'}[type];
  const desc={school:'Unidades da rede municipal de educação.',class:'Turmas vinculadas às escolas e ao ano letivo.',route:'Consulte os trajetos e as escolas atendidas.',stop:'Pontos de embarque e desembarque de cada rota.'}[type];
  const allowAdd=canEdit()&&(type!=='stop'||a('routes').some(route=>isActive(route)&&canEditRoute(route)));
  const allowMerge=type==='route'&&role()==='secretaria'&&data.filter(isActive).length>1;
  const rows=data.map((item,index)=>{
    const editable=type==='route'?canEditRoute(item):type==='stop'?canEditRoute(find('routes',item.rotaId)):canEdit();
    const routeAction=type==='route'?`<button class="btn small" data-act="routeStudents" data-id="${E(item.id)}">Ver estudantes</button>`:'';
    const merge=allowMerge&&isActive(item)?`<button class="btn small" data-act="mergeRoutes" data-id="${E(item.id)}">Unificar</button>`:'';
    return `<div class="list-row">${type==='route'?'':`<div class="list-number">${String(index+1).padStart(2,'0')}</div>`}<div class="list-main"><b>${E(item.nome)}</b><small>${E(subtitles(type,item))}</small></div><div class="list-actions">${routeAction}${editable?`<button class="btn small" data-act="edit" data-type="${type}" data-id="${E(item.id)}">Editar</button>${merge}${isActive(item)?`<button class="btn small danger" data-act="disable" data-type="${type}" data-id="${E(item.id)}">Desativar</button>`:''}`:''}</div></div>`;
  });
  return hero(title,desc,allowAdd?plus(type):'')+`<div class="panel catalog-panel"><div class="panel-head"><div><div class="panel-title">${title}</div><div class="panel-sub">${data.filter(isActive).length} registros ativos</div></div><button class="btn small" data-act="export" data-what="${key}">Baixar CSV</button></div>${rows.length?`<div class="rows">${rows.join('')}</div>`:empty('Nenhum registro','Crie o primeiro cadastro para esta seção.')}</div>`;
}
const ICONS={
  trash:'<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
  person:'<circle cx="12" cy="8" r="3.25"/><path d="M5 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1"/>',
  graduation:'<path d="m2.5 9.5 9.5-5 9.5 5-9.5 5-9.5-5Zm4 2v5c3.7 3.5 7.3 3.5 11 0v-5m4-2v6"/>',
  home:'<path d="m3 11 9-7 9 7M5 10v10h14V10M10 20v-6h4v6"/>',
  people:'<circle cx="9" cy="8" r="3"/><path d="M3 19v-1a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v1M16 5.2a3 3 0 0 1 0 5.6M18 14a4 4 0 0 1 3 4v1"/>',
  school:'<path d="M3 20h18M5 20V10l7-6 7 6v10M10 20v-5h4v5M12 10v.01"/>',
  classes:'<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M9 8h6m-6 4h6m-6 4h3"/>',
  route:'<circle cx="5" cy="17" r="2"/><circle cx="19" cy="7" r="2"/><path d="M7 17h8a3 3 0 0 0 0-6H9a2 2 0 1 1 0-4h8"/>',
  map:'<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Zm6-3v15m6-12v15"/>',
  pin:'<path d="M19 10c0 5-7 10-7 10S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
  checklist:'<rect x="5" y="4" width="14" height="16" rx="2"/><path d="m8 10 1 1 2-2m2 2h3m-8 4 1 1 2-2m2 2h3"/>',
  chart:'<path d="M4 4v16h16M8 16v-4m4 4V7m4 9v-6"/>',
  lock:'<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V8a4 4 0 1 1 8 0v2m-4 4v2"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  chevron:'<path d="m9 6 6 6-6 6"/>',
  refresh:'<path d="M20 7v5h-5M4 17v-5h5m10.2-3.1A7.8 7.8 0 0 0 6 6m-1.2 9.1A7.8 7.8 0 0 0 18 18"/>',
  logout:'<path d="M12 5H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6m3-12 5 5-5 5m-6-5h11"/>',
  print:'<path d="M7 8V4h10v4m0 8h2a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h2"/><path d="M7 14h10v6H7zM7 11h.01"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  checkCircle:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  alert:'<path d="M10.3 4.9 3 18a1.5 1.5 0 0 0 1.3 2h15.4a1.5 1.5 0 0 0 1.3-2L13.7 4.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 3h.01"/>',
  qr:'<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M9 9h2v2H9zm4 4h2v2h-2zm-4 4h2m6-6h2"/>'
};
function icon(name){
  return `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}
function chooseRoute(routes){
  if(!routes.some(r=>r.id===S.route))S.route=routes.length===1||role()!=='monitor'?(routes[0]?.id||''):'';
  return routes.find(r=>r.id===S.route);
}
function themeToggleHtml(){
  return `<button type="button" id="themeToggle" aria-label="Modo escuro" aria-pressed="false">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path class="rc-moon" d="M21 13a9 9 0 0 1-10-10 9 9 0 1 0 10 10Z"/>
      <g class="rc-sun"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></g>
    </svg>
  </button>`;
}
function routePicker(routes,route,withSchools=false){
  const schools=withSchools?routeSchools(route):[];
  const names=E(schools.map(s=>s.nome).join(' · '));
  const compact=schools.length>1&&role()==='monitor';
  const detail=names?`<small>${compact?`<span class="rc-wide">${names}</span><span class="rc-small-only">${schools.length} escolas</span>`:names}</small>`:'';
  if(routes.length===1&&role()==='monitor'){
    const compact=withSchools?`<span class="rc-route-name">${E(route.nome.replaceAll(' — ',' · '))}</span>`:'';
    return `<div class="boarding-route boarding-route-fixed"><span>Rota</span><strong>${E(route.nome)}</strong>${compact}${detail}</div>`;
  }
  const trigger=withSchools&&role()==='monitor'?`<button type="button" class="control rc-small-only" id="routeTrigger" aria-haspopup="dialog" data-act="pickRoute" data-type="routePicker">${E(route?.nome||'Selecione sua rota')}</button>`:'';
  return `<div class="boarding-route"><label for="callRoute" class="${trigger?'rc-wide':''}">Rota</label>${trigger?'<label class="rc-small-only" for="routeTrigger">Rota</label>':''}<select class="control" id="callRoute">${route?'':'<option value="">Selecione sua rota</option>'}${options(routes,S.route)}</select>${trigger}${detail}</div>`;
}
function compareStops(first,second){
  const order=point=>Number(point.ordem)>0?Number(point.ordem):Infinity;
  return order(first)-order(second)||String(first.nome).localeCompare(String(second.nome),'pt-BR');
}
function routePointsPanel(route,expanded=false){
  if(!route)return '';
  const points=a('stops').filter(point=>point.rotaId===route.id&&isActive(point)).sort(compareStops);
  const body=`<p>Use os nomes dos locais para se orientar. Sequência cadastrada dos pontos:</p>
    ${points.length?`<ol class="route-point-list">${points.map(point=>`<li ${Number(point.ordem)>0?`value="${Number(point.ordem)}"`:''}><strong>${E(point.nome)}</strong></li>`).join('')}</ol>`:'<p>Nenhum ponto cadastrado para esta rota.</p>'}`;
  const key=JSON.stringify(['points',route.id]);
  const label=`Pontos de referência<span class="point-route"> · ${E(route.nome)}</span> <span class="disclosure-meta">${points.length} pontos</span>`;
  return `<section class="panel route-guide" data-disclosure-context="${E(key)}">${disclosure(key,label,body,{open:expanded})}</section>`;
}
function canManageDay(route,day){
  return role()!=='escola'&&isActive(route)&&day.slice(0,4)===S.year&&day<=todayLocal();
}
function routeDayClosed(routeId,day){
  return routeId===EMEI?Boolean(S.emei?.closed):a('closedDays').some(entry=>entry.routeId===routeId&&entry.day===day);
}
function routeDayButton(route,day){
  if(!canManageDay(route,day))return '';
  const closed=routeDayClosed(route.id,day);
  return `<div class="route-day"><div><strong>${closed?'Dia encerrado':'Dia em aberto'}</strong><small>${closed?'Este dia entra na contagem de ausências.':'Encerre depois de conferir a ida e a volta.'}</small></div><button type="button" class="btn" data-act="routeDay" data-day="${E(day)}">${closed?'Reabrir dia':'Encerrar dia'}</button></div>`;
}
function boardingActions(route,day){
  const closed=route?.id===EMEI&&S.emei?.closed;
  const available=canManageDay(route,day)&&day===todayLocal()&&!closed;
  let hint='Escolha ida ou volta para abrir a câmera e ler o crachá.';
  if(!route)hint='Selecione a rota para começar.';
  else if(closed)hint='Chamada encerrada para este dia.';
  else if(!isActive(route))hint='Selecione uma rota ativa para registrar embarques.';
  else if(S.year!==todayLocal().slice(0,4))hint='Selecione o ano letivo atual para registrar embarques.';
  else if(!available)hint='Selecione a data de hoje para registrar embarques.';
  const home=role()==='monitor'&&S.view==='dashboard';
  return `<div class="boarding-actions${home&&available?' rc-ready':''}"><div class="boarding-directions" data-current="${E(S.sentido)}">${Object.keys(DIRECTION).map(direction=>`
    <button type="button" class="direction-btn direction-${direction.toLowerCase()}" data-act="scan" data-direction="${direction}" aria-describedby="boardingHint" ${available?'':'disabled'}>
      <span class="direction-icon">${icon(direction==='IDA'?'graduation':'home')}</span><span><strong>${direction==='IDA'?'Ida':'Volta'}</strong><small>${direction==='IDA'?'Para a escola':'Para casa'}</small></span>
      ${home?`<span class="rc-destination">${DIRECTION[direction]}</span>`:''}
      ${role()==='monitor'&&S.view==='attendance'?`<span class="rc-read">Ler crachá · ${DIRECTION[direction]}</span>`:''}
      <span class="direction-arrow">${icon('chevron')}</span>
    </button>`).join('')}</div><p class="boarding-hint" id="boardingHint">${hint}</p></div>`;
}
function absencePanel(routeId='',schoolId=''){
  const alerts=(routeId===EMEI?(S.emei?.absenceAlerts||[]).map(x=>({...x,id:x.estudanteId+'|'+x.inicio,rotaId:EMEI})):a('absenceAlerts')).filter(alert=>(!routeId||alert.rotaId===routeId)&&(!schoolId||alert.escolaId===schoolId));
  const pending=alerts.filter(alert=>!alert.motivo);
  const recorded=alerts.filter(alert=>alert.motivo);
  const row=alert=>`<li class="absence-row"><div><strong>${E(alert.nome)}</strong><small>${E(val('schools',alert.escolaId))} · ${E(val('routes',alert.rotaId))} · ${E(alert.dias)} dias · ${dateHuman(alert.inicio)} a ${dateHuman(alert.fim)}</small></div><button class="btn" type="button" data-act="absence" data-id="${E(alert.id)}" aria-label="${E((alert.motivo?'Ver motivo de ':'Justificar ausência de ')+alert.nome)}">${alert.motivo?'Ver motivo':'Justificar'}</button></li>`;
  const historyKey=JSON.stringify(['absence',routeId,schoolId]);
  return `<section class="panel absence-panel" aria-labelledby="absenceTitle" data-disclosure-context="${E(historyKey)}">
    <div class="absence-head ${pending.length?'has-alerts':''}"><span class="absence-icon">${icon(pending.length?'alert':'checkCircle')}</span><div><h2 id="absenceTitle" tabindex="-1">Alertas de ausência ${pending.length?`<span class="absence-count" aria-label="${pending.length} a justificar">${pending.length}</span>`:''}</h2><p>${pending.length?'Estudantes com 3 ou mais dias seguidos sem embarque.':'Nenhuma ausência a justificar.'}</p></div></div>
    ${pending.length?`<ul class="absence-list">${pending.map(row).join('')}</ul>`:''}
    ${recorded.length?disclosure(historyKey,`Motivos registrados (${recorded.length})`,`<ul class="absence-list">${recorded.map(row).join('')}</ul>`,{className:'absence-history'}):''}
  </section>`;
}
function latestBoarding(route,day){
  if(!route)return '';
  let latest;
  if(S.data.day===day){
    for(const call of route.id===EMEI?(S.emei?.calls||[]):a('calls')){
      if((route.id!==EMEI&&call.rotaId!==route.id)||call.status!=='PRESENTE'||!call.registradoEm)continue;
      const timestamp=Date.parse(call.registradoEm);
      if(Number.isFinite(timestamp)&&(!latest||timestamp>Date.parse(latest.registradoEm)))latest=call;
    }
  }
  const student=latest&&(route.id===EMEI?S.emei?.students?.find(s=>s.id===latest.estudanteId):find('students',latest.estudanteId));
  const detail=latest?[student?.nome,DIRECTION[latest.sentido],timeHuman(latest.registradoEm)].filter(Boolean).join(' · ')
    :S.data.day===day?'Nenhum embarque registrado hoje.':'Confira os registros de hoje na chamada.';
  return `<div class="latest-boarding">
    <span class="latest-boarding-icon">${icon(latest?'checkCircle':'checklist')}</span>
    <div><h3>Último embarque</h3><p>${E(detail)}</p></div>
  </div>`;
}
function monitorDashboard(){
  const day=todayLocal();
  const routes=boardingRoutes(true);
  const route=chooseRoute(routes);
  const shiftLabels=new Map([['MANHA','Manhã'],['TARDE','Tarde']]);
  const shifts=[...new Set([route?.turno,...(Array.isArray(route?.turnos)?route.turnos:[])]
    .map(shift=>shiftLabels.get(String(shift??'').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase())).filter(Boolean))];
  return `<div class="monitor-home">
    <header class="monitor-heading">
      <div><time datetime="${day}">${dateHuman(day)}</time><h1><span>Embarques de hoje</span><span class="rc-greeting">Olá${user()?.nome?', '+E(user().nome.trim().split(/\s+/)[0]):''}!</span></h1></div>
      <span class="monitor-heading-icon" aria-hidden="true">${icon('route')}</span>
    </header>
    ${routes.length?`<div class="monitor-grid">
      <section class="panel boarding-panel" aria-labelledby="boardingTitle">
        <h2 class="panel-title" id="boardingTitle">Registrar embarque</h2>
        <div class="monitor-route-context">
          ${routePicker(routes,route,true)}
          ${shifts.length?`<span class="monitor-shift">${shifts.join(' e ')}</span>`:''}
        </div>
        ${boardingActions(route,day)}
        <button class="btn boarding-list-link" type="button" data-act="todayCalls">${icon('checklist')} Ver lista de chamada ${icon('chevron')}</button>
        ${latestBoarding(route,day)}
        ${routeDayButton(route,day)}
      </section>
      ${absencePanel(route?.id===EMEI?EMEI:'')}
      ${routePointsPanel(route)}
    </div>`:empty('Nenhuma rota vinculada','A Secretaria pode vincular até duas rotas ao seu acesso.')}</div>`;
}
function boardingRoutes(activeOnly=false){
  const routes=a('routes').filter(route=>!activeOnly||isActive(route));
  if(S.emeiAvailable&&String(S.year)===emeiRoute.ano)routes.push(emeiRoute);
  return routes;
}
let emeiRequest=0;
function clearEmei(){
  ++emeiRequest;
  S.emeiAvailable=false;
  S.emei=S.emeiPending=null;
  if(S.route===EMEI)S.route='';
  if(S.filters.route===EMEI)S.filters.route='';
}
async function refreshEmei(data,current,signal){
  const eligible=String(data.year)===emeiRoute.ano&&['monitor','secretaria'].includes(data.user?.perfil);
  let allowed=false;
  try{
    allowed=eligible&&(await api('emei:available',{},signal))?.available===true;
  }catch(error){
    if(current())warn(error);
  }
  if(!current())return;
  if(!allowed)return clearEmei();
  S.emeiAvailable=true;
  if(S.route===EMEI||S.filters.route===EMEI||!data.routes?.some(isActive)){
    await loadEmei(data.day,current,signal,data.schools||[]);
  }
}
// Apenas o snapshot da RPC especial fornece a lista. O nome da escola não concede acesso.
function emeiRosterRow(row,schools){
  if(!row?.id||row.ano!=null&&String(row.ano)!==emeiRoute.ano)return false;
  if(row.turno!=null&&row.turno!==emeiRoute.turno)return false;
  if(row.turnos!=null&&(!Array.isArray(row.turnos)||!row.turnos.includes(emeiRoute.turno)))return false;
  if(!row.pendente&&!String(row.id).startsWith('emei-pendente-'))return true;
  if(row.escolaId&&!schools.some(s=>s.id===row.escolaId&&emeiSchool(s)))return false;
  return row.pendente===true&&/^emei-pendente-[1-9]\d*$/.test(row.id)&&
    (row.turno===emeiRoute.turno||row.turnos?.includes(emeiRoute.turno));
}
async function loadEmei(day=S.day,current=()=>true,signal,schools=a('schools')){
  if(!S.emeiAvailable)return;
  const request=++emeiRequest;
  const valid=()=>current()&&request===emeiRequest;
  try{
    const roster=await api('emei:snapshot',{day},signal);
    if(!valid())return;
    const students=roster.students.filter(row=>emeiRosterRow(row,schools));
    S.emei={...roster,students};
    S.emeiPending=null;
    try{
      const management=await api('emei:manage',{action:'list'},signal);
      if(valid()){
        const ids=new Set(students.map(student=>student.id));
        S.emeiPending={...management,
          pendentes:(management.pendentes||[]).filter(item=>ids.has('emei-pendente-'+item.ordem)),
          vinculados:(management.vinculados||[]).filter(item=>ids.has(item.id))};
      }
    }catch(error){if(valid())warn(error);}
  }catch(error){
    if(valid()){clearEmei();warn(error);}
  }
}
function attendanceRoster(route,includeArchived=false){if(route?.id===EMEI){const calls=new Map((S.emei?.calls||[]).filter(c=>c.sentido===S.sentido).map(c=>[c.estudanteId,c]));return {schools:[],schoolId:'',calls,schoolOf:s=>s.escolaId,items:S.emei?.students||[],points:[],stopId:''};}
  const schools=routeSchools(route);
  const schoolId=schools.length>1&&schools.some(school=>school.id===S.callSchool)?S.callSchool:'';
  const calls=new Map(a('calls').filter(c=>c.sentido===S.sentido&&c.rotaId===S.route).map(c=>[c.estudanteId,c]));
  const schoolOf=student=>calls.get(student.id)?.escolaId||student.escolaId;
  const stopOf=student=>calls.has(student.id)?calls.get(student.id).pontoId:student.pontoId;
  const points=a('stops').filter(point=>point.rotaId===route?.id).sort(compareStops);
  const stopId=points.some(point=>point.id===S.callStop)?S.callStop:'';
  const includeHistoricalCalls=includeArchived||S.day<todayLocal();
  const items=a('students').filter(student=>route&&
    (calls.has(student.id)&&(includeHistoricalCalls||isActive(student))||
      (student.escolaId&&student.rotaId===route.id&&isActive(student)))&&
    (!schoolId||schoolOf(student)===schoolId)&&(!stopId||stopOf(student)===stopId)).sort((first,second)=>first.nome.localeCompare(second.nome,'pt-BR'));
  return {schools,schoolId,calls,schoolOf,items,points,stopId};
}
function attendanceScreen(){
  const routes=boardingRoutes();
  const route=chooseRoute(routes);
  const editable=canManageDay(route,S.day)&&!(route?.id===EMEI&&S.emei?.closed);
  const {schools,schoolId,calls,schoolOf,items,points,stopId}=attendanceRoster(route);
  const schoolFilter=schools.length>1?`<div class="boarding-route"><label for="callSchool">Escola</label><select class="control" id="callSchool"><option value="">Todas</option>${options(schools,schoolId)}</select></div>`:'';
  const present=items.filter(s=>calls.get(s.id)?.status==='PRESENTE').length;
  const absent=items.filter(s=>calls.get(s.id)?.status==='AUSENTE').length;
  const groups=schoolGroups(items,schoolOf);
  const row=s=>{
    const call=calls.get(s.id),status=call?.status||'PENDENTE',time=timeHuman(call?.registradoEm);
    const source={QR:'QR lido',CODIGO:'Código digitado',MANUAL:'Chamada manual'}[call?.origem];
    return `<div class="call-row"><div class="student-avatar">${E(initials(s.nome))}</div><div class="list-main"><b>${E(s.nome)}</b><small>${s.pendente?'Cadastro pendente':s.crachaCodigo?E(s.crachaCodigo)+' · '+E(val('stops',call?call.pontoId:s.pontoId)):E(val('stops',call?call.pontoId:s.pontoId))}${source?' · '+source:''}${time?' · '+E(time):''}</small></div><span class="call-status ${E(status)}">${E({PRESENTE:'Presente',AUSENTE:'Ausente',PENDENTE:'Não registrado'}[status]||status)}</span>${editable&&isActive(s)&&!call?`<div class="call-actions"><button class="btn small" data-act="mark" data-id="${E(s.id)}" data-status="PRESENTE">✓ Presente</button><button class="btn small" data-act="mark" data-id="${E(s.id)}" data-status="AUSENTE">Ausente</button></div>`:''}</div>`;
  };
  return hero('Chamada do transporte','Escolha a data, a rota e a viagem para conferir a lista.')+
    `${role()==='monitor'?`<div class="rc-trip" role="group" aria-label="Exibir viagem">
      ${Object.keys(DIRECTION).map(key=>`<button type="button" data-act="callTrip" data-direction="${key}" aria-pressed="${S.sentido===key}">${icon(key==='IDA'?'graduation':'home')}${DIRECTION[key]}</button>`).join('')}
    </div>`:''}
    <section class="panel attendance-panel">
    ${role()==='monitor'?`<button type="button" class="rc-filters" data-act="callFilters" aria-expanded="${!!S.callFiltersOpen}" aria-controls="callFilters">Filtros · ${dateHuman(S.day)}</button>`:''}
    <div id="callFilters" class="attendance-tools ${schoolFilter?'with-school-filter':''}">
      <div class="boarding-route"><label for="callDay">Data</label><input type="date" class="control" id="callDay" value="${E(S.day)}" max="${todayLocal()}"></div>
      ${routePicker(routes,route)}
      <div class="boarding-route"><label for="callDirection">Exibir viagem</label><select class="control" id="callDirection">${Object.keys(DIRECTION).map(key=>`<option value="${key}" ${S.sentido===key?'selected':''}>${DIRECTION[key]}</option>`).join('')}</select></div>
      ${schoolFilter}
      ${role()==='monitor'?'<button type="button" class="btn rc-print" data-act="print">Imprimir chamada</button>':''}
    </div>
    ${points.length?`<div class="boarding-route attendance-point-filter"><label for="callStop">Ponto de referência</label><select class="control" id="callStop"><option value="">Todos os pontos</option>${points.map(point=>`<option value="${E(point.id)}" ${point.id===stopId?'selected':''}>${E(point.ordem?point.ordem+'. ':'')}${E(point.nome)}</option>`).join('')}</select></div>`:''}
    ${role()!=='escola'?`<div class="attendance-scan">${boardingActions(route,S.day)}${routeDayButton(route,S.day)}</div>`:''}</section>
    <div class="panel call-roster"><div class="panel-head"><div><div class="panel-title">Lista de chamada</div><div class="panel-sub">${items.length} estudantes · ${DIRECTION[S.sentido]}${route?' · '+E(route.nome)+' · '+dateHuman(S.day):''}${stopId?' · '+E(val('stops',stopId)):''}</div></div>${route?'<button class="btn small" data-act="export" data-what="calls">↓ CSV</button>':''}</div>
    ${route?`<div class="tip call-summary"><b>${present}</b> presentes · <b>${absent}</b> ausentes · <b>${items.length-present-absent}</b> aguardando registro${role()==='monitor'&&items.length?`<progress aria-label="Registros na lista" value="${present+absent}" max="${items.length}"></progress>`:''}</div>`:''}
    ${groups.length?groups.map(([id,students])=>`<section class="school-roster">${schoolGroupHeading(id,students.length)}${students.map(row).join('')}</section>`).join(''):
      empty(route?'Nenhum estudante nesta lista':'Selecione uma rota',route?'Confira os filtros de escola e ponto e os vínculos dos estudantes.':'Escolha uma rota para conferir a chamada.')}</div>
    ${route?.id===EMEI?emeiManagement():routePointsPanel(route)}
    ${role()!=='escola'&&route?absencePanel(route.id,schoolId):''}`;
}
function emeiManagement(){
  if(!S.emeiPending)return '';
  const data=S.emeiPending||{}, pending=data.pendentes||[], candidates=data.candidatos||[], linked=data.vinculados||[];
  return `<section class="panel"><h2>Gerenciar alunos · EMEI — Tarde</h2><p>Confira a identidade antes de vincular ou adicionar.</p>
    <label for="emeiSearch">Pesquisar cadastros</label><input class="control" id="emeiSearch" type="search" placeholder="Nome do estudante">
    <label for="emeiStudent">Cadastro existente</label><select class="control" id="emeiStudent"><option value="">Selecione o cadastro</option>${candidates.map(c=>`<option value="${E(c.id)}">${E(c.nome)}</option>`).join('')}</select>
    <label for="emeiPending">Linha pendente</label><select class="control" id="emeiPending"><option value="">Selecione para vincular</option>${pending.map(x=>`<option value="${x.ordem}">${x.ordem} · ${E(x.nome)}</option>`).join('')}</select>
    <div class="actions"><button type="button" class="btn" data-act="emeiLink">Vincular à linha</button><button type="button" class="btn" data-act="emeiAdd">Adicionar à lista</button></div>
    <h3>Alunos vinculados</h3><label for="emeiFilter">Filtrar lista</label><input class="control" id="emeiFilter" type="search" placeholder="Nome do estudante">
    <div id="emeiLinked">${linked.map(x=>`<div class="call-row" data-emei-name="${E(x.nome)}"><div class="list-main"><b>${E(x.nome)}</b></div><button type="button" class="btn" data-act="emeiRemove" data-id="${E(x.id)}">Remover</button></div>`).join('')||'<p>Nenhum aluno vinculado.</p>'}</div></section>`;
}

function routeSummary(){
  const students=a('students').filter(isActive);
  const points=a('stops');
  return a('routes').map(route=>{
    const schools=routeSchools(route).map(school=>({
      ...school,count:students.filter(student=>student.rotaId===route.id&&student.escolaId===school.id).length
    }));
    return {route,schools,total:schools.reduce((sum,school)=>sum+school.count,0),points:points.filter(point=>point.rotaId===route.id).length};
  });
}
function reportTable(id,head,rows){
  return `<p class="report-scroll-hint" id="${id}ScrollHint" hidden><span aria-hidden="true">↔</span> Role a tabela na horizontal para ver mais colunas.</p>
  <div class="table-wrap report-table" id="${id}Table" role="region" aria-labelledby="${id}">
    <table class="data-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>
  </div>`;
}
function updateReportTable(region){
  const overflow=region.scrollWidth-region.clientWidth>1;
  const hint=$(region.getAttribute('aria-labelledby')+'ScrollHint');
  hint.hidden=!overflow;
  if(overflow){
    region.tabIndex=0;
    region.setAttribute('aria-describedby',hint.id);
  }else{
    region.removeAttribute('tabindex');
    region.removeAttribute('aria-describedby');
  }
}
const reportSizeObserver=new ResizeObserver(entries=>{
  for(const {target} of entries)if(target.isConnected)updateReportTable(target.closest('.report-table'));
});
function observeReportTables(){
  reportSizeObserver.disconnect();
  for(const region of document.querySelectorAll('.report-table')){
    updateReportTable(region);
    reportSizeObserver.observe(region);
    reportSizeObserver.observe(region.firstElementChild);
  }
}
function reportsScreen(){
  const pending=a('students').filter(student=>isActive(student)&&!student.rotaId);
  const summary=routeSummary();
  const mobile=role()==='monitor';
  const cards=mobile?`<div class="rc-small-only rc-routes">${summary.map(({route,schools,total,points})=>`
    <details><summary><strong>${E(route.nome.replaceAll(' — ',' · '))}</strong>
      <small>${total} estudantes · ${points} pontos</small></summary>
      <ul>${schools.map(s=>`<li>${E(s.nome)} <strong>${s.count}</strong></li>`).join('')||'<li>Sem escolas vinculadas</li>'}</ul>
    </details>`).join('')||'<p>Nenhuma rota disponível.</p>'}</div>`:'';
  const rows=summary.map(({route,schools,total,points})=>`<tr>
    <td><strong>${E(route.nome)}</strong></td><td>${total}</td>
    <td><ul class="school-counts">${schools.map(school=>`<li>${E(school.nome)} <strong>${school.count}</strong></li>`).join('')}</ul></td>
    <td>${points}</td></tr>`).join('');
  return (mobile?'<h1 class="rc-small-only rc-reports">Relatórios</h1>':'')+hero('Relatórios e impressão','Acompanhe os totais por rota e por escola.')+stats()+`
    <div class="panel report-panel"><div class="panel-head"><h2 class="panel-title" id="routeReportTitle">Consolidado por rota</h2>
      ${mobile?`<div class="rc-small-only rc-report-actions"><button class="btn small" data-act="print">${icon('print')} Imprimir</button><button class="btn small" data-act="export" data-what="routesSummary">↓ CSV</button></div>`:''}
      <button class="btn small report-export" data-act="export" data-what="routesSummary">Baixar CSV</button></div>
      ${cards}${reportTable('routeReportTitle','<th>Rota</th><th>Estudantes ativos</th><th>Estudantes por escola</th><th>Pontos</th>',rows)}</div>
    <div class="panel"><div class="panel-head"><div><div class="panel-title">Aguardando definição de rota</div><div class="panel-sub">${pending.length} estudantes sem rota</div></div></div>
      ${pending.length?pending.map(s=>`<div class="list-row"><div class="list-main"><b>${E(s.nome)}</b><small>${E(val('schools',s.escolaId))} · ${E(val('classes',s.turmaId))}</small></div></div>`).join(''):empty('Todos os estudantes estão vinculados','Não há pendências de rota entre os estudantes visíveis.')}</div>
    ${role()==='secretaria'?`<div class="panel report-panel"><div class="panel-head"><div><h2 class="panel-title" id="auditReportTitle">Histórico recente de alterações</h2><div class="panel-sub">Últimos 80 eventos registrados</div></div></div>
      ${reportTable('auditReportTitle','<th>Data</th><th>Usuário</th><th>Ação</th><th>Tipo</th>',a('audit').map(x=>`<tr><td>${E(x.data.replace('T',' ').slice(0,19))}</td><td>${E(val('users',x.usuarioId,'nome'))}</td><td>${E(x.acao)}</td><td>${E(x.entidade)}</td></tr>`).join(''))}</div>`:''}`;
}
function usersScreen(){
  const users=a('users');
  return hero('Usuários e acessos','Gerencie as contas e as rotas vinculadas aos monitores.',`<button class="btn primary" data-act="new" data-type="user">＋ Novo usuário</button>${S.year==='2026'?'<button class="btn" data-act="monitorSetup">Configurar Leites e Simão</button>':''}<button class="btn" data-act="newYear">＋ Ano letivo</button>`)+
    `<div class="tip">Cada monitor pode ter até duas rotas por ano letivo. Uma mesma rota pode ter vários monitores, cada um com seu próprio acesso, trabalhando ao mesmo tempo. Sair de um acesso não desconecta os demais. A escola acessa somente seus próprios registros.</div>
    <div class="panel catalog-panel"><div class="panel-head"><div><div class="panel-title">Contas cadastradas</div><div class="panel-sub">${users.length} usuários</div></div><button class="btn small" data-act="export" data-what="users">Baixar CSV</button></div>
    <div class="rows">${users.map(u=>{
      const monitor=u.perfil==='monitor';
      const names=a('assignments').filter(item=>item.usuarioId===u.id).map(item=>find('routes',item.rotaId)).filter(isActive).map(r=>r.nome);
      return `<div class="list-row"><div class="avatar">${E(initials(u.nome))}</div><div class="list-main"><b>${E(u.nome)} ${!isActive(u)?'<span class="tag warn">Inativo</span>':''}</b><small>${E(u.email||'E-mail ainda não vinculado')} · ${E({secretaria:'Secretaria',escola:'Escola',monitor:'Monitor'}[u.perfil])}${u.escolaId?' · '+E(val('schools',u.escolaId)):''}</small>${monitor?`<small class="user-route-names">${names.length?E(names.join(' · ')):'Sem rota vinculada'}</small>`:''}</div><div class="list-actions">
      <button class="btn small" data-act="edit" data-type="user" data-id="${E(u.id)}">Editar</button>
      ${monitor&&isActive(u)?`<button class="btn small" data-act="assign" data-id="${E(u.id)}">${names.length?'Editar rotas':'Vincular rotas'}</button>`:''}</div></div>`;
    }).join('')}</div></div>`;
}
function adminForm(){
  return canEdit()&&['student','school','class','route','stop','user'].includes(S.modal?.type);
}
function fieldLabel(label,attributes){
  return E(label)+(adminForm()&&/(?:^|\s)required(?:\s|$)/.test(attributes)?' <span class="required-mark" aria-hidden="true">*</span>':'');
}
function formSection(title,fields){
  return `<fieldset class="form-section wide"><legend>${E(title)}</legend><div class="form-grid">${fields}</div></fieldset>`;
}
function field(k,label,value,placeholder='',extra=''){return `<div class="field"><label for="f_${k}">${fieldLabel(label,extra)}</label><input id="f_${k}" name="${k}" value="${E(value||'')}" placeholder="${E(placeholder)}" ${extra}></div>`;}
function selectField(k,label,items,selected,placeholder='Selecione uma opção',extra=''){return `<div class="field"><label for="f_${k}">${fieldLabel(label,extra)}</label><select id="f_${k}" name="${k}" ${extra}><option value="">${E(placeholder)}</option>${options(items,selected)}</select></div>`;}
function importSchools() {
  return a('schools').filter(school => ![false, 'false', 'NAO'].includes(school.ativo));
}
function studentImportForm(m) {
  const error = m.error ? `<div class="tip warn" role="alert">${E(m.error)}</div>` : '';
  const result = m.result || m.preview;
  if (!result) {
    const schools = importSchools();
    if (!schools.length) return '<div class="tip warn">É preciso ter uma escola ativa para importar.</div>';
    const scope = role() === 'secretaria'
      ? selectField('escolaId', 'Escola da lista', schools, m.escolaId, 'Selecione a escola', 'required')
      : `<p class="import-context"><strong>${E(val('schools', m.escolaId))}</strong></p>`;
    return `<form id="modalForm" data-form="studentImport">
      ${error}${scope}
      <div class="field import-file">
        <label for="studentWorkbook">Planilha de estudantes (.xlsx)</label>
        <input type="file" id="studentWorkbook" name="workbook" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required>
        <small>Colunas <b>Nome</b>, <b>Logradouro</b> e <b>Rota (Bairro)</b></small>
      </div>
      <div class="tip">Importe um arquivo por escola. Um bairro já cadastrado pode usar a mesma rota do ano letivo.</div>
      <div class="modal-actions">
        <button class="btn" type="button" data-act="closeModal">Cancelar</button>
        <button class="btn primary" type="submit" ${S.busy?'disabled':''}>${S.busy?'Analisando…':'Analisar planilha'}</button>
      </div>
    </form>`;
  }

  const { counts, issues, routes, sharedRoutes = [] } = result;
  const pending = counts.created + counts.updated;
  const metrics = [['Novos', counts.created], ['Atualizados', counts.updated],
    ['Já cadastrados', counts.existing], ['Para revisar', counts.review]];
  const routeLabel = routes.length === 1 ? (m.result ? 'rota criada' : 'rota nova') : (m.result ? 'rotas criadas' : 'rotas novas');
  const importContext=m.result?'result':'preview';
  const routeTags=items=>`<div class="import-routes">${items.map(route => `<span class="pill">${E(route)}</span>`).join('')}</div>`;
  const routeList=routes.length?disclosure(importContext+'-routes',`${routes.length} ${routeLabel}`,routeTags(routes),{className:'import-details'}):'';
  const sharedList=sharedRoutes.length?disclosure(importContext+'-shared',`${m.result?'Rotas vinculadas a esta escola':'Rotas que passarão a atender esta escola'} (${sharedRoutes.length})`,routeTags(sharedRoutes),{className:'import-details',open:true}):'';
  const review=issues.length?disclosure(importContext+'-review','Linhas para revisar',
    `<ul class="import-issues">${issues.map(issue => `<li><b>Linha ${E(issue.line)}${issue.nome?' · '+E(issue.nome):''}</b><span>${E(issue.reason)}</span></li>`).join('')}</ul>`,{className:'import-details',open:true}):'';
  const status = result.needsReview ? '<div class="tip warn" role="status">A base mudou. Confira a prévia atualizada para continuar.</div>' : '';
  const repeated = counts.repeated ? `<p class="import-context">${counts.repeated} ${counts.repeated===1?'linha repetida ignorada':'linhas repetidas ignoradas'}</p>` : '';
  const actions = m.result
    ? '<button class="btn primary" type="button" data-act="closeModal">Concluir</button>'
    : `<button class="btn" type="button" data-act="resetStudentImport">Escolher outro arquivo</button>
       <button class="btn primary" type="submit" ${S.busy||!pending?'disabled':''}>${S.busy?'Importando…':`Confirmar importação (${pending})`}</button>`;

  return `<form id="modalForm" data-form="studentImport">
    ${error}${status}
    <div class="import-context"><strong>${E(val('schools', m.escolaId))}</strong><span>${E(m.fileName)} · Aba ${E(m.sheetName)}</span></div>
    <div class="import-summary" id="importSummary" tabindex="-1" aria-label="Resumo da importação">
      ${metrics.map(([label, count]) => `<div><strong>${count}</strong><span>${E(label)}</span></div>`).join('')}
    </div>
    ${repeated}${routeList}${sharedList}${review}
    <div class="modal-actions">${actions}</div>
  </form>`;
}
function monitorSetupDialog(m){
  if(!m.plan)return `<p role="status">${E(m.error||'Consultando as rotas e os acessos…')}</p>${m.error?'<button class="btn" type="button" data-act="monitorSetup">Tentar novamente</button>':''}`;
  const routes=a('routes').filter(isActive);
  const schools=a('schools').filter(isActive);
  return `<form id="modalForm" data-form="monitorSetup">
    <p class="tip">Os bairros serão reunidos em duas rotas, com os pontos de embarque como referência. Confira as rotas existentes ou escolha as escolas atendidas para criar uma rota que ainda não existe.</p>
    ${m.plan.groups.map(group=>`<fieldset class="monitor-setup-group"><legend>${E(group.nome)} · ${group.stops.length} pontos</legend>
      <p><strong>Bairros reunidos:</strong> ${E((group.bairros||[]).join(', '))}</p>
      ${selectField('route_'+group.key,'Rota cadastrada',routes,m.routeIds[group.key],'Criar a rota '+group.nome)}
      <fieldset class="assignment-field route-school-field"><legend>Escolas atendidas</legend>
        <div class="select-list">${schools.map(school=>`<label class="check-row"><input type="checkbox" name="schools_${E(group.key)}" value="${E(school.id)}" ${(m.schoolIds?.[group.key]||[]).includes(school.id)?'checked':''}><span>${E(school.nome)}</span></label>`).join('')||'<p class="assignment-empty">Cadastre uma escola ativa na seção Escolas para criar esta rota.</p>'}</div>
      </fieldset>
      ${group.monitors.map(monitor=>`<div class="monitor-setup-account"><strong>${E(monitor.nome)}</strong><p>E-mail: <b>${E(monitor.email)}</b></p>
        ${monitor.exists?'<p>Conta vinculada. A senha atual será mantida.</p>':'<p>O perfil será vinculado à conta já criada no Authentication do Supabase.</p>'}
      </div>`).join('')}
      ${disclosure('setup-'+group.key,'Conferir os pontos na ordem do arquivo',`<ol>${group.stops.map(name=>`<li>${E(name)}</li>`).join('')}</ol>`)}
    </fieldset>`).join('')}
    <p class="tip">As escolas já atendidas, os estudantes, os crachás e os históricos serão preservados. Os pontos existentes manterão seus vínculos. Cada monitora usará seu e-mail e a senha já cadastrada.</p>
    ${modalActions(false,'Salvar acessos e pontos')}
  </form>`;
}
async function openMonitorSetup(){
  if(role()!=='secretaria'||S.year!=='2026')return;
  const m={type:'monitorSetup',year:S.year,routeIds:{},schoolIds:{}};
  S.modal=m;render();
  try{
    const plan=await api('monitorSetupPreview',{year:m.year});
    if(S.modal!==m)return;
    m.plan=plan;m.routeIds=Object.fromEntries(plan.groups.map(group=>[group.key,group.routeId]));
    m.schoolIds=Object.fromEntries(plan.groups.map(group=>[group.key,group.schoolIds||find('routes',group.routeId)?.escolaIds||[]]));
  }catch(error){if(S.modal!==m)return;m.error=error.message;warn(error);}
  if(S.modal===m){render();$('modalTitle')?.focus();}
}
function routeMonitorNames(routeId,exceptUserId){
  const userIds=new Set(a('assignments').filter(item=>item.rotaId===routeId&&String(item.ano)===String(S.year)).map(item=>item.usuarioId));
  return a('users').filter(u=>u.id!==exceptUserId&&u.perfil==='monitor'&&isActive(u)&&userIds.has(u.id)).map(u=>u.nome);
}
function assignmentDialog(m){
  const routes=a('routes').filter(isActive);
  return `<form id="modalForm" data-form="assign">
    <p class="assignment-intro">Selecione até duas rotas para o ano letivo de ${E(S.year)}.</p>
    <p class="tip">Você pode selecionar uma rota que já tenha outro monitor. Os vínculos existentes serão mantidos e todos poderão acessar a rota ao mesmo tempo, com suas contas individuais.</p>
    <fieldset class="assignment-field"><legend>Rotas disponíveis</legend>
      <p id="assignmentCount" role="status"></p>
      <div class="select-list">${routes.map(r=>{const monitors=routeMonitorNames(r.id,m.id);return `<label class="check-row"><input type="checkbox" name="routeId" value="${E(r.id)}" ${m.routeIds.includes(r.id)?'checked':''}><span><strong>${E(r.nome)}</strong><small>${E(routeSchoolNames(r))}</small>${monitors.length?`<small>Outros monitores nesta rota: ${E(monitors.join(', '))}</small>`:''}</span></label>`;}).join('')||'<p class="assignment-empty">Cadastre uma rota ativa para vincular.</p>'}</div>
    </fieldset>${modalActions(false,'Salvar vínculos')}
  </form>`;
}
function syncAssignmentForm(form){
  if(!form)return;
  const boxes=Array.from(form.querySelectorAll('input[name="routeId"]'));
  S.modal.routeIds=boxes.filter(box=>box.checked).map(box=>box.value);
  const count=S.modal.routeIds.length;
  for(const box of boxes)box.disabled=count>=2&&!box.checked;
  $('assignmentCount').textContent=count>2?'Reduza a seleção para duas rotas.':count+' de 2 selecionadas';
  form.querySelector('button[type="submit"]').disabled=S.busy||count>2;
}
function absenceDialog(m){
  const alert=m.alert;
  return `<form id="modalForm" data-form="absence">
    <div class="absence-period"><strong>${E(val('routes',alert.rotaId))}</strong><span>${E(alert.dias)} dias · ${dateHuman(alert.inicio)} a ${dateHuman(alert.fim)}</span></div>
    <div class="field"><label for="absenceReason">Motivo</label><textarea id="absenceReason" name="reason" rows="4" maxlength="500" placeholder="Descreva brevemente o motivo…" required>${E(m.draftReason)}</textarea></div>
    <p class="boarding-hint">Registre apenas o necessário para o acompanhamento.</p>
    ${modalActions(false,'Salvar motivo')}
  </form>`;
}
function routeDayDialog(m){
  const shared=find('routes',m.routeId)?.compartilhada;
  const description=m.closed?'Este dia volta a ficar em aberto e sai da contagem até ser encerrado novamente.':
    `Confirme depois de conferir a ida e a volta${shared?' de todas as escolas da rota':''}. O dia conta como ausência para quem não teve embarque em nenhuma das viagens.`;
  return `<form id="modalForm" data-form="routeDay"><p class="transport-explain">${description}</p>${modalActions(false,m.closed?'Reabrir dia':'Encerrar dia')}</form>`;
}
function routeLabel(route){return [route.nome,routeSchoolNames(route),route.veiculo].filter(Boolean).join(' · ');}
function mergeRoutesDialog(m){
  const primary=find('routes',m.id);
  const candidates=a('routes').filter(route=>isActive(route)&&route.id!==m.id);
  const matching=candidates.filter(route=>route.nome.localeCompare(primary.nome,'pt-BR',{sensitivity:'base'})===0);
  const selected=m.secondaryId||(matching.length===1?matching[0].id:'');
  const choices=candidates.map(route=>({id:route.id,nome:routeLabel(route)}));
  return `<form id="modalForm" data-form="mergeRoutes">
    ${selectField('secondaryId','Outra rota do mesmo trajeto',choices,selected,'Selecione uma rota','required')}
    <p class="tip">As escolas, os estudantes, os pontos e as chamadas das duas rotas ficarão no cadastro principal. Os monitores vinculados poderão registrar os embarques das escolas atendidas.</p>
    ${modalActions(false,'Unificar rotas')}
  </form>`;
}
function routeSchoolFields(selected){
  const schools=a('schools').filter(school=>isActive(school)||selected.includes(school.id));
  return `<fieldset class="assignment-field route-school-field wide"><legend>${fieldLabel('Escolas atendidas','required')}</legend>
    <div class="select-list">${schools.map(school=>`<label class="check-row"><input type="checkbox" name="escolaIds" value="${E(school.id)}" ${selected.includes(school.id)?'checked':''}><span>${E(school.nome)}</span></label>`).join('')||'<p class="assignment-empty">Cadastre uma escola ativa para vincular.</p>'}</div>
  </fieldset>`;
}
function scannerNoticeState(m){
  if(m.pending)return 'pending';
  if(m.error)return SCANNER_FAILURE_REASONS.get(m.error.trim().replace(/^(?:(?:Error|Erro|Exception):\s*)+/i,''))==='existing-call'?'duplicate':'error';
  if(m.result?.duplicate)return 'duplicate';
  if(m.result)return m.result.call||m.result.registradoEm?'success':'error';
  if(m.cameraPaused)return 'paused';
  return 'idle';
}
function scannerNoticeText(m,state){
  if(state==='pending')return E(m.pending);
  if(state==='paused')return 'Câmera pausada. Selecione Retomar câmera para voltar à leitura.';
  if(m.error)return E(m.error);
  if(state==='error')return 'O sistema não confirmou o registro. Tente novamente.';
  const result=m.result;
  if(!result)return role()==='monitor'&&mobileMonitorDock.matches?'Aguardando leitura':m.mode==='live'?'Aproxime o QR Code do crachá.':'A imagem é lida no aparelho.';
  const schoolName=find('schools',result.schoolId)?.nome;
  const check=state==='success'?'<svg class="scanner-check" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path pathLength="1" d="m5 12 4 4L19 6"/></svg>':'';
  const details=[result.studentName,result.badgeCode,schoolName,timeHuman(result.registradoEm)].filter(Boolean).join(' · ');
  return `<strong class="scanner-result-title">${check}${state==='duplicate'?'Embarque já registrado':'Embarque registrado'}</strong>${details?`<span>${E(details)}</span>`:''}`;
}
function scannerFrame(live){
  return `<div class="scanner-frame ${live?'scanner-live':''}">
    ${live?'<video id="qrVideo" playsinline autoplay muted aria-label="Prévia da câmera"></video><span class="scanner-target" aria-hidden="true"></span>':`<div class="scanner-emblem">${icon('qr')}</div><span>Posicione o QR Code do crachá no centro</span>`}
  </div>`;
}
function scannerActionLabel(m,live){
  if(m.cameraPaused)return 'Retomar câmera';
  return m.cameraWindow?'Voltar ao leitor':live||m.photoOnly?'Tirar foto':m.result?'Ler próximo':'Abrir leitor ao vivo';
}
function scannerActionType(m,live){return !m.cameraPaused&&(live||m.photoOnly)?'scanPhoto':'scanNext';}
function scannerActions(m,live){
  const busy=m.pending?'disabled':'';
  return `<div class="scanner-actions">
    <button type="button" class="btn primary" id="scannerAction" data-act="${scannerActionType(m,live)}" ${busy}>${scannerActionLabel(m,live)}</button>
    ${m.cameraWindow||m.cameraPaused||!live&&!m.photoOnly?`<button type="button" class="btn" data-act="scanPhoto" ${busy}>Tirar foto</button>`:''}
    <button type="button" class="btn" data-act="scanFile" ${busy}>Escolher foto</button>
  </div>`;
}
function scannerDialog(m){
  const live=m.mode==='live'&&!m.cameraWindow;
  const state=scannerNoticeState(m);
  return `<div class="scanner-body">
    ${scannerFrame(live)}
    <div id="scannerNotice" class="scanner-notice" data-state="${state}" role="status" aria-atomic="true" tabindex="-1">
      ${m.cameraWindow?'Leitor aberto em outra aba.':scannerNoticeText(m,state)}
    </div>
    <input id="scannerCapture" type="file" accept="image/*" capture="environment" hidden>
    <input id="scannerFile" type="file" accept="image/*" hidden>
    ${scannerActions(m,live)}
    ${disclosure('scanner-'+m.mode,'Digitar código do crachá',
      `<form id="modalForm" data-form="scannerCode"><label for="scannerCode">Código do crachá</label><input class="control" id="scannerCode" name="code" placeholder="RC-7K9P-4M2A" value="${E(m.typed)}" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" required><button class="btn" type="submit" ${m.pending?'disabled aria-busy="true"':''}>Registrar</button></form>`,
      {id:'scannerManual',className:'scanner-manual',open:Boolean(m.typed&&m.error)})}
    ${role()==='monitor'?'<button type="button" class="btn rc-finish" data-act="closeModal">Concluir leitura</button>':''}
  </div>`;
}
function modalHtml(){const m=S.modal;if(!m)return '';let body='',title='',sub='',submit='Salvar alterações';
  if(m.type==='password'){title='Alterar senha';sub=m.mandatory?'Por segurança, escolha uma senha individual para continuar.':'Atualize sua senha de acesso.';body=`<form id="modalForm" data-form="password">${field('current','Senha atual','','Senha atual','type="password" required autocomplete="current-password"')}${field('next','Nova senha (mínimo 12 caracteres)','','Nova senha','type="password" minlength="12" required autocomplete="new-password"')}${field('confirm','Confirme a nova senha','','Repita a nova senha','type="password" minlength="12" required autocomplete="new-password"')}${modalActions(m.mandatory)}</form>`;}
  else if(m.type==='routePicker'){
    title='Escolher rota';
    body=`<div class="rc-route-options">${boardingRoutes(true).map(r=>`
      <button type="button" data-act="selectRoute" data-id="${E(r.id)}" aria-pressed="${r.id===S.route}">
        ${E(r.nome)}${r.id===S.route?'<span aria-hidden="true">✓</span>':''}
      </button>`).join('')}</div>`;
  }
  else if(m.type==='studentBadge'){
    title='Emitir crachá';sub=val('students',m.id);
    body=`<div class="modal-actions"><button type="button" class="btn" data-act="closeModal">Cancelar</button>
      <button type="button" class="btn primary" data-act="printStudentBadge">Imprimir crachá</button></div>`;
  }
  else if(m.type==='restoreStudent'){
    title='Restaurar aluno';sub=m.studentName;
    body=`<form id="modalForm" data-form="restoreStudent">
      <p>O cadastro voltará às listas ativas se o vínculo e o crachá estiverem válidos. O histórico será mantido.</p>
      <div class="field"><label for="restoreReason">Motivo da recuperação (obrigatório)</label>
        <textarea class="control" id="restoreReason" name="reason" rows="3" maxlength="500" required>${E(m.reason)}</textarea>
      </div>
      ${modalActions(false,'Restaurar aluno')}
    </form>`;
  }
  else if(m.type==='archiveStudent'){
    title='Excluir aluno';sub=m.studentName;
    const other=m.reason==='outro';
    body=`<form id="modalForm" data-form="archiveStudent">
      <p class="destructive-notice"><strong>${mobileStudents()?'O cadastro sairá das listas ativas e poderá ser restaurado pela Secretaria.':'O cadastro sairá das listas ativas.'}</strong> O histórico de presenças será mantido.</p>
      ${selectField('reason','Motivo',ARCHIVE_STUDENT_REASONS.map(([id,nome])=>({id,nome})),m.reason,'Selecione um motivo','required')}
      <div class="field" id="archiveStudentDescription" ${other?'':'hidden'}>
        <label for="archiveDescription">Descrição do motivo (obrigatória)</label>
        <textarea class="control" id="archiveDescription" name="description" rows="3" maxlength="500" ${other?'required':'disabled'}>${E(m.description)}</textarea>
      </div>
      <div class="modal-actions"><button class="btn" type="button" data-act="closeModal">Cancelar</button>
        <button class="btn danger" type="submit">Excluir aluno</button></div>
    </form>`;
  }
  else if(m.type==='replaceBadge'){
    title='Substituir crachá perdido';sub=val('students',m.id);
    body=`<form id="modalForm" data-form="replaceBadge"><p>Crachá atual <strong>${E(m.currentCode)}</strong></p><p>${mobileStudents()?'O novo código substituirá o atual e invalidará o QR antigo.':'O código e o QR antigos serão cancelados. O novo crachá terá outro código.'} As chamadas já registradas serão preservadas.</p>${modalActions(false,mobileStudents()?'Substituir crachá':'Cancelar antigo e emitir novo')}</form>`;
  }
  else if(m.type==='year'){
title='Novo ano letivo';sub='Os estudantes antigos permanecem no histórico. Cadastre turmas, rotas e estudantes para o novo ano.';body=`<form id="modalForm" data-form="year">${field('year','Ano letivo',String(Number(S.year)+1),'Ex.: 2027','pattern="20[0-9]{2}" required')}${modalActions()}</form>`;}
  else if(m.type==='assign'){title='Vincular rotas';sub=val('users',m.id);body=assignmentDialog(m);}
  else if(m.type==='monitorSetup'){title='Configurar Leites e Simão';sub='Monitoras e pontos de referência · 2026';body=monitorSetupDialog(m);}
  else if(m.type==='mergeRoutes'){title='Unificar rotas';sub='Rota principal · '+routeLabel(find('routes',m.id));body=mergeRoutesDialog(m);}
  else if(m.type==='absence'){title='Motivo da ausência';sub=m.alert.nome;body=absenceDialog(m);}
  else if(m.type==='emeiStudent'){title='Editar estudante';sub='EMEI — Tarde';const item=m.draft||{};body=`<form id="modalForm" data-form="emeiStudent"><div class="form-grid">${field('nome','Nome completo do estudante',item.nome,'Nome e sobrenome','required maxlength="140"')}${field('logradouro','Logradouro',item.logradouro,'Rua, avenida ou localidade','maxlength="200"')}${field('nomeMae','Nome completo da mãe',item.nomeMae,'Nome e sobrenome','maxlength="140"')}${field('nomePai','Nome completo do pai',item.nomePai,'Nome e sobrenome','maxlength="140"')}${field('responsavel','Responsável',item.responsavel,'Nome do responsável','maxlength="140"')}${field('celular','Celular do responsável',item.celular,'(38) 99999-9999','type="tel" maxlength="140"')}</div>${modalActions()}</form>`;}
  else if(m.type==='routeDay'){title=m.closed?'Reabrir dia da rota':'Encerrar dia da rota';sub=val('routes',m.routeId)+' · '+dateHuman(m.day);body=routeDayDialog(m);}
  else if(m.type==='scanner'){title=DIRECTION[m.direction];sub=val('routes',m.routeId)+' · '+dateHuman(m.day);body=scannerDialog(m);}
  else if (m.type === 'studentImport') {
    title = m.result ? 'Importação concluída' : m.preview ? 'Confira a importação' : 'Importar estudantes';
    sub = `Ano letivo ${m.year}`;
    body = studentImportForm(m);
  }
  else{const type=m.type,item=m.draft||{},edit=!!m.id;title=(edit?'Editar ':'Cadastrar ')+TYPE[type].toLowerCase();sub=type==='user'?'Defina as permissões do e-mail cadastrado no Supabase.':'Os dados serão salvos e atualizados nos demais acessos.';submit=edit?'Salvar alterações':'Cadastrar';
    const schools=a('schools'), schoolId=role()==='escola'?user().escolaId:item.escolaId||'';
    const routeId=item.rotaId||'';
    const routes=a('routes').filter(route=>(!schoolId||routeSchoolIds(route).includes(schoolId))&&(isActive(route)||route.id===routeId));
    const points=a('stops').filter(point=>point.rotaId===routeId&&(isActive(point)||point.id===item.pontoId)).sort(compareStops);
    if(type==='student'&&role()==='monitor'&&edit&&!canManageStudent(find('students',m.id))){
      const original=find('students',m.id);
      const linked=Boolean(original?.rotaId);
      const moving=linked&&routeId!==original.rotaId;
      title=linked?'Alterar rota ou ponto':'Vincular estudante à rota';
      sub=linked?'Corrija o ponto de embarque ou transfira o estudante para outra rota autorizada.':'Selecione uma rota autorizada. O ponto pode ser informado depois.';
      const guidance=moving
        ?'<p class="tip">Ao transferir a rota, o histórico das chamadas e o QR Code do estudante serão preservados.</p>'
        :'<p class="tip">Só aparecem rotas atribuídas ao seu acesso e que atendem à escola do estudante.</p>';
      body=`<form id="modalForm" data-form="student"><div class="tip"><b>${E(item.nome)}</b><div>${E(val('schools',item.escolaId))}</div></div>${selectField('rotaId','Rota do estudante',routes,item.rotaId,'Escolha a rota','required data-cascade="yes"')}${selectField('pontoId','Ponto de embarque',points,item.pontoId,'A definir')}${guidance}${modalActions()}</form>`;
    }else{
      if(type==='school')body=field('nome','Nome da escola',item.nome,'Ex.: Escola Municipal…','required maxlength="140"');
      if(type==='class')body=(role()==='secretaria'?selectField('escolaId','Escola',schools,schoolId,'Selecione a escola','required'):'')+field('nome','Nome da turma',item.nome,'Ex.: 5º ano A','required maxlength="140"');
      if(type==='route'){
        body=field('nome','Nome da rota',item.nome,'Ex.: Rota Rural 01','required maxlength="140"')+
          field('veiculo','Veículo',item.veiculo,'Ex.: Ônibus 02','maxlength="140"')+
          field('motorista','Motorista',item.motorista,'Nome do motorista','maxlength="140"');
        if(role()==='secretaria')body+=routeSchoolFields(item.escolaIds||[]);
      }
      if(type==='stop'){
        const editableRoutes=a('routes').filter(route=>canEditRoute(route)&&(isActive(route)||route.id===routeId));
        body=selectField('rotaId','Rota',editableRoutes,item.rotaId,'Selecione uma rota','required')+field('nome','Nome do ponto',item.nome,'Ex.: Fazenda Boa Vista','required')+field('ordem','Ordem do ponto',item.ordem||'1','Número','type="number" min="1" max="999"');
      }
      if (type === 'student') {
        const shifts = item.turnos ?? [];
        const shiftField = `<fieldset class="assignment-field">
          <legend>Turno</legend>
          ${STUDENT_SHIFTS.map(([value,label])=>`<label class="check-row"><input type="checkbox" name="turnos" value="${value}" ${shifts.includes(value)?'checked':''}> ${label}</label>`).join('')}
        </fieldset>`;
        const identification = (role() !== 'escola' ? selectField('escolaId', 'Escola', schools, schoolId, 'A definir', 'data-cascade="yes"') : '')
          + field('nome', 'Nome completo do estudante', item.nome, 'Nome e sobrenome', 'required maxlength="140"')
          + shiftField;
        const transport = selectField('rotaId', 'Rota', routes, item.rotaId, 'A definir', 'data-cascade="yes"')
          + field('logradouro', 'Logradouro', item.logradouro, 'Rua, avenida ou localidade', 'maxlength="200"')
          + selectField('pontoId', 'Ponto', points, item.pontoId, 'A definir');
        const contacts = field('nomeMae', 'Nome completo da mãe', item.nomeMae, 'Nome e sobrenome', 'maxlength="140"')
          + field('nomePai', 'Nome completo do pai', item.nomePai, 'Nome e sobrenome', 'maxlength="140"')
          + field('responsavel', 'Responsável', item.responsavel, 'Nome do responsável', 'maxlength="140"')
          + field('celular', 'Celular do responsável', item.celular, '(38) 99999-9999', 'type="tel" maxlength="140"');
        body=adminForm()?formSection('Identificação escolar',identification)+formSection('Transporte',transport)+formSection('Família e contato',contacts):identification+transport+contacts;
      }
      if(type==='user')body=field('nome','Nome completo',item.nome,'Nome do usuário','required')
        +field('email','E-mail cadastrado',item.email,'voce@exemplo.com','type="email" maxlength="254" required autocapitalize="none"'+(edit&&item.email?' readonly':''))
        +`<div class="field"><label for="f_perfil">${fieldLabel('Perfil de acesso','required')}</label><select name="perfil" id="f_perfil" data-cascade="yes" required><option value="secretaria" ${item.perfil==='secretaria'?'selected':''}>Secretaria</option><option value="escola" ${item.perfil==='escola'?'selected':''}>Escola</option><option value="monitor" ${item.perfil==='monitor'?'selected':''}>Monitor</option></select></div>`
        +(item.perfil==='escola'?selectField('escolaId','Escola',schools,item.escolaId,'Selecione uma escola','required'):'')
        +(edit?`<div class="field"><label for="f_ativo">Situação</label><select id="f_ativo" name="ativo"><option value="SIM" ${isActive(item)?'selected':''}>Ativo</option><option value="NAO" ${!isActive(item)?'selected':''}>Inativo</option></select></div>`:'')
        +`<div class="tip">Use o e-mail de uma conta já criada no Authentication do Supabase. Aqui você define o perfil e as permissões. A senha é a mesma dessa conta.</div>`;
      const requirements=type==='student'?'<p class="form-requirements">Só o nome completo é obrigatório. Os demais dados podem ser preenchidos depois.</p>':adminForm()?'<p class="form-requirements">Campos com * são obrigatórios.</p>':'';
      body=`<form id="modalForm" data-form="${E(type)}"${adminForm()?' class="admin-form"':''}>${requirements}<div class="form-grid">${body}</div>${modalActions(false,submit)}</form>`;
    }
  }
  const sheet=m.type==='routePicker'||S.view==='students'&&(['restoreStudent','studentImport'].includes(m.type)||
    role()==='monitor'&&['student','emeiStudent','archiveStudent','replaceBadge','studentBadge'].includes(m.type));
  return `<div class="modal-mask${sheet?' rc-student-sheet':''}" data-act="overlay"><div class="modal ${['scanner','replaceBadge'].includes(m.type)?'':'form-dialog'} ${m.type==='studentImport'?'import-modal':['scanner','absence','routeDay','assign','monitorSetup'].includes(m.type)?'transport-modal':''}" role="dialog" aria-modal="true" aria-labelledby="modalTitle"><div class="modal-head"><div><h2 id="modalTitle" tabindex="-1">${E(title)}</h2><p>${E(sub)}</p></div>${m.mandatory?'':`<button class="icon-btn" data-act="closeModal" type="button" aria-label="Fechar">${icon('close')}</button>`}</div>${body}</div></div>`;
}
function modalActions(mandatory=false,label='Salvar alterações'){return `<div class="modal-actions">${mandatory?'<button class="btn ghost" type="button" data-act="logout">← Voltar ao login</button>':'<button class="btn" type="button" data-act="closeModal">Cancelar</button>'}<button class="btn primary" type="submit" ${S.busy?'disabled aria-busy="true"':''}>${S.busy?'Salvando…':label}</button></div>`;}
function csvCell(value){
  const text=String(value===undefined?'':value);
  const needsLiteral=/^[\s\u200b-\u200f\u2060]*[\t\r\n=+@\-＝＋＠－]/u.test(text);
  const safe=needsLiteral?"'"+text:text;
  return '"'+safe.replace(/"/g,'""')+'"';
}
function exportCSV(what){let headers=[],rows=[];
  if(what==='students'){
    const showAddress = canEdit();
    headers=['Estudante','Código do crachá','Escola','Turma','Rota','Ponto','Responsável','Celular','Ano'];
    if (showAddress) headers.push('Logradouro');
    rows=filteredStudents().map(s=>[s.nome,s.crachaCodigo||'',val('schools',s.escolaId),val('classes',s.turmaId),val('routes',s.rotaId),val('stops',s.pontoId),s.responsavel,s.celular,s.ano,...(showAddress?[s.logradouro||'']:[])]);
  }
  else if(what==='calls'){
    headers=['Estudante','Escola','Rota','Ponto','Data','Sentido','Situação','Registrado em','Origem'];
    const route=boardingRoutes().find(r=>r.id===S.route);
    const {calls,schoolOf,items}=attendanceRoster(route,true);
    rows=schoolGroups(items,schoolOf).flatMap(([schoolId,students])=>students.map(student=>{
      const call=calls.get(student.id);
      return [student.nome,val('schools',schoolId),route.nome,val('stops',call?call.pontoId:student.pontoId),S.day,S.sentido,
        call?.status||'PENDENTE',call?.registradoEm||'',call?.origem||''];
    }));
  }
  else if(what==='routesSummary'){
    const summary=routeSummary();
    const schoolColumns=a('schools').filter(school=>summary.some(row=>routeSchoolIds(row.route).includes(school.id)));
    headers=['Rota','Total de estudantes ativos','Pontos',...schoolColumns.map(school=>school.nome)];
    rows=summary.map(({route,schools,total,points})=>[route.nome,total,points,
      ...schoolColumns.map(column=>schools.find(school=>school.id===column.id)?.count??'')]);
  }
  else if(what==='routes'){
    headers=['Rota','Ano letivo','Escolas atendidas','Motorista','Veículo'];
    rows=a('routes').map(route=>[route.nome,route.ano,routeSchoolNames(route),route.motorista,route.veiculo]);
  }
  else if(what==='users'){headers=['Nome','E-mail','Perfil','Escola','Situação'];rows=a('users').map(u=>[u.nome,u.email||'',u.perfil,val('schools',u.escolaId),u.ativo]);}
  else{const cols={schools:['nome'],classes:['nome','ano','escolaId'],stops:['nome','rotaId','ordem']}[what];if(!cols)return;headers=cols;rows=a(what).map(x=>cols.map(c=>c==='escolaId'?val('schools',x[c]):c==='rotaId'?val('routes',x[c]):x[c]));}
  const text='\ufeff'+[headers,...rows].map(row=>row.map(csvCell).join(';')).join('\r\n');
  const link=document.createElement('a'),url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8;'}));link.href=url;link.download='Rotas_Carbonita_'+what+'_'+S.year+'.csv';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
async function printBadge(id){
  const s=find('students',id);
  if(!s||!canManageStudent(s)||!s.qrToken||!s.crachaCodigo){message('Crachá indisponível para este acesso. Atualize os dados e confira o vínculo do estudante.',true);return;}
  const win=window.open('','_blank','width=465,height=700');
  if(!win){message('Permita janelas para imprimir o crachá.',true);return;}
  const request=loadRequest;
  try{
    const [{badgeDocument}]=await Promise.all([
      loadBadgeDocument(),
      window.loadRotasAsset('QRCodeVendor')
    ]);
    if(win.closed)return;
    const student=find('students',id);
    if(request!==loadRequest||!student?.qrToken||!student.crachaCodigo||!canManageStudent(student)){win.close();return;}
    const svg=window.makeQrSvg('TC:'+student.qrToken);
    const html=badgeDocument(student,svg,{
      school:val('schools',student.escolaId),route:val('routes',student.rotaId),stop:val('stops',student.pontoId)
    },E);
    win.document.open();
    win.document.write(html);
    win.document.close();
  }catch(e){
    win.close();
    throw e;
  }
}
function openModal(type,id,trigger){
  if(role()==='monitor'){
    if(type!=='student')return;
    const student=id?find('students',id):null;
    if(id?(!isActive(student)||(student.rotaId&&!canManageStudent(student))):!canManageStudent())return;
  }
  stopCamera();const key={student:'students',school:'schools',class:'classes',route:'routes',stop:'stops',user:'users'}[type];const old=id?find(key,id):null;
  const draft=old?{...old}:{};if(type==='user'&&!id)draft.perfil='monitor';if(type==='student'&&role()==='escola')draft.escolaId=user().escolaId;
  if(type==='student'&&!id&&role()==='monitor'){
    const routes=a('routes').filter(isActive);
    if(routes.length===1)draft.rotaId=routes[0].id;
  }
  if(type==='route'&&!id){const schools=importSchools();draft.escolaIds=schools.length===1?[schools[0].id]:[];}
  S.modal={type,id:id||null,draft,returnAction:trigger?.dataset.act};render();}
function formData(form){return Object.fromEntries(new FormData(form).entries());}
function openStudentImport() {
  if (!canEdit() || S.busy) return;
  const schools = importSchools();
  const filtered = schools.find(school => school.id === S.filters.school);
  const schoolId = role() === 'escola' ? user().escolaId : filtered?.id || (schools.length === 1 ? schools[0].id : '');
  S.modal = { type: 'studentImport', year: S.year, escolaId: schoolId };
  render();
  window.loadRotasAsset('ImportXlsx').catch(()=>{});
  ($('f_escolaId') || $('studentWorkbook'))?.focus();
}
async function submitStudentImport(form, m) {
  if (S.busy || !canEdit() || m?.type !== 'studentImport' || m.result) return;
  const file = $('studentWorkbook')?.files[0];
  m.error = '';
  if (!m.preview && role() === 'secretaria') m.escolaId = form.elements.escolaId.value;
  S.busy = true;
  render();
  try {
    if (!m.preview) {
      await window.loadRotasAsset('ImportXlsx');
      const workbook = await window.readStudentWorkbook(file);
      m.fileName = file.name;
      m.sheetName = workbook.sheetName;
      m.payload = { escolaId: m.escolaId, year: m.year, rows: workbook.rows };
    }
    const result = await api('importStudents', { ...m.payload, confirmation: m.preview?.confirmation || '' });
    if (result.saved) {
      m.result = result;
      m.payload = null;
      m.preview = null;
      await load();
    } else {
      m.preview = result;
    }
  } catch (error) {
    m.error = error.message || 'Falha na importação.';
    if (/Sessão expirada|Sessão inválida|Usuário desativado/.test(m.error)) warn(error);
  } finally {
    S.busy = false;
    render();
    if (S.modal === m) ($('importSummary') || $('studentWorkbook'))?.focus();
  }
}
async function mutate(action,data,msg='Alterações salvas com sucesso.',onError=warn){
  if(S.busy)return;S.busy=true;
  try{
    const res=await api(action,data);
    if(S.modal){
      await dismissDialog();
      render();
      $('conteudo')?.focus({preventScroll:true});
    }
    S.busy=false;await load();
    const feedback=res.studentName?res.studentName+' · '+(res.status==='PRESENTE'?'Presente':'Ausente'):msg;
    if(feedback)message(feedback);
    return res;
  }
  catch(e){S.busy=false;onError(e);render();return null;}}
function studentSaveError(error){
  const detail=error.message||'';
  if(sessionEnded(detail)){warn(error);return;}
  const form=$('modalForm');
  if(S.modal?.type==='student'&&form?.dataset.form==='student'){
    Object.assign(S.modal.draft,formData(form));
    if(form.elements.namedItem('turnos'))S.modal.draft.turnos=new FormData(form).getAll('turnos');
  }
  const known=error.code==='P0001'||error.code==='42501'||detail==='Sem conexão com o sistema. Confira a internet e tente novamente.';
  message(known?detail:'Não foi possível salvar o estudante. Confira a conexão e tente novamente.',true);
}
function saveStudentForm(form,payload,feedback){
  const submit=form.querySelector('button[type="submit"]');
  submit.disabled=true;
  submit.setAttribute('aria-busy','true');
  submit.textContent='Salvando…';
  return mutate('save',payload,feedback,studentSaveError);
}
async function registerCall(payload){return mutate(S.route===EMEI?'emei:attendance':'attendance',{day:S.day,sentido:S.sentido,...(S.route===EMEI?{turno:'TARDE'}:{routeId:S.route}),...payload},'Chamada registrada.');}
async function dismissDialog(){
  stopCamera();
  S.modal=null;
  const mask=document.querySelector('.modal-mask');
  if(!mask||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const dialog=mask.querySelector('.modal');
  // Continue from the current appearance if the opening animation is interrupted.
  const maskStyle=getComputedStyle(mask);
  const dialogStyle=getComputedStyle(dialog);
  mask.style.setProperty('--dialog-backdrop-opacity',maskStyle.opacity);
  dialog.style.setProperty('--dialog-opacity',dialogStyle.opacity);
  dialog.style.setProperty('--dialog-transform',dialogStyle.transform);
  closingDialog=true;
  mask.inert=true;
  mask.classList.add('is-closing');
  const animations=[...mask.getAnimations(),...dialog.getAnimations()];
  await Promise.allSettled(animations.map(animation=>animation.finished));
  closingDialog=false;
}
async function closeModal(){
  const m=S.modal;
  if(!m||m.mandatory||(m.pending&&m.type!=='scanner')||S.busy)return;
  await dismissDialog();
  render();
  if(m.syncVersion!=null)refreshQueued=true;
  if(refreshQueued)void refresh();
  if (m.returnAction) {
    const trigger = Array.from(document.querySelectorAll('[data-act][data-type]')).find(button =>
      button.dataset.act === m.returnAction && button.dataset.type === m.type &&
      (button.dataset.id || null) === m.id
    );
    trigger?.focus({preventScroll:true});
  }
  if(mobileStudents()&&['studentBadge','replaceBadge','emeiStudent'].includes(m.type)){
    const action={studentBadge:'badge',replaceBadge:'replaceBadge',emeiStudent:'emeiEdit'}[m.type];
    document.querySelector(`#studentResults [data-act="${action}"][data-id="${CSS.escape(String(m.id??m.ordem))}"]`)?.focus({preventScroll:true});
  }
  if(m.type==='studentImport')document.querySelector('[data-act="studentImport"]')?.focus();
  if(m.type==='scanner'){
    document.querySelector(`[data-act="scan"][data-direction="${m.direction}"]`)?.focus();
    refresh();
  }
  if(m.type==='absence'){
    const button=Array.from(document.querySelectorAll('[data-act="absence"]')).find(item=>item.dataset.id===m.alert.id);
    const history=button?.closest('details');
    if(history){history.open=true;syncDisclosure(history);}
    button?.focus();
    refresh();
  }
  if(m.type==='routeDay')document.querySelector('[data-act="routeDay"]')?.focus();
  if(m.type==='mergeRoutes')Array.from(document.querySelectorAll('[data-act="mergeRoutes"]')).find(button=>button.dataset.id===m.id)?.focus();
  if(m.type==='password')document.querySelector(S.view==='profile'?'.monitor-profile [data-act="password"]':'.topright [data-act="password"]')?.focus();
  if(document.activeElement===document.body)$('conteudo')?.focus({preventScroll:true});
}
async function changePassword(form){const d=formData(form);if(d.next!==d.confirm){message('A confirmação não corresponde à nova senha.',true);return;}
  if(S.busy)return;S.busy=true;try{const r=await api('changePassword',d);if(S.data)S.data.user=r.user;if(S.modal)await dismissDialog();S.busy=false;await load(true);message('Sua senha foi atualizada.');}catch(e){S.busy=false;warn(e);render();}}
function logout(signOut=true){
  clearEmei();
  stopCamera();
  archivedStudents=undefined;
  studentPageContext='';
  cancelSyncRequests();
  ++loadRequest;
  S.token='';S.data=null;S.modal=null;S.loading=false;S.loadingVisible=false;S.loadError='';S.menu=false;S.callSchool='';S.callStop='';
  STORE.remove('rc_session');
  render();
  if(signOut)api('logout').catch(()=>{});
}
function canUseLiveCamera(view=window){
  const policy=view.document.permissionsPolicy||view.document.featurePolicy;
  return Boolean(view.navigator.mediaDevices?.getUserMedia&&
    (policy?.allowsFeature?.('camera')??view===view.top));
}
const QR_SCANNER_URL='';
function openScanner(direction){
  if(S.route===EMEI&&(!S.emeiAvailable||!S.emei||S.emei.closed))return;
  const day=S.view==='attendance'?S.day:todayLocal();
  const route=S.route===EMEI?emeiRoute:find('routes',S.route);
  if(!DIRECTION[direction]||!canManageDay(route,day)||day!==todayLocal())return;
  S.sentido=direction;
  S.modal={type:'scanner',routeId:route.id,direction,day,useLive:canUseLiveCamera()};
  nextScan();
}
function nextScan(photo=false){
  const m=S.modal;
  if(m?.type!=='scanner'||m.pending)return;
  if(!photo&&m.cameraPaused){
    if(document.hidden)return;
    m.cameraPaused=false;
    m.error='';
    m.result=null;
    updateScanner(m);
    $('scannerAction')?.focus({preventScroll:true});
    startLiveCamera(m);
    return;
  }
  if(!photo&&m.cameraWindow&&!m.cameraWindow.closed){m.cameraWindow.focus();return;}
  stopCamera();
  m.cameraPaused=false;
  m.mode=!photo&&m.useLive?'live':'photo';
  m.error='';
  m.result=null;
  m.typed='';
  if(!photo&&!m.useLive&&!m.photoOnly){openLiveCameraTab(m);return;}
  render();
  $('scannerAction').focus();
  if(m.mode==='live')startLiveCamera(m);
  else if(photo)$('scannerCapture').click();
}
function chooseScanPhoto(){
  const m=S.modal;
  if(m?.type!=='scanner'||m.pending)return;
  stopCamera();
  m.cameraPaused=false;
  m.mode='photo';
  render();
  $('scannerFile').click();
}
function decodeFrame(source,width,height,canvas,limit){
  const scale=Math.min(1,limit/Math.max(width,height));
  const targetWidth=Math.max(1,Math.round(width*scale));
  const targetHeight=Math.max(1,Math.round(height*scale));
  if(canvas.width!==targetWidth)canvas.width=targetWidth;
  if(canvas.height!==targetHeight)canvas.height=targetHeight;
  const context=canvas.getContext('2d',{willReadFrequently:true});
  context.drawImage(source,0,0,canvas.width,canvas.height);
  const pixels=context.getImageData(0,0,canvas.width,canvas.height);
  return window.jsQR(pixels.data,pixels.width,pixels.height)?.data?.trim()||'';
}
function openLiveCameraTab(m){
  try{
    if(!QR_SCANNER_URL){cameraFallback(m,'O leitor ao vivo está indisponível. Use uma foto do crachá.');return;}
    const url=new URL(QR_SCANNER_URL);
    if(url.protocol!=='https:')throw Error('O leitor precisa de um endereço HTTPS.');
    const channel=Array.from(window.crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
    url.hash=new URLSearchParams({channel}).toString();
    const tab=window.open(url.href,'_blank');
    if(!tab){cameraFallback(m,'O navegador bloqueou a abertura do leitor. Permita a nova aba ou use uma foto do crachá.');return;}
    m.cameraWindow=tab;
    m.mode='live';
    const reader={connected:false,request:0,lastRequest:0,send(type,data={}){
      tab.postMessage({type,channel,...data},url.origin);
    }};
    m.reader=reader;
    reader.receive=event=>{
      if(S.modal!==m||m.cameraWindow!==tab)return;
      const data=event.data;
      if(event.source!==tab||event.origin!==url.origin||data?.channel!==channel)return;
      if(data.type==='rotas-qr:ready'){
        window.clearTimeout(reader.timeout);
        reader.connected=true;
        reader.send('rotas-qr:connected');
        return;
      }
      if(!reader.connected)return;
      if(data.type==='rotas-qr:close'){
        stopCamera();
        m.mode='photo';
        render();
        $('scannerAction')?.focus();
        return;
      }
      if(data.type!=='rotas-qr:read'||!Number.isSafeInteger(data.request)||data.request<=reader.lastRequest||typeof data.code!=='string'||data.code.length>200)return;
      if(m.pending){reader.send('rotas-qr:result',{request:data.request,status:'error'});return;}
      reader.request=reader.lastRequest=data.request;
      saveScan(m,data.code);
    };
    window.addEventListener('message',reader.receive);
    reader.timeout=window.setTimeout(()=>{
      if(S.modal===m&&m.reader===reader&&!reader.connected)cameraFallback(m,'Não foi possível conectar ao leitor ao vivo. Abra o leitor novamente ou use uma foto.');
    },14000);
    render();
  }catch(e){stopCamera();cameraFallback(m);}
}
async function startLiveCamera(m){
  if(S.modal!==m||m.live||document.hidden)return;
  const live={stream:null,timer:null};
  m.live=live;
  const reader=window.loadRotasAsset('QRReader');
  reader.catch(()=>{});
  const isCurrent=()=>S.modal===m&&m.live===live;
  try{
    m.error='';
    const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    if(!isCurrent()){stream.getTracks().forEach(track=>track.stop());return;}
    live.stream=stream;
    const video=$('qrVideo');
    video.srcObject=stream;
    await video.play();
    if(!isCurrent())return;
    try{await reader;}
    catch(e){if(isCurrent())cameraFallback(m,e.message);return;}
    if(!isCurrent())return;
    const canvas=document.createElement('canvas');
    updateScanner(m);
    let lastCode='', clearFrames=0;
    let lastFrameTime=-1;
    function scan(){
      if(!isCurrent()||document.hidden)return;
      live.timer=setTimeout(scan,400);
      if(m.pending||$('scannerManual')?.open||video.readyState<2||!video.videoWidth)return;
      if(video.currentTime===lastFrameTime)return;
      lastFrameTime=video.currentTime;
      try{
        const code=decodeFrame(video,video.videoWidth,video.videoHeight,canvas,900);
        if(!code){
          if(++clearFrames>=3)lastCode='';
          return;
        }
        clearFrames=0;
        if(code===lastCode)return;
        lastCode=code;
        saveScan(m,code);
      }catch(e){cameraFallback(m);}
    }
    scan();
  }catch(e){
    if(isCurrent())cameraFallback(m);
  }
}
function cameraFallback(m,error){
  stopCamera();
  m.useLive=false;
  m.photoOnly=!QR_SCANNER_URL;
  m.mode='photo';
  m.result=null;
  m.error=error||'A câmera ao vivo não abriu no painel. Abra o leitor ao vivo ou escolha uma foto do crachá.';
  if(!$('scannerNotice')){
    render();
    $('scannerNotice')?.focus({preventScroll:true});
  }else updateScanner(m);
}
function stopCamera(){
  const m=S.modal;
  if(!m)return;
  if(m.live){
    clearTimeout(m.live.timer);
    m.live.stream?.getTracks().forEach(track=>track.stop());
    m.live=null;
    const video=$('qrVideo');
    if(video)video.srcObject=null;
  }
  if(m.reader){
    window.removeEventListener('message',m.reader.receive);
    window.clearTimeout(m.reader.timeout);
    m.reader=null;
  }
  const cameraWindow=m.cameraWindow;
  if(cameraWindow){
    m.cameraWindow=null;
    if(!cameraWindow.closed)cameraWindow.close();
  }
}
function discardScanner(){
  if(S.modal?.type!=='scanner')return;
  stopCamera();
  S.modal=null;
}
function pauseLiveCamera(){
  const m=S.modal;
  if(m?.type!=='scanner'||!m.live)return;
  stopCamera();
  m.cameraPaused=true;
  if($('scannerNotice'))updateScanner(m);
}
async function readPhoto(file){
  await window.loadRotasAsset('QRReader');
  const url=URL.createObjectURL(file);
  try{
    const image=new Image();
    await new Promise((resolve,reject)=>{
      image.onload=resolve;
      image.onerror=()=>reject(Error('Não foi possível abrir a foto. Tire outra foto do crachá.'));
      image.src=url;
    });
    return decodeFrame(image,image.naturalWidth,image.naturalHeight,document.createElement('canvas'),1600);
  }finally{
    URL.revokeObjectURL(url);
  }
}
async function scanPhoto(file){
  const m=S.modal;
  if(!file||m?.type!=='scanner'||m.pending)return;
  stopCamera();
  m.cameraPaused=false;
  m.mode='photo';
  m.pending='Lendo o crachá…';
  m.result=null;
  m.error='';
  updateScanner(m);
  try{
    const code=await readPhoto(file);
    if(S.modal===m)await saveScan(m,code);
  }catch(e){
    if(S.modal===m){m.pending='';m.error=e.message;updateScanner(m);}
  }
}
const SCANNER_FAILURE_REASONS=new Map([
  ['Este crachá não pertence à rota selecionada.','wrong-route'],
  ['Este crachá não pertence a rota selecionada.','wrong-route'],
  ['Crachá não vinculado a um estudante ativo.','inactive-badge'],
  ['Este QR não é um crachá do Rotas Carbonita.','invalid-badge'],
  ['A leitura do crachá registra embarques na data de hoje.','wrong-day'],
  ['Selecione uma data válida, até hoje.','wrong-day'],
  ['Selecione uma rota ativa do ano letivo da chamada.','inactive-route'],
  ['Monitor não autorizado para esta rota.','route-access'],
  ['Apenas Monitor e Secretaria podem registrar o transporte.','route-access'],
  ['Já existe uma chamada para este estudante no mesmo dia e sentido.','existing-call']
]);
function updateScanner(m){
  const reader=m.reader;
  if(reader){
    if(reader.request&&!m.pending){
      const status=m.error?'error':m.result?.duplicate?'duplicate':'saved';
      const reason=m.error&&SCANNER_FAILURE_REASONS.get(m.error.trim().replace(/^(?:(?:Error|Erro|Exception):\s*)+/i,''));
      reader.send('rotas-qr:result',{request:reader.request,status,...(reason?{reason}:{})});
      reader.request=0;
    }
    return;
  }
  const notice=$('scannerNotice');
  const live=m.mode==='live';
  const frame=notice.previousElementSibling;
  if(live!==frame.classList.contains('scanner-live')){
    frame.outerHTML=scannerFrame(live);
  }
  if($('scannerAction').dataset.act!==scannerActionType(m,live)){
    const actions=$('scannerAction').parentElement;
    const focused=actions.contains(document.activeElement)?document.activeElement:null;
    actions.outerHTML=scannerActions(m,live);
    if(focused){
      const primary=$('scannerAction');
      const replacement=focused.id===primary.id?primary:
        [...primary.parentElement.children].find(button=>button.dataset.act===focused.dataset.act);
      (replacement||primary).focus({preventScroll:true});
    }
  }
  const state=scannerNoticeState(m);
  notice.dataset.state=state;
  notice.innerHTML=scannerNoticeText(m,state);
  notice.scrollTop=0;
  $('scannerAction').textContent=scannerActionLabel(m,live);
  const pending=Boolean(m.pending);
  if(pending&&notice.closest('.modal').contains(document.activeElement)&&
      document.activeElement.matches('.scanner-body button'))notice.focus({preventScroll:true});
  for(const button of document.querySelectorAll('.scanner-body button')){
    button.disabled=pending;
  }
  $('modalForm').querySelector('button[type="submit"]').setAttribute('aria-busy',String(pending&&Boolean(m.typed)));
  if(!live&&!pending&&!$('scannerManual').contains(document.activeElement))notice.focus({preventScroll:true});
}
async function saveScan(m,code,typed=false){
  if(S.modal!==m||m.pending==='Registrando embarque…')return;
  if(typed){
    stopCamera();
    m.cameraPaused=false;
    m.mode='photo';
  }
  m.result=null;
  m.error='';
  if(typed&&/^RC[2-9A-HJ-NP-Z]{8}$/.test(badgeSearchKey(code)))code=badgeSearchKey(code).replace(/^RC(.{4})(.{4})$/,'RC-$1-$2');
  if((!code.startsWith('TC:')&&!(typed&&/^RC-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(code)))||code.length<4||code.length>200){
    m.pending='';
    m.error=code?'Este QR não é um crachá do Rotas Carbonita.':'QR Code não encontrado. Enquadre o crachá e tente de novo.';
    updateScanner(m);
    return;
  }
  m.pending='Registrando embarque…';
  updateScanner(m);
  try{
    const result=await api(m.routeId===EMEI?'emei:attendance':'attendance',{day:m.day,...(m.routeId===EMEI?{turno:'TARDE'}:{routeId:m.routeId}),sentido:m.direction,qr:code,typed});
    if(S.modal!==m)return;
    m.result=result;
    if(m.routeId===EMEI&&result.call)S.emei.calls=[...(S.emei.calls||[]).filter(call=>call.id!==result.call.id),result.call]; else if(result.call?.data===S.data.day)S.data.calls=[...a('calls').filter(call=>call.id!==result.call.id),result.call];
  }catch(e){
    if(S.modal!==m)return;
    const detail=e?.message||String(e);
    if(sessionEnded(detail)){warn(e);return;}
    const reason=SCANNER_FAILURE_REASONS.get(detail.trim().replace(/^(?:(?:Error|Erro|Exception):\s*)+/i,''));
    if(reason==='route-access'||reason==='inactive-route'){
      void closeModal();
      warn(e);
      return;
    }
    m.error=detail;
  }finally{
    if(S.modal===m){m.pending='';updateScanner(m);}
  }
}
async function handleClick(e){const b=e.target.closest('[data-act]');if(!b)return;const act=b.dataset.act,id=b.dataset.id,type=b.dataset.type;
  if(closingDialog||(S.modal&&S.busy))return;
  if(act==='pickRoute'&&role()==='monitor'&&mobileMonitorDock.matches){
    S.modal={type:'routePicker',returnAction:act,id:null};render();return;
  }
  if(act==='selectRoute'&&S.modal?.type==='routePicker'){
    await closeModal();
    const select=$('callRoute');
    if(select&&select.value!==id&&Array.from(select.options).some(option=>option.value===id)){
      select.value=id;
      select.dispatchEvent(new Event('change',{bubbles:true}));
    }
    return;
  }
  if(act==='callFilters'){
    S.callFiltersOpen=b.getAttribute('aria-expanded')!=='true';
    b.setAttribute('aria-expanded',String(S.callFiltersOpen));
    return;
  }
  if(act==='callTrip'){
    const select=$('callDirection');
    if(select.value!==b.dataset.direction){
      select.value=b.dataset.direction;
      select.dispatchEvent(new Event('change',{bubbles:true}));
    }
    return;
  }
  if (act === 'studentImport') { openStudentImport(); return; }
  if (act === 'resetStudentImport' && S.modal?.type === 'studentImport') {
    const { year, escolaId } = S.modal;
    S.modal = { type: 'studentImport', year, escolaId };
    render();
    $('studentWorkbook')?.focus();
    return;
  }
  if(act==='overlay'){if(e.target===b)await closeModal();return;}
  if(act==='menu'){S.menu=!S.menu;render();$('portalMenu')?.focus({preventScroll:true});return;}
  if(act==='nav'){
    if (b.dataset.view === S.view && !S.menu) return;
    if(role()==='monitor'&&mobileMonitorDock.matches)$('toast')?.querySelectorAll('.toast:not(.error)').forEach(t=>t.remove());
    stopCamera();S.view=b.dataset.view;S.menu=false;S.modal=null;
    const day=todayLocal();
    if(role()==='monitor'&&S.view==='dashboard'&&S.data.day!==day){
      S.day=day;load(true);
    }else render();
    void loadArchivedStudents();
    window.scrollTo(0,0);$('conteudo')?.focus({preventScroll:true});return;
  }
  if(act==='todayCalls'){
    S.view='attendance';S.menu=false;S.day=todayLocal();load(true);
    window.scrollTo(0,0);$('conteudo')?.focus({preventScroll:true});return;
  }
  if(act==='refresh'){if(S.loading&&hasSnapshot())return;if(await load(true))message('Dados atualizados.');return;}
  if(act==='logout'){await logout();return;}
  if(act==='password'){S.modal={type:'password',mandatory:false};render();$('modalTitle')?.focus();return;}
  if(act==='new'){openModal(type,null,b);return;}
  if(act==='monitorSetup'){await openMonitorSetup();return;}
  if(act==='edit'){openModal(type,id,b);return;}
  if(act==='routeStudents'){
    S.filters={search:'',school:'',route:id,stop:''};S.view='students';S.menu=false;render();
    window.scrollTo(0,0);$('conteudo')?.focus({preventScroll:true});return;
  }
  if(act==='mergeRoutes'){
    if(role()!=='secretaria'||!isActive(find('routes',id)))return;
    S.modal={type:'mergeRoutes',id};render();$('f_secondaryId')?.focus();return;
  }
  if(act==='closeModal'){await closeModal();return;}
  if(act==='badge'&&mobileStudents()){
    const student=find('students',id);
    if(!student||!canManageStudent(student)||!student.qrToken||!student.crachaCodigo)return;
    S.modal={type:'studentBadge',id};render();return;
  }
  if(act==='printStudentBadge'&&S.modal?.type==='studentBadge'){
    await printBadge(S.modal.id);return;
  }
  if(act==='badge'){await printBadge(id);return;}
  if(act==='replaceBadge'){const student=find('students',id);if(!student||!canManageStudent(student)||!student.crachaCodigo||!isActive(student))return;stopCamera();S.modal={type:'replaceBadge',id,currentCode:student.crachaCodigo};render();return;}
  if(act==='archiveStudent'){
    const student=find('students',id);
    if(role()!=='monitor'||!student||!canManageStudent(student))return;
    S.modal={type:'archiveStudent',id,studentName:student.nome,year:String(S.year),
      routeId:student.rotaId||'',schoolId:student.escolaId||'',reason:'',description:'',returnAction:act};
    render();
    return;
  }
  if(act==='retryArchivedStudents'&&archiveView()!=='active'){
    const loading=loadArchivedStudents(true);updateStudentResults();await loading;return;
  }
  if(act==='restoreStudent'&&role()==='secretaria'&&archiveView()!=='active'){
    const student=currentArchive()?.rows?.find(row=>row.id===id);
    if(!student)return;
    S.modal={type:'restoreStudent',id,studentName:student.nome,year:String(S.year),archiveId:student.archiveId,
      routeId:student.rotaId||'',schoolId:student.escolaId||'',reason:'',returnAction:act};
    render();return;
  }
  if(act==='assign'){
    const monitor=find('users',id);
    if(role()!=='secretaria'||monitor?.perfil!=='monitor'||!isActive(monitor))return;
    const routeIds=a('assignments').filter(item=>item.usuarioId===id).map(item=>item.rotaId);
    S.modal={type:'assign',id,routeIds};render();
    $('modalForm')?.querySelector('input,button')?.focus();
    return;
  }
  if(act==='absence'){
    const alert=(S.route===EMEI?(S.emei?.absenceAlerts||[]).map(x=>({...x,id:x.estudanteId+'|'+x.inicio,rotaId:EMEI})):a('absenceAlerts')).find(item=>item.id===id);
    if(!alert)return;
    S.modal={type:'absence',alert,draftReason:alert.motivo};render();$('absenceReason')?.focus();return;
  }
  if(act==='routeDay'){
    const route=S.route===EMEI?emeiRoute:find('routes',S.route),day=b.dataset.day;
    if(!canManageDay(route,day))return;
    S.modal={type:'routeDay',routeId:route.id,day,closed:routeDayClosed(route.id,day)};
    render();
    $('modalForm')?.querySelector('button')?.focus();
    return;
  }
  if(act==='newYear'){S.modal={type:'year'};render();$('modalTitle')?.focus();return;}
  if(act==='print'){stopCamera();window.print();return;}
  if(act==='export'){exportCSV(b.dataset.what);return;}
  if(act==='resetFilters'){
    const wasEmei=S.filters.route===EMEI;
    S.filters={search:'',school:'',route:'',stop:''};
    if(wasEmei)paintSnapshot();
    else{syncStudentFilters();updateStudentResults();}
    return;
  }
  if(act==='studentPage'){
    studentPage+=Number(b.dataset.step);
    updateStudentResults();
    $('studentResultsTitle')?.focus();
    return;
  }
  if(act==='disable'){
    if(!confirm('Desativar este registro? Estudantes e referências vinculadas poderão impedir a operação.'))return;
    await mutate('disable',{type,id},'Registro desativado.');return;
  }
  if(act==='emeiEdit'){try{const draft=await api('emei:manage',{action:'studentGet',payload:{ordem:Number(id)}});S.modal={type:'emeiStudent',ordem:Number(id),draft};render();$('modalTitle')?.focus();}catch(e){warn(e);}return;}
  if(act==='emeiLink'||act==='emeiAdd'){const studentId=$('emeiStudent')?.value,ordem=Number($('emeiPending')?.value);if(!studentId||(act==='emeiLink'&&!ordem)){message('Selecione o cadastro e, para vincular, a linha pendente.',true);return;}await mutate('emei:manage',{action:act==='emeiLink'?'link':'add',payload:{ordem,studentId}},'Aluno incluído.');return;}
  if(act==='emeiRemove'){if(!window.confirm('Remover este aluno da lista EMEI — Tarde? Os registros anteriores serão preservados.'))return;await mutate('emei:manage',{action:'remove',payload:{studentId:id}},'Aluno removido da lista.');return;}
  if(act==='mark'){await registerCall({studentId:id,status:b.dataset.status});return;}
  if(act==='scan'){openScanner(b.dataset.direction);return;}
  if(act==='scanNext'){nextScan();return;}
  if(act==='scanPhoto'){nextScan(true);return;}
  if(act==='scanFile'){chooseScanPhoto();return;}
}
async function handleSubmit(e){const form=e.target;e.preventDefault();
  if (S.busy || closingDialog || !form.isConnected) return;
  if(form.id==='loginForm'){
    S.busy=true;
    const x=formData(form);
    const error=form.querySelector('#loginError');
    const submit=form.querySelector('.auth-submit');
    if(mobileMonitorDock.matches){
      error.textContent='';
      form.setAttribute('aria-busy','true');
      submit.disabled=true;
      submit.firstElementChild.firstChild.nodeValue='Entrando…';
    }else render();
    try{
      const r=await api('login',x);
      S.token='authenticated';
      
      S.busy=false;
      if(r.user&&(r.user.trocarSenha==='SIM'||r.user.exigeTroca)){
        S.data={user:r.user};
        S.modal={type:'password',mandatory:true};
        render();
        return;
      }
      await load();
    }catch(err){
      S.busy=false;
      if(!S.token&&mobileMonitorDock.matches&&form.isConnected){
        form.setAttribute('aria-busy','false');
        submit.disabled=false;
        submit.firstElementChild.firstChild.nodeValue='Entrar';
        error.textContent=err.message||String(err);
        return;
      }
      warn(err);
      render();
    }
    return;
  }
  if(form.id!=='modalForm')return;const what=form.dataset.form;
  if(what==='password'){await changePassword(form);return;}
  if (what === 'studentImport') { await submitStudentImport(form, S.modal); return; }
  const x=formData(form),m=S.modal;if(!m)return;
  if(what==='restoreStudent'&&m.type==='restoreStudent'){
    if(S.busy||role()!=='secretaria'||String(S.year)!==m.year)return;
    m.reason=(x.reason||'').trim();
    if(!m.reason){message('Informe o motivo da recuperação.',true);return;}
    const submit=form.querySelector('button[type="submit"]');
    submit.disabled=true;submit.setAttribute('aria-busy','true');
    await mutate('restoreStudent',{studentId:m.id,year:m.year,archiveId:m.archiveId,
      routeId:m.routeId,schoolId:m.schoolId,reason:m.reason},'Aluno restaurado.');
    return;
  }
  if(what==='archiveStudent'&&m.type==='archiveStudent'){
    if(S.busy||role()!=='monitor'||String(S.year)!==m.year)return;
    m.reason=x.reason;
    m.description=(x.description||'').trim();
    if(!ARCHIVE_STUDENT_REASONS.some(([reason])=>reason===m.reason)||m.reason==='outro'&&!m.description){
      message('Selecione um motivo e informe uma descrição quando necessário.',true);
      return;
    }
    const submit=form.querySelector('button[type="submit"]');
    submit.disabled=true;
    submit.setAttribute('aria-busy','true');
    await mutate('archiveStudent',{studentId:m.id,year:m.year,routeId:m.routeId,schoolId:m.schoolId,
      reason:m.reason,description:m.description},'Aluno excluído das listas ativas.');
    return;
  }
  if(what==='replaceBadge'){
    const student=find('students',m.id);
    if(!student||!canManageStudent(student))return;
    const result=await mutate('replaceBadge',{studentId:m.id,currentCode:m.currentCode},'Crachá antigo cancelado. Abra Crachá QR para imprimir o novo.');
    if(result){const student=find('students',m.id);if(student)Object.assign(student,{crachaCodigo:result.crachaCodigo,qrToken:result.qrToken});render();}
    return;
  }
  if(what==='monitorSetup'){
    m.routeIds=Object.fromEntries(m.plan.groups.map(group=>[group.key,x['route_'+group.key]]));
    m.schoolIds=Object.fromEntries(m.plan.groups.map(group=>[group.key,new FormData(form).getAll('schools_'+group.key)]));
    const missing=m.plan.groups.find(group=>!m.routeIds[group.key]&&!m.schoolIds[group.key].length);
    if(missing){message('Selecione as escolas atendidas pela rota '+missing.nome+'.',true);return;}
    const result=await mutate('setupMonitors',{year:m.year,routeIds:m.routeIds,schoolIds:m.schoolIds},'Rotas e pontos configurados: Elenice em Leites; Leticia e Carla em Simão.');
    if(result?.warnings?.length)message(result.warnings.join(' '),true);
    return;
  }
  if(what==='scannerCode'){
    if(m.pending)return;
    m.typed=x.code.trim();
    await saveScan(m,m.typed,true);
    return;
  }
  if(what==='emeiStudent'){await mutate('emei:manage',{action:'studentSave',payload:{ordem:m.ordem,item:x}},'Dados salvos.');return;}
  if(what==='routeDay'){
    const r=await mutate(m.routeId===EMEI?'emei:setRouteDay':'setRouteDay',{...(m.routeId===EMEI?{turno:'TARDE'}:{routeId:m.routeId}),day:m.day,closed:!m.closed},'');
    if(r&&r.closed&&a('absenceAlerts').some(item=>!item.motivo&&item.rotaId===m.routeId))$('absenceTitle')?.focus();
    return;
  }
  if(what==='absence'){
    m.draftReason=x.reason;
    const alert=m.alert;
    const r=await mutate(alert.rotaId===EMEI?'emei:saveAbsence':'saveAbsence',{studentId:alert.estudanteId,...(alert.rotaId===EMEI?{turno:'TARDE'}:{routeId:alert.rotaId}),start:alert.inicio,revision:alert.revisao,reason:x.reason},'Motivo registrado.');
    if(r)$('absenceTitle')?.focus();
    else $('absenceReason')?.focus();
    return;
  }
  if(what==='year'){if(!/^20\d{2}$/.test(x.year)){message('Ano inválido.',true);return;}const r=await mutate('createYear',{year:x.year},'Novo ano letivo criado.');if(r){S.year=x.year;await load();}return;}
  if(what==='assign'){
    syncAssignmentForm(form);
    if(m.routeIds.length>2)return;
    await mutate('setAssignments',{userId:m.id,routeIds:m.routeIds,year:S.year},'Rotas do monitor atualizadas.');
    return;
  }
  if(what==='mergeRoutes'){
    m.secondaryId=x.secondaryId;
    await mutate('mergeRoutes',{primaryId:m.id,secondaryId:x.secondaryId},'Rotas unificadas.');
    return;
  }
  if(what==='route'&&role()==='secretaria'){
    x.escolaIds=new FormData(form).getAll('escolaIds');
    if(!x.escolaIds.length){message('Selecione as escolas atendidas pela rota.',true);form.querySelector('input[name="escolaIds"]')?.focus();return;}
  }
  x.id=m.id||'';
  if(what==='student'&&S.data?.studentRegistrationVersion!==1){
    message('O cadastro de estudantes está aguardando uma atualização. Avise a Secretaria e tente novamente.',true);
    return;
  }
  if(what==='student'&&role()==='monitor'&&m.id&&!canManageStudent(find('students',m.id))){
    const student=find('students',m.id);
    if(!student)return;
    const routes=a('routes').filter(route=>isActive(route)&&routeSchoolIds(route).includes(student.escolaId));
    const allowed=routes.some(route=>route.id===x.rotaId);
    const point=a('stops').find(stop=>stop.id===x.pontoId&&stop.rotaId===x.rotaId&&isActive(stop));
    const sameInactivePoint=student.rotaId===x.rotaId&&student.pontoId===x.pontoId;
    if(!allowed||x.pontoId&&!point&&!sameInactivePoint){message('Selecione uma rota autorizada e, se informar um ponto, escolha um ponto dessa rota.',true);return;}
    m.draft={...m.draft,...x};
    const moved=student.rotaId!==x.rotaId;
    const changedPoint=student.pontoId!==x.pontoId;
    if(!moved&&!changedPoint){message('Nenhuma alteração foi feita.');await closeModal();return;}
    const feedback=moved?(student.rotaId?'Rota do estudante alterada.':'Estudante vinculado à rota.'):'Ponto de embarque atualizado.';
    await saveStudentForm(form,{type:'student',year:student.ano,item:{id:m.id,rotaId:x.rotaId,pontoId:x.pontoId}},feedback);
    return;
  }
  if(what==='student'){
    x.nome=x.nome?.trim();
    if(!x.nome){message('Informe o nome completo do estudante.',true);form.elements.nome?.focus();return;}
    x.turnos=new FormData(form).getAll('turnos');
    m.draft={...m.draft,...x};
    if(m.id){
      const previous=find('students',m.id);
      if(!previous)return;
      for(const [key,value] of Object.entries(x)){
        if(key==='id')continue;
        const original=previous[key];
        if(key==='turnos'?value.join(',')===(original||[]).join(','):value===String(original??''))delete x[key];
      }
    }
    for(const key of ['escolaId','rotaId','pontoId']){
      if(key in x)x[key]=x[key]||null;
    }
    if(role()==='escola')x.escolaId=user().escolaId;
    if(!m.id)m.requestId??=crypto.randomUUID();
    await saveStudentForm(form,{type:'student',year:S.year,item:x,...(m.requestId?{requestId:m.requestId}:{})},
      m.id?'Alterações salvas com sucesso.':'Estudante cadastrado.');
    return;
  }
  if(what==='route'||what==='class'){x.ano=S.year;if(role()==='escola')x.escolaId=user().escolaId;}
  if(what==='user'){if(m.id)x.id=m.id;await mutate('createUser',{item:x},'Usuário cadastrado ou atualizado.');return;}
  await mutate('save',{type:what,year:S.year,item:x});
}
function handleChange(e){const target=e.target,id=target.id;
  if(id==='f_archiveStatus'&&role()==='secretaria'&&S.view==='students'){
    S.filters.archiveStatus=target.value;
    updateStudentResults();
    void loadArchivedStudents();
    return;
  }
  if(id==='f_reason'&&S.modal?.type==='archiveStudent'){
    const field=$('archiveDescription'), other=target.value==='outro';
    $('archiveStudentDescription').hidden=!other;
    field.disabled=!other;
    field.required=other;
    return;
  }
  if(id==='scannerCapture'||id==='scannerFile'){
    const file=target.files[0];
    target.value='';
    scanPhoto(file).catch(warn);return;
  }
  if(S.modal?.type==='assign'&&target.name==='routeId'){syncAssignmentForm($('modalForm'));return;}
  if(id==='yearSelect'){discardScanner();S.year=target.value;S.filters={search:'',school:'',route:'',stop:''};S.route='';S.callSchool='';S.callStop='';load(true);return;}
  if(id==='filterSchool'){
    const schoolId=target.value;
    S.filters.school=schoolId;
    const routeIds=new Set(studentRoutes(schoolId).map(route=>route.id));
    const wasEmei=S.filters.route===EMEI;
    if(!routeIds.has(S.filters.route))S.filters.route='';
    if(!routeIds.has(find('stops',S.filters.stop)?.rotaId))S.filters.stop='';
    if(wasEmei&&S.filters.route!==EMEI){paintSnapshot();return;}
    syncStudentFilters();updateStudentResults();return;
  }
  if(id==='filterRoute'){S.filters.route=target.value;S.filters.stop='';if(target.value===EMEI){loadEmei().then(()=>paintSnapshot()).catch(warn);return;}paintSnapshot();return;}
  if(id==='filterStop'){S.filters.stop=target.value;updateStudentResults();return;}
  if(id==='filterShift'){S.filters.shift=target.value;updateStudentResults();return;}
  if(id==='callDirection'){
    S.sentido=target.value;
    // Mantém o controle montado durante paintSnapshot para animar o indicador.
    document.querySelectorAll('.rc-trip button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.direction===S.sentido)));
    discardScanner();paintSnapshot();return;
  }
  if(id==='callRoute'){S.route=target.value;S.callSchool='';S.callStop='';discardScanner();if(S.route===EMEI){loadEmei().then(()=>paintSnapshot()).catch(warn);return;}paintSnapshot();return;}
  if(id==='callSchool'){S.callSchool=target.value;paintSnapshot();return;}
  if(id==='callStop'){S.callStop=target.value;paintSnapshot();return;}
  if(id==='callDay'){S.day=target.value||todayLocal();discardScanner();load(true);return;}
  if(target.dataset.cascade&&S.modal){
    const form=$('modalForm');if(!form)return;
    const draft={...S.modal.draft,...formData(form)};
    if(form.elements.namedItem('turnos'))draft.turnos=new FormData(form).getAll('turnos');
    if(target.name==='escolaId'){
      if(draft.escolaId&&!routeSchoolIds(find('routes',draft.rotaId)).includes(draft.escolaId)){draft.rotaId='';draft.pontoId='';}
    }
    if(target.name==='rotaId')draft.pontoId='';
    S.modal.draft=draft;render();$(id)?.focus({preventScroll:true});
  }
}
let studentSearchTimer;
function queueStudentSearch(e) {
  const input = e.target;
  if (input.id !== 'searchStudents' || e.isComposing) return;
  S.filters.search = input.value;
  clearTimeout(studentSearchTimer);
  studentSearchTimer = setTimeout(updateStudentResults,120);
}
document.addEventListener('click',e=>{handleClick(e).catch(warn);});
document.addEventListener('submit', async e => {
  const request = handleSubmit(e);
  const button = e.submitter || e.target.querySelector('button[type="submit"]');
  const showPending = S.busy && !closingDialog && button?.isConnected && !button.disabled;
  if (showPending) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  }
  try {
    await request;
  } catch (error) {
    warn(error);
  } finally {
    if (showPending && button.isConnected) {
      button.removeAttribute('aria-busy');
      button.disabled = false;
    }
  }
});
document.addEventListener('change',handleChange);
document.addEventListener('input',queueStudentSearch);
document.addEventListener('compositionend',queueStudentSearch);

const visualViewport = window.visualViewport;
function syncDialogViewport() {
  const style = document.documentElement.style;
  // Pinch-zoom uses the normal layout viewport.
  if (visualViewport.scale !== 1) {
    style.removeProperty('--dialog-viewport-height');
    style.removeProperty('--dialog-viewport-top');
    return;
  }
  style.setProperty('--dialog-viewport-height', `${visualViewport.height}px`);
  style.setProperty('--dialog-viewport-top', `${visualViewport.offsetTop}px`);
}
if (visualViewport) {
  visualViewport.addEventListener('resize', syncDialogViewport);
  visualViewport.addEventListener('scroll', syncDialogViewport);
  syncDialogViewport();
}
document.addEventListener('keydown',e=>{
  if(e.key==='Tab'&&S.modal?.type==='scanner'&&!closingDialog){
    const dialog=$('scannerNotice')?.closest('.modal');
    const stops=dialog&&[...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled):not([type="file"]),summary')]
      .filter(control=>!control.closest('[inert]')&&control.getClientRects().length&&
        (!control.closest('details:not([open])')||control.matches('details > summary')));
    if(stops?.length){
      const index=stops.indexOf(document.activeElement);
      const next=index<0?(e.shiftKey?stops.length-1:0):
        (index+(e.shiftKey?-1:1)+stops.length)%stops.length;
      e.preventDefault();
      stops[next].focus();
    }
    return;
  }
  if(e.key==='Tab'&&S.modal&&!closingDialog){
    const dialog=document.querySelector('.form-dialog');
    if(dialog){
      const controls=[...dialog.querySelectorAll('button, input, select, textarea, a[href], summary, [tabindex]')]
        .filter(control=>control.tabIndex>=0&&!control.matches(':disabled')&&control.getClientRects().length&&
          !control.closest('[inert]')&&(!control.closest('details:not([open])')||control.matches('details > summary')));
      const first=controls[0], last=controls.at(-1), active=document.activeElement;
      const fromTitle=active===$('modalTitle');
      if(!first||!dialog.contains(active)||(e.shiftKey&&(active===first||fromTitle))||(!e.shiftKey&&active===last)){
        e.preventDefault();
        (e.shiftKey?last||$('modalTitle'):first||$('modalTitle'))?.focus();
      }
    }
  }
  if(e.key!=='Escape'||closingDialog)return;
  if(S.modal&&!S.modal.mandatory)closeModal().catch(warn);
  else if(!S.modal&&S.menu){
    S.menu=false;
    render();
    $('portalMenu')?.focus({preventScroll:true});
  }
});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)pauseLiveCamera();
  else refresh();
});
window.addEventListener('pagehide',()=>{
  pauseLiveCamera();
  stopCamera();
});
if(S.token)load();else render();
})();

}

// ============================================================================
// 5. INICIALIZAÇÃO DA INTERFACE
// ============================================================================
// O script usa defer no HTML; os elementos já existem quando a inicialização começa.
void initializeRotas();
})();

document.addEventListener('input',e=>{if(e.target.id==='emeiSearch'){const q=e.target.value.trim().toLocaleLowerCase('pt-BR');for(const o of document.querySelectorAll('#emeiStudent option'))if(o.value)o.hidden=!o.textContent.toLocaleLowerCase('pt-BR').includes(q);document.querySelector('#emeiStudent').value='';}if(e.target.id==='emeiFilter'){const q=e.target.value.trim().toLocaleLowerCase('pt-BR');for(const row of document.querySelectorAll('#emeiLinked [data-emei-name]'))row.hidden=!row.dataset.emeiName.toLocaleLowerCase('pt-BR').includes(q);}});
