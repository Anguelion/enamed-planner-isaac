(function initAppLoader(){
  'use strict';

  const SUPABASE_URL='https://wbxzptiacftymhvfkiyx.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY='sb_publishable_XrBwqjkwlt4Mb4rdmE-xVw_7Vt3euvP';
  const SUPABASE_CLIENT_KEY='__SOQUEROMED_SUPABASE_CLIENT__';
  const VERSION='20270101-1';
  const isLocal=location.protocol==='file:' || ['localhost','127.0.0.1','::1'].includes(location.hostname);
  let bootPromise=null;
  let authClient=null;
  let statusCheck=null;
  let requestPending=false;
  let recoveryUserId='';
  // O SDK consome o fragmento antes de getSession e emite PASSWORD_RECOVERY depois.
  let recoveryLink=/(?:^#|&)type=recovery(?:&|$)/.test(location.hash||'');
  const unavailableMessage='Não foi possível conectar ao serviço de acesso. A senha não pôde ser verificada. Confira sua conexão e tente novamente.';


  const versioned=path=>`${path}?v=${VERSION}`;
  const loadStyle=href=>new Promise((resolve,reject)=>{
    if(document.querySelector(`link[href^="${href}"]`)) { resolve(); return; }
    const link=document.createElement('link');
    link.rel='stylesheet';
    link.href=versioned(href);
    link.onload=resolve;
    link.onerror=()=>reject(new Error(`Falha ao carregar ${href}`));
    document.head.appendChild(link);
  });
  const loadScript=src=>new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=versioned(src);
    script.async=false;
    script.onload=resolve;
    script.onerror=()=>reject(new Error(`Falha ao carregar ${src}`));
    document.body.appendChild(script);
  });
  const setMessage=value=>{
    const node=document.getElementById('authMessage');
    if(node) node.textContent=value;
  };

  function loginErrorMessage(error){
    if(error?.code==='invalid_credentials' || /invalid login credentials/i.test(error?.message || '')) {
      return 'Não foi possível entrar. Confira o e-mail e a senha e tente novamente.';
    }
    if(error?.status===429 || ['over_request_rate_limit','over_email_send_rate_limit'].includes(error?.code)) {
      return 'Muitas tentativas de acesso. Aguarde alguns minutos e tente novamente.';
    }
    if(error?.code==='otp_expired') {
      return 'O link de recuperação expirou. Solicite outro em “Esqueci minha senha”.';
    }
    if(error?.code==='email_not_confirmed') {
      return 'Confirme seu e-mail pelo link recebido antes de entrar.';
    }
    if(error?.name==='AuthRetryableFetchError' || error?.name==='TypeError' || error?.status===0 || /failed to fetch|networkerror|network request failed|load failed/i.test(error?.message || '')) {
      return unavailableMessage;
    }
    if(error?.status>=500 || [402,403].includes(error?.status)) {
      return 'O serviço de acesso está temporariamente indisponível. Tente novamente mais tarde.';
    }
    return 'Não foi possível concluir o acesso. Tente novamente em instantes.';
  }

  function maskPassword(visible=false) {
    const field=document.getElementById('authPassword');
    const toggle=document.getElementById('togglePassword');
    if(!field || !toggle) return;
    field.type=visible?'text':'password';
    toggle.textContent=visible?'Ocultar':'Mostrar';
    toggle.setAttribute('aria-pressed',String(visible));
  }

  function setBusy(value) {
    requestPending=value;
    statusCheck?.abort();
    statusCheck=null;
    for(const id of ['signInBtn','forgotPasswordBtn','checkAccessBtn']) {
      const button=document.getElementById(id);
      if(button) button.disabled=value;
    }
  }

  function reportAccessError(error) {
    const retry=document.getElementById('checkAccessBtn');
    const message=loginErrorMessage(error);
    if(retry) retry.hidden=message!==unavailableMessage && ![402,403].includes(error?.status) && !(error?.status>=500);
    setMessage(message);
  }

  async function checkAccess() {
    const retry=document.getElementById('checkAccessBtn');
    if(!retry || requestPending || bootPromise || !window.fetch || typeof AbortController==='undefined') return;
    statusCheck?.abort();
    const controller=new AbortController();
    statusCheck=controller;
    const timer=setTimeout(()=>controller.abort(),8000);
    retry.disabled=true;
    if(!retry.hidden) setMessage('Verificando a conexão…');
    try {
      const result=await window.fetch(SUPABASE_URL+'/auth/v1/settings',{
        headers:{apikey:SUPABASE_PUBLISHABLE_KEY},cache:'no-store',credentials:'omit',signal:controller.signal
      });
      if(controller!==statusCheck || requestPending || bootPromise) return;
      if(!result.ok) { reportAccessError({status:result.status}); return; }
      if(!retry.hidden) setMessage(recoveryUserId?'Serviço disponível. Defina sua nova senha.':'Serviço disponível. Tente entrar novamente.');
      retry.hidden=true;
    } catch {
      if(controller===statusCheck && !requestPending && !bootPromise) reportAccessError({status:0});
    } finally {
      clearTimeout(timer);
      if(statusCheck===controller) retry.disabled=false;
    }
  }

  async function sendRecoveryLink() {
    if(!authClient || requestPending || recoveryUserId) return;
    maskPassword();
    const input=document.getElementById('authEmail');
    const email=input.value.trim();
    if(!email || !input.checkValidity()) {
      setMessage('Preencha o e-mail da sua conta e clique em “Esqueci minha senha”.');
      input.focus();
      return;
    }
    setBusy(true);
    setMessage('Solicitando link de recuperação…');
    try {
      const {error}=await authClient.auth.resetPasswordForEmail(email,{redirectTo:location.origin+'/'});
      if(error) {reportAccessError(error);return;}
      document.getElementById('checkAccessBtn').hidden=true;
      setMessage('Se o e-mail estiver cadastrado, você receberá um link para criar uma nova senha. Confira também o spam.');
    } catch(error) {
      reportAccessError(error);
    } finally {
      setBusy(false);
    }
  }

  function showNewPassword(session) {
    recoveryUserId=session.user.id;
    document.body.classList.remove('app-loading');
    showLoginShell();
    const field=document.getElementById('authPassword');
    field.value='';
    field.autocomplete='new-password';
    field.placeholder='Nova senha';
    field.setAttribute('aria-label','Nova senha');
    maskPassword();
    const email=document.getElementById('authEmail');
    email.value=session.user.email || '';
    email.readOnly=true;
    document.getElementById('forgotPasswordBtn').hidden=true;
    document.getElementById('signInBtn').textContent='Salvar nova senha';
    setMessage('Link confirmado. Crie uma senha com pelo menos 6 caracteres.');
    field.focus();
  }

  function showAuthenticatedShell(){
    statusCheck?.abort();
    maskPassword();
    const passwordField=document.getElementById('authPassword');
    if(passwordField) passwordField.value='';
    document.body.classList.remove('auth-locked');
    document.getElementById('authPanel')?.classList.add('hidden');
  }

  function showLoginShell(){
    document.body.classList.add('auth-locked');
    document.getElementById('authPanel')?.classList.remove('hidden');
  }

  function registerServiceWorker(){
    if(!('serviceWorker' in navigator) || !(location.protocol==='https:' || isLocal)) return;
    const hadController=Boolean(navigator.serviceWorker.controller);
    if(hadController) {
      let refreshing=false;
      navigator.serviceWorker.addEventListener('controllerchange',()=>{
        if(refreshing) return;
        refreshing=true;
        location.reload();
      },{once:true});
    }
    navigator.serviceWorker.register('./service-worker.js',{updateViaCache:'none'}).then(registration=>registration.update()).catch(()=>{});
  }

  function scheduleMascot(){
    if(!window.ENAMED_PERSONAL_UI.read(window.localStorage).mascot) return;
    if(window.__personalMascotScheduled) return;
    window.__personalMascotScheduled=true;
    const load=()=>Promise.all([loadStyle('assets/mascote-ia.css'),loadScript('assets/mascote-ia.js')]).catch(error=>console.warn('Tutor não carregado:',error));
    if('requestIdleCallback' in window) requestIdleCallback(load,{timeout:3500});
    else setTimeout(load,900);
  }

  function bootFullApp(){
    if(bootPromise) return bootPromise;
    showAuthenticatedShell();
    document.body.classList.add('app-loading','authenticated');
    const form=document.getElementById('authForm');
    if(form && form.__appLoaderSubmit) form.removeEventListener('submit',form.__appLoaderSubmit);
    bootPromise=Promise.all([
      loadStyle('assets/planner.css'),
      loadStyle('assets/planner-refresh.css')
    ]).then(async()=>{
      for(const script of [
        'question_bank/index.js',
        'assets/personal-ui.js',
        'assets/app-icons.js',
        'assets/gamification.js',
        'assets/planner-ux.js',
        'assets/skill-highlighter.js',
        'assets/caso-do-dia.js',
        'assets/study-workspace.js',
        'assets/vendor/fflate.js',
        'assets/local-storage-codec.js',
        'assets/flashcard-packages.js',
        'assets/planner.js'
      ]) await loadScript(script);
      window.ENAMED_ICONS?.hydrateIcons(document);
      document.body.classList.remove('app-loading','authenticated');
      scheduleMascot();
    }).catch(error=>{
      bootPromise=null;
      document.body.classList.remove('app-loading','authenticated');
      showLoginShell();
      setMessage('Não foi possível abrir o aplicativo. Atualize a página e tente novamente.');
      console.error('Falha no carregamento do aplicativo:',error);
      throw error;
    });
    return bootPromise;
  }

  async function start(){
    document.getElementById('togglePassword')?.addEventListener('click',()=>maskPassword(document.getElementById('authPassword').type==='password'));
    registerServiceWorker();
    if(isLocal) {
      const forgot=document.getElementById('forgotPasswordBtn');
      if(forgot) forgot.hidden=true;
      await bootFullApp();
      return;
    }
    if(!window.supabase?.createClient) { setMessage('O serviço de acesso não carregou. Atualize a página.'); return; }
    authClient=window[SUPABASE_CLIENT_KEY] || window.supabase.createClient(SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,{
      auth:{persistSession:true,autoRefreshToken:true,storage:window.localStorage,storageKey:'soqueromed-auth'}
    });
    window[SUPABASE_CLIENT_KEY]=authClient;
    window.plannerLoginErrorMessage=loginErrorMessage;
    // Registre antes de getSession(): em alguns WebViews Android a leitura da
    // sessão pode demorar. O evento de login ainda precisa conseguir abrir o app.
    authClient.auth.onAuthStateChange((event,session)=>{
      if(recoveryLink) {
        if(event==='PASSWORD_RECOVERY' && session?.user?.id && !recoveryUserId) showNewPassword(session);
        return;
      }
      if(!session || bootPromise || !['INITIAL_SESSION','SIGNED_IN','TOKEN_REFRESHED'].includes(event)) return;
      setMessage('Conta conectada. Preparando seu plano…');
      showAuthenticatedShell();
      setTimeout(()=>bootFullApp().catch(()=>{}),0);
    });
    document.getElementById('forgotPasswordBtn')?.addEventListener('click',sendRecoveryLink);
    document.getElementById('checkAccessBtn')?.addEventListener('click',checkAccess);
    const form=document.getElementById('authForm');
    if(form) {
      form.__appLoaderSubmit=handleLogin;
      form.addEventListener('submit',handleLogin);
    }
    try {
      const {data,error}=await authClient.auth.getSession();
      if(error) {recoveryLink=false;throw error;}
      if(recoveryLink) {
        if(!data?.session && !recoveryUserId) {
          recoveryLink=false;
          document.body.classList.remove('app-loading');
          showLoginShell();
          setMessage('O link de recuperação expirou. Solicite outro em “Esqueci minha senha”.');
          return;
        }
        if(!recoveryUserId) {
          document.body.classList.remove('app-loading');
          setMessage('Aguardando confirmação do link. Se ele expirou, abra o planner novamente e solicite outro.');
        }
        return;
      }
      if(data?.session) {
        showAuthenticatedShell();
        await bootFullApp().catch(()=>{});
      } else {
        document.body.classList.remove('app-loading');
        showLoginShell();
        if(!requestPending) checkAccess();
      }
    } catch(error) {
      document.body.classList.remove('app-loading','authenticated');
      showLoginShell();
      reportAccessError(error);
    }
  }

  async function handleLogin(event){
    event.preventDefault();
    if(!authClient) { setMessage('O serviço de acesso está indisponível. Tente novamente.'); return; }
    const email=document.getElementById('authEmail')?.value.trim() || '';
    const password=document.getElementById('authPassword')?.value || '';
    if(recoveryUserId && !password) {setMessage('Digite a nova senha.');return;}
    if(!email || !password) { setMessage('Informe seu e-mail e sua senha.'); return; }
    if(requestPending) return;
    if(recoveryLink && !recoveryUserId) { setMessage('Link de recuperação inválido ou expirado. Solicite outro link.'); return; }
    setBusy(true);
    maskPassword();
    setMessage(recoveryUserId?'Salvando nova senha…':'Entrando…');
    try {
      if(recoveryUserId) {
        const {data,error}=await authClient.auth.getSession();
        if(error) {reportAccessError(error);return;}
        if(data?.session?.user?.id!==recoveryUserId) {setMessage('O link expirou. Abra o planner e solicite outro link.');return;}
        const result=await authClient.auth.updateUser({password});
        if(result.error) {
          if(result.error.code==='weak_password' || result.error.code==='same_password') setMessage('Escolha uma senha mais forte e diferente da anterior.');
          else reportAccessError(result.error);
          return;
        }
        document.getElementById('authPassword').value='';
        setMessage('Senha atualizada. Abrindo o planner…');
        location.replace(location.origin+'/');
        return;
      }
      const {data,error}=await authClient.auth.signInWithPassword({email,password});
      if(error) { reportAccessError(error); return; }
      if(!data?.session) { setMessage('A conta respondeu, mas a sessão não foi confirmada. Tente novamente.'); return; }
      setMessage('Conta conectada. Preparando seu plano…');
      showAuthenticatedShell();
      await bootFullApp().catch(()=>{});
    } catch(error) {
      reportAccessError(error);
    } finally {
      setBusy(false);
    }
  }

  window.addEventListener('personal-mascot-enable',scheduleMascot);
  start();
})();
