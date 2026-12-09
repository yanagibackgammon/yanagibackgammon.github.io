(() => {
  'use strict';
  const OWNER = 'yanagibackgammon';
  const ROOT = OWNER + '.github.io';
  const API = 'https://api.github.com';
  const CACHE = 'yanagi-html-directory-v1';
  const list = document.getElementById('repo-list');
  const status = document.getElementById('repo-status');
  const refresh = document.getElementById('repo-refresh');
  const cmp = (a,b) => a.localeCompare(b, 'en', {numeric:true,sensitivity:'base'});
  const indexPriority = path => path.toLowerCase() === 'index.html' ? 0 : 1;
  const comparePaths = (a,b) => indexPriority(a) - indexPriority(b) || cmp(a,b);
  const excludedPaths = new Set(['/director','/player']);
  function isExcluded(url) {
    const u = new URL(url, 'https://'+ROOT+'/');
    return u.hostname === ROOT && excludedPaths.has(u.pathname.replace(/\/index\.html$/i,'').replace(/\/+$/,''));
  }
  function visibleGroups(groups) {
    return groups.map(g=>({...g,pages:g.pages.filter(p=>!isExcluded(p.url))})).filter(g=>g.pages.length);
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
    const response = await request(API+path,{headers:{Accept:'application/vnd.github+json'}});
    if (!response.ok) throw new Error(response.status === 403 || response.status === 429 ? 'GitHub APIの利用制限' : 'GitHub API '+response.status);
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
  async function scan(repo){
    let pagesInfo=null;
    try { pagesInfo=await json('/repos/'+OWNER+'/'+encodeURIComponent(repo.name)+'/pages'); } catch {}
    const branch=pagesInfo?.source?.branch||repo.default_branch;
    const source=pagesInfo?.source?.path;
    const site=pagesInfo?.html_url;
    const paths=await htmlPaths(repo,branch);
    // Without Pages source metadata, check both root and /docs candidates against the actual public site.
    const candidates=new Set();
    for(const path of paths){
      if(source==='/docs'){
        if(path.startsWith('docs/')) candidates.add(path.slice(5));
      } else {
        candidates.add(path);
        if(!source&&path.startsWith('docs/')) candidates.add(path.slice(5));
      }
    }
    if(repo.name.toLowerCase()===ROOT) candidates.delete('index.html');
    const pages=await pool([...candidates].sort(comparePaths),5,async path=>{
      const url=pageURL(repo,path,site);
      return isExcluded(url) ? null : published(url,path);
    });
    return {name:repo.name,pages:pages.filter(Boolean)};
  }
  async function update() {
    if(running) return;
    const cached=readCache();
    if(cached) render(visibleGroups(cached.groups));
    running=true;refresh.disabled=true;status.textContent='公開HTMLを確認中…';
    try{
      const all=await repos();
      const previous=new Map((cached?.groups||[]).map(g=>[g.name,g]));
      let errors=0;
      const groups=visibleGroups((await pool(all,3,async repo=>{
        try{return await scan(repo);}
        catch {errors++;return previous.get(repo.name)||null;}
      })).filter(Boolean));
      render(groups);saveCache(groups,errors===0);
      const count=groups.reduce((n,g)=>n+g.pages.length,0);
      status.textContent=errors?errors+'リポジトリの取得に失敗。一部は前回の情報を表示しています。':'';
      if(!count&&!errors) status.textContent='公開HTMLページがありません。';
    }catch(error){
      status.textContent='一覧を更新できませんでした。'+(cached?'前回取得した一覧を表示しています。':'更新ボタンで再試行してください。')+'（'+error.message+'）';
    }finally{running=false;refresh.disabled=false;}
  }
  refresh.addEventListener('click',()=>update());
  update();
})();
