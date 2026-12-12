(() => {
  'use strict';
  const OWNER = 'yanagibackgammon';
  const ROOT = OWNER + '.github.io';
  const API = 'https://api.github.com';
  const CACHE = 'yanagi-html-directory-v1';
  const LIMIT = 'yanagi-html-api-limit-v1';
  const USAGE = 'yanagi-html-api-usage-v1';
  const LAST_CHECK = 'yanagi-html-last-check-v1';
  const AUTO_INTERVAL = 120000;
  const MANUAL_INTERVAL = 30000;
  const LOCAL_BUDGET = 40;
  const HOUR = 3600000;
  let retryAt = 0;
  let remaining = null;
  let lastCheck = 0;
  let usage = [];
  function stored(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  }
  function store(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
  function blockedUntil() { return Math.max(retryAt, Number(stored(LIMIT,0)) || 0); }
  function block(until) { retryAt = Math.max(blockedUntil(),until); store(LIMIT,retryAt); }
  function rateError() { const e = new Error('GitHub APIの利用制限'); e.rateLimited = true; return e; }
  function reserveRequest() {
    const now=Date.now();
    if(blockedUntil()>now) throw rateError();
    const saved=stored(USAGE,usage);
    usage=(Array.isArray(saved)?saved:[]).filter(t=>Number.isFinite(t)&&t>now-HOUR&&t<=now).sort((a,b)=>a-b);
    if(usage.length>=LOCAL_BUDGET) { block(usage[0]+HOUR+1000); throw rateError(); }
    usage.push(now); store(USAGE,usage);
  }
  function recordLimits(response) {
    const raw=response.headers.get('x-ratelimit-remaining');
    const reset=Number(response.headers.get('x-ratelimit-reset'))*1000;
    const retry=Number(response.headers.get('retry-after'))*1000;
    if(raw!==null && raw!=='' && Number.isFinite(Number(raw))) remaining=Number(raw);
    if(remaining!==null && remaining<=0) block(reset>Date.now()?reset+1000:Date.now()+HOUR);
    if(response.status===429 || (response.status===403 && remaining===0)) {
      block(Math.max(Date.now()+Math.max(retry||0,60000),reset>Date.now()&&remaining===0?reset+1000:0));
    }
  }
  const list = document.getElementById('repo-list');
  const status = document.getElementById('repo-status');
  const cmp = (a,b) => a.localeCompare(b, 'en', {numeric:true,sensitivity:'base'});
  const indexPriority = path => path.toLowerCase() === 'index.html' ? 0 : 1;
  const comparePaths = (a,b) => indexPriority(a) - indexPriority(b) || cmp(a,b);
  const excludedPaths = new Set(['/director','/player']);
  function isExcluded(url) {
    const u = new URL(url, 'https://'+ROOT+'/');
    return u.hostname === ROOT && excludedPaths.has(u.pathname.replace(/\/index\.html$/i,'').replace(/\/+$/,''));
  }
  function visibleGroups(groups) {
    const migrated=groups.some(g=>g.name.toLowerCase()==='youtube'&&g.pages.some(p=>new URL(p.url,'https://'+ROOT+'/').pathname.replace(/\/index\.html$/i,'').replace(/\/+$/,'')==='/youtube'));
    return groups.map(g=>({...g,pages:g.pages.filter(p=>!isExcluded(p.url)&&!(migrated&&new URL(p.url,'https://'+ROOT+'/').pathname.replace(/\/index\.html$/i,'').replace(/\/+$/,'')==='/under'))})).filter(g=>g.pages.length);
  }
  let running = false;
  function readCache() {
    try { const data = JSON.parse(localStorage.getItem(CACHE)); return Array.isArray(data?.groups) ? data : null; } catch { return null; }
  }
  function saveCache(groups, complete) {
    try { localStorage.setItem(CACHE, JSON.stringify({groups, time:Date.now(), complete})); } catch {}
  }
  function render(groups) {
    list.replaceChildren();
    for (const group of [...groups].sort((a,b)=>cmp(a.name,b.name))) {
      if (!group.pages.length) continue;
      const section = document.createElement('section');
      section.className = 'repo-group';
      const heading = document.createElement('h3');
      heading.textContent = group.name;
      section.append(heading);
      const ul = document.createElement('ul');
      ul.className = 'menu-list';
      for (const page of [...group.pages].sort((a,b)=>comparePaths(a.path,b.path))) {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.className = 'menu-link';
        a.href = page.url;
        a.textContent = page.title || page.path;
        const file = document.createElement('span');
        file.className = 'repo-path';
        file.textContent = page.path;
        li.append(a,file); ul.append(li);
      }
      section.append(ul); list.append(section);
    }
  }
  async function request(url, options={}) {
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), 15000);
    try { return await fetch(url, {...options, signal:controller.signal, cache:'no-store', credentials:'omit'}); }
    finally { clearTimeout(timer); }
  }
  async function json(path) {
    reserveRequest();
    const response = await request(API+path,{headers:{Accept:'application/vnd.github+json'}});
    recordLimits(response);
    if(response.status===403 || response.status===429) {
      let message='';
      try { message=(await response.json()).message||''; } catch {}
      if(response.status===429 || remaining===0 || /rate limit|abuse/i.test(message)) {
        if(blockedUntil()<=Date.now()) block(Date.now()+(/secondary|abuse/i.test(message)?120000:HOUR));
        throw rateError();
      }
      throw new Error('GitHub API '+response.status);
    }
    if(!response.ok) throw new Error('GitHub API '+response.status);
    return response.json();
  }
  async function repos() {
    const result=[];
    for(let page=1;;page++){
      const batch=await json('/users/'+OWNER+'/repos?type=owner&sort=full_name&per_page=100&page='+page);
      if(!Array.isArray(batch)) throw new Error('リポジトリ一覧の取得に失敗');
      result.push(...batch);
      if(batch.length<100) return result.filter(r=>!r.private && r.has_pages);
    }
  }
  async function pool(items, n, fn) {
    const out=new Array(items.length);
    let next=0;
    await Promise.all(Array.from({length:Math.min(n,items.length)},async()=>{
      while(next<items.length){const i=next++;out[i]=await fn(items[i],i);}
    }));
    return out;
  }
  async function htmlPaths(repo, branch) {
    const base='/repos/'+OWNER+'/'+encodeURIComponent(repo.name)+'/git/trees/';
    const tree=await json(base+encodeURIComponent(branch)+'?recursive=1');
    if(!Array.isArray(tree.tree)) throw new Error('ファイル一覧の取得に失敗');
    if(!tree.truncated) return tree.tree.filter(x=>x.type==='blob'&&/\.html?$/i.test(x.path)).map(x=>x.path);
    const paths=[], queue=[{sha:tree.sha,prefix:''}];
    while(queue.length){
      const {sha,prefix}=queue.shift();
      const part=await json(base+encodeURIComponent(sha));
      if(part.truncated||!Array.isArray(part.tree)) throw new Error('ファイル一覧が大きすぎます');
      for(const item of part.tree){
        const path=prefix+item.path;
        if(item.type==='tree') queue.push({sha:item.sha,prefix:path+'/'});
        else if(item.type==='blob'&&/\.html?$/i.test(path)) paths.push(path);
      }
    }
    return paths;
  }
  function pageURL(repo,path,site){
    const base=site || (repo.name.toLowerCase()===ROOT ? 'https://'+ROOT+'/' : 'https://'+ROOT+'/'+encodeURIComponent(repo.name)+'/');
    const prefix=base.replace(/\/?$/,'/');
    const encoded=path.split('/').map(encodeURIComponent).join('/');
    return new URL(encoded.replace(/(^|\/)index\.html$/i,'$1'),prefix).href;
  }
  async function published(url,path){
    const response=await request(url);
    if(response.status===404||response.status===410) return null;
    if(!response.ok) throw new Error('公開ページ '+response.status);
    if(!/\b(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('content-type')||'')) return null;
    const canonical=s=>new URL(s).href.replace(/\/index\.html$/i,'/').replace(/\/$/,'');
    if(canonical(response.url)!==canonical(url)) return null;
    const source=await response.text();
    const titleMatch=source.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
    let title='';
    if(titleMatch){
      const t=document.createElement('textarea');
      t.innerHTML=titleMatch[1].replace(/</g,'&lt;');
      title=t.value.replace(/\s+/g,' ').trim();
    }
    return {url,path,title:title||path};
  }
  function repoVersion(repo) {
    return [repo.pushed_at||'',repo.default_branch||'',repo.has_pages?'pages':''].join('|');
  }
  async function scan(repo,previous){
    const version=repoVersion(repo);
    let candidates;
    if(previous?.version===version && Array.isArray(previous.candidates)) {
      candidates=previous.candidates;
    } else {
      // The current account publishes from default branches. Check root and docs
      // against the actual public site, rather than calling the Pages API for every repository.
      const paths=await htmlPaths(repo,repo.default_branch);
      const unique=new Set();
      for(const path of paths){
        unique.add(path);
        if(path.startsWith('docs/')) unique.add(path.slice(5));
      }
      if(repo.name.toLowerCase()===ROOT) unique.delete('index.html');
      candidates=[...unique].sort(comparePaths);
    }
    const oldPages=new Map((previous?.pages||[]).map(p=>[p.path,p]));
    let failed=false;
    const pages=await pool(candidates,4,async path=>{
      const url=pageURL(repo,path);
      if(isExcluded(url)) return null;
      try { return await published(url,path); }
      catch { failed=true; return oldPages.get(path)||null; }
    });
    // Keep candidates even when a deployment has not published a new page yet.
    // The next allowed check retries public URLs without another tree API request.
    return {name:repo.name,version,candidates,pages:pages.filter(Boolean),failed};
  }
  function showStatus(groups,partial=false,limited=false){
    const count=visibleGroups(groups).reduce((n,g)=>n+g.pages.length,0);
    if(limited) {
      status.textContent=count?'':'GitHub APIの利用制限中です。時間をおいて再読み込みしてください。';
      return;
    }
    status.textContent=partial?'一部のページを確認できませんでした。前回の情報を表示しています。':count?'':'公開HTMLページがありません。';
  }
  async function update(manual=false) {
    if(running) return;
    const cached=readCache();
    const old=cached?.groups||[];
    if(cached) render(visibleGroups(old));
    const now=Date.now();
    if(blockedUntil()>now) { showStatus(old,false,true); return; }
    const recent=Math.max(lastCheck,Number(stored(LAST_CHECK,0))||0);
    const interval=manual?MANUAL_INTERVAL:AUTO_INTERVAL;
    if(cached&&recent>0&&now-recent<interval) {
      showStatus(old,!cached.complete);
      return;
    }
    running=true;
    lastCheck=now;store(LAST_CHECK,now);
    status.textContent=visibleGroups(old).length?'':'公開HTMLを確認中…';
    try{
      const all=await repos();
      const previous=new Map(old.map(g=>[g.name,g]));
      let errors=0, limited=false;
      const groups=[];
      // Sequential tree discovery stops further API calls as soon as a limit is hit.
      for(const repo of all){
        const prior=previous.get(repo.name);
        if(limited){
          if(prior) groups.push(prior);
          continue;
        }
        try{
          const result=await scan(repo,prior);
          if(result.failed) errors++;
          groups.push(result);
        }catch(error){
          errors++;
          if(error.rateLimited) limited=true;
          if(prior) groups.push(prior);
        }
      }
      render(visibleGroups(groups));
      saveCache(groups,errors===0);
      showStatus(groups,errors>0,limited);
    }catch(error){
      if(error.rateLimited) showStatus(old,false,true);
      else status.textContent='一覧を更新できませんでした。'+(cached?'前回取得した一覧を表示しています。':'時間をおいて再読み込みしてください。')+'（'+error.message+'）';
    }finally{running=false;}
  }
  update();
})();
