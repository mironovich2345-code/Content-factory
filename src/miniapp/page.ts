/**
 * Страница Mini App (CF-05.2): одна HTML-страница без внешних зависимостей, кроме telegram-web-app.js.
 * Весь динамический текст вставляется через textContent (никакого innerHTML с данными).
 */

const CSS = `
:root{--bg:#fff;--fg:#111;--hint:#6b7280;--card:#f3f4f6;--line:#e5e7eb;--btn:#2563eb;--btnfg:#fff;--ok:#16a34a;--bad:#dc2626;--warn:#b45309}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--fg:#f3f4f6;--hint:#9ca3af;--card:#1a1d24;--line:#2a2f3a;--btn:#3b82f6}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.4 system-ui,-apple-system,sans-serif;padding-bottom:72px}
main{padding:16px;max-width:560px;margin:0 auto}h1{font-size:20px;margin:0 0 12px}h2{font-size:15px;margin:20px 0 8px;color:var(--hint);font-weight:600;text-transform:uppercase;letter-spacing:.03em}
.card{background:var(--card);border-radius:14px;padding:14px;margin:0 0 10px}.row{display:flex;justify-content:space-between;gap:12px;padding:3px 0}.row span:last-child{text-align:right}
.big{font-size:28px;font-weight:700}.hint{color:var(--hint);font-size:14px}.ok{color:var(--ok)}.bad{color:var(--bad)}.warn{color:var(--warn)}
button{font:inherit;border:0;border-radius:12px;padding:14px 16px;background:var(--btn);color:var(--btnfg);width:100%;margin:6px 0;font-weight:600}button.sec{background:var(--card);color:var(--fg);border:1px solid var(--line)}button.danger{background:var(--bad)}button:disabled{opacity:.5}
.bar{height:8px;background:var(--line);border-radius:4px;overflow:hidden;margin:8px 0}.bar i{display:block;height:100%;background:var(--btn)}
nav{position:fixed;left:0;right:0;bottom:0;display:flex;background:var(--bg);border-top:1px solid var(--line);padding-bottom:env(safe-area-inset-bottom)}nav button{background:none;color:var(--hint);border-radius:0;margin:0;padding:12px 1px;font-size:11px;font-weight:500;flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}nav button.on{color:var(--btn);font-weight:700}
video{width:100%;max-width:100%;border-radius:12px;background:#000;max-height:60vh}details{margin:6px 0}summary{cursor:pointer;color:var(--hint)}pre{white-space:pre-wrap;font:13px/1.4 inherit;margin:6px 0}
input:not([type=checkbox]):not([type=radio]):not([type=file]),select,textarea{font:inherit;width:100%;max-width:100%;min-width:0;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--fg);margin:4px 0 10px}
select{text-overflow:ellipsis;overflow:hidden;white-space:nowrap}textarea{resize:vertical;min-height:110px;font-size:14px}input[type=file]{max-width:100%;margin:4px 0 10px;font-size:14px}
input[type=checkbox]{width:22px;height:22px;flex:none;margin:1px 0 0;accent-color:var(--btn)}
label{font-size:14px;color:var(--hint)}label.row{display:flex;justify-content:flex-start;align-items:flex-start;gap:10px;color:var(--fg);padding:6px 0}label.row span{text-align:left;min-width:0;overflow-wrap:anywhere}
main,.card{min-width:0}.card{overflow-wrap:anywhere}.row span{min-width:0;overflow-wrap:anywhere}.row span:first-child{flex:1 1 auto}
pre{max-width:100%;overflow-x:auto}details{max-width:100%}summary{overflow-wrap:anywhere}
.btns{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}.btns button{width:auto;flex:1 1 64px;min-width:0;margin:0;padding:10px 6px;font-size:14px}
.chip{display:inline-block;border-radius:999px;padding:2px 9px;font-size:12px;background:var(--line);color:var(--fg);margin:0 6px 4px 0}.chip.ok{background:#16a34a22;color:var(--ok)}.chip.bad{background:#dc262622;color:var(--bad)}.chip.warn{background:#b4530922;color:var(--warn)}
.stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:0 0 10px}.stats .card{margin:0}.stats .big{font-size:24px}

.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:8px;background:var(--hint)}.dot.on{background:var(--ok)}
`;

const JS = `
(function(){
var tg=window.Telegram&&window.Telegram.WebApp; if(tg){tg.ready();tg.expand();}
var init=tg?tg.initData:'';
var root=document.getElementById('v'); var tab='home'; var timer=null;
function h(tag,attrs){var e=document.createElement(tag);attrs=attrs||{};for(var k in attrs){if(k==='class')e.className=attrs[k];else if(k==='on')e.addEventListener(attrs.onEv||'click',attrs[k]);else if(k!=='onEv')e.setAttribute(k,attrs[k]);}
 for(var i=2;i<arguments.length;i++){var c=arguments[i];if(c==null||c===false)continue;e.appendChild(typeof c==='string'||typeof c==='number'?document.createTextNode(String(c)):c);}return e;}
function api(method,path,body){return fetch('/app/api/'+path,{method:method,headers:{'X-Telegram-Init-Data':init,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json().then(function(j){if(!r.ok&&!j.error)j.error='HTTP '+r.status;j._status=r.status;return j;});});}
function rub(n){return (n==null?'—':Number(n).toFixed(2).replace('.',',')+' ₽');}
function row(a,b,cls){return h('div',{class:'row'},h('span',{},a),h('span',{class:cls||''},b));}
function card(){var c=h('div',{class:'card'});for(var i=0;i<arguments.length;i++){if(arguments[i]!=null&&arguments[i]!==false)c.appendChild(arguments[i]);}return c;}
function sec(t){return h('h2',{},t);}
function fail(j){return card(h('div',{class:'bad'},j.status===401||j._status===401?'Нет доступа: откройте Mini App из бота (кнопка в меню).':j._status===403?'Доступ только для владельца.':j.message||j.error||'Ошибка'));}
function clear(){while(root.firstChild)root.removeChild(root.firstChild);}
function show(nodes){clear();var m=h('main',{});nodes.forEach(function(n){m.appendChild(n);});root.appendChild(m);}

function home(){return api('GET','home').then(function(d){
 if(d.error)return show([fail(d)]);
 var n=[h('h1',{},'Content Factory')]; var r=d.run;
 if(r&&r.active){
  var pct=r.count?Math.round(r.ready/r.count*100):0;
  n.push(card(h('div',{class:'hint'},'Цикл '+r.id),h('div',{class:'big'},r.ready+' из '+r.count),h('div',{class:'bar'},h('i',{style:'width:'+pct+'%'})),h('div',{},r.statusLine),row('Расходы',rub(r.spentRub)+' из '+rub(r.ceilingRub)),
   (r.limitations.length?h('div',{class:'hint warn'},r.limitations[r.limitations.length-1]):null),
   h('button',{class:'danger',on:function(){if(confirmAsk('Остановить цикл? Готовое сохранится.'))api('POST','stop',{runId:r.id,token:r.token}).then(function(){home();});}},'⏹ Остановить')));
 } else if(!d.scripts){
  n.push(card(h('div',{class:'hint'},'Производство'),h('div',{},'Роликов в цикле: '+d.videosPerRun),h('button',{on:function(){launch();}},'▶️ Запустить производство'),r?h('div',{class:'hint'},'Последний цикл '+r.id+': '+r.statusLine):null));
 }
 if(d.scripts)n.push(sec('Очередь сценариев'),queueCard(d.scripts,r));
 n.push(sec('Автопилот'),autoCard(d.autonomy,r));
 n.push(sec('Расходы'),card(row('Сегодня',rub(d.spend.todayRub)+' из '+d.spend.dailyLimitRub+' ₽'),row('Месяц',rub(d.spend.monthRub)+' из '+d.spend.monthlyLimitRub+' ₽'),row('Лимит на запрос',d.spend.perOperationLimitRub+' ₽')));
 n.push(sec('Ролики'),card(row('Готово',d.totals.ready),row('Опубликовано',d.totals.published),d.publishingEnabled?null:h('div',{class:'hint'},'Публикации выключены.')));
 if(r&&r.items.length){n.push(sec('Текущий цикл'),card.apply(null,r.items.map(function(i){return row(i.title,{ready:'✅ готов',queued:'в очереди',rendering:'рендер',blocked:'⛔ заблокирован',failed:'⚠️ сбой'}[i.state]||i.state);})));}
 show(n);
 clearTimeout(timer); if(r&&r.active)timer=setTimeout(function(){if(tab==='home')home();},5000);
});}
function queueCard(q,r){
 var g=h('div',{class:'stats'},card(h('div',{class:'hint'},'В очереди'),h('div',{class:'big'},q.inQueue)),card(h('div',{class:'hint'},'Запас, дней'),h('div',{class:'big'},q.daysOfContent)),card(h('div',{class:'hint'},'Произведено'),h('div',{class:'big'},q.produced)),card(h('div',{class:'hint'},'В работе'),h('div',{class:'big'},q.inProduction)));
 var c=card(row('Заблокировано',q.blocked,q.blocked?'warn':''),row('Роликов в день',q.perDay),row('Следующий запуск',q.next?q.next.label:'не назначен'));
 if(q.progress)c.appendChild(h('div',{},h('div',{class:'bar'},h('i',{style:'width:'+q.progress.percent+'%'})),h('div',{class:'hint'},'Прогресс цикла: '+q.progress.done+' из '+q.progress.total)));
 if(!(r&&r.active)){
  c.appendChild(h('div',{class:'btns'},h('button',{on:function(){launch({count:q.perDay});}},'▶️ '+q.perDay+' сейчас'),h('button',{class:'sec',on:function(){if(q.inQueue)launch({count:Math.min(q.inQueue,100)});}},'Вся партия ('+q.inQueue+')')));
 }
 if(!q.inQueue)c.appendChild(h('div',{class:'hint warn'},'Очередь пуста: пришлите JSON-пакет боту или загрузите на вкладке «Очередь».'));
 return h('div',{},g,c);}
function confirmAsk(t){return window.confirm(t);}
var OUT={started:'запущен',skipped:'пропущен',blocked:'заблокирован'};
function autoCard(a,r){
 var c=card(row('Режим',a.modeLabel),row('Состояние',a.enabled?'🟢 включён':'⚪ выключен',a.enabled?'ok':'hint'));
 if(a.next)c.appendChild(row('Следующий запуск',a.next.label));
 if(a.approval)c.appendChild(row('Согласовано',a.approval.videos+' роликов, до '+rub(a.approval.maxRunRub)+' за цикл'));
 if(a.last)c.appendChild(row('Последнее решение',a.last.date+': '+(OUT[a.last.outcome]||a.last.outcome),a.last.outcome==='started'?'ok':'warn'));
 if(a.last&&a.last.reason)c.appendChild(h('div',{class:'hint warn'},a.last.reason));
 if(a.disk)c.appendChild(row('Свободно на диске',a.disk.freeMb+' МБ',a.disk.freeMb<a.disk.minFreeMb?'bad':''));
 if(a.enabled||(r&&r.active))c.appendChild(h('button',{class:'danger',on:function(){if(confirmAsk('Аварийная остановка: автономный режим выключится, идущий цикл остановится. Готовое сохранится.'))api('POST','emergency-stop',{}).then(function(){home();});}},'🛑 Аварийная остановка'));
 return c;}
function launch(opts){api('POST','offer',opts||{}).then(function(o){
 if(o.error)return show([fail(o)]);
 var n=[h('h1',{},'Запуск производства')];
 if(o.kind==='active'){n.push(card(h('div',{},'Цикл уже идёт: '+o.status)));}
 else if(o.kind==='empty'){n.push(card(h('div',{class:'warn'},o.message),h('div',{class:'hint'},'Пришлите JSON-пакет сценариев боту или загрузите на вкладке «Очередь».')));}
 else if(o.kind==='unknown'){n.push(card(h('div',{class:'bad'},'Цена неизвестна — запуск заблокирован.'),h('div',{class:'hint'},o.unknown.join('; '))));}
 else if(o.kind==='blocked'){n.push(card(h('div',{class:'bad'},'Сейчас нельзя: '+o.reason),row('Ожидаемо',rub(o.expectedRub)),row('Максимум',rub(o.ceilingRub))));}
 else {
  n.push(card(h('div',{class:'big'},o.videos+' ролика'),row('Ожидаемая стоимость',rub(o.expectedRub)),row('Резерв на исправления',rub(o.reworkReserveRub)),row('Максимум к согласованию',rub(o.ceilingRub),'warn'),h('div',{class:'hint'},'Резерв — не расход: тратится только при дефекте. Выше максимума платных запросов не будет. Сегодня потрачено '+rub(o.spentTodayRub)+' из '+o.dailyLimitRub+' ₽.')));
  n.push(h('details',{},h('summary',{},'Из чего складывается'),card.apply(null,o.lines.map(function(l){return row(l.label,rub(l.rub));}))));
  n.push(h('button',{on:function(){this.disabled=true;api('POST','confirm',{runId:o.runId,token:o.token,op:'go'}).then(function(r){if(r.error){show([fail(r)]);}else{setTab('home');}});}},'Согласовать до '+rub(o.ceilingRub)+' и запустить'));
  n.push(h('button',{class:'sec',on:function(){api('POST','confirm',{runId:o.runId,token:o.token,op:'no'}).then(function(){setTab('home');});}},'Отмена'));
 }
 n.push(h('button',{class:'sec',on:function(){setTab('home');}},'Назад'));
 show(n);
});}

var SEL={};
var SCOL={ready_to_produce:'ok',imported:'',producing:'warn',checking:'warn',reworking:'warn',done:'ok',published:'ok',blocked:'bad'};
function chip(t,c){return h('span',{class:'chip '+(c||'')},t);}
function importReport(r){
 if(r.fatal||r.error)return card(h('div',{class:'bad'},'⛔ '+(r.fatal||r.message||r.error)));
 var c=card(h('b',{},'Результат импорта'),row('Сценариев в файле',r.total),row('Принято',r.accepted.length,'ok'),row('Повторы',r.duplicates.length,r.duplicates.length?'warn':''),row('Отклонено',r.rejected.length,r.rejected.length?'bad':''));
 r.accepted.forEach(function(a){c.appendChild(h('div',{class:'hint'},'✅ '+a.title+(a.repairs?' · авто-правок: '+a.repairs:'')+(a.warnings?' · замечаний: '+a.warnings:'')));});
 r.duplicates.forEach(function(x){c.appendChild(h('div',{class:'hint warn'},'♻️ №'+(x.index+1)+(x.title?' «'+x.title+'»':'')+': '+x.reason));});
 r.rejected.forEach(function(x){c.appendChild(h('div',{class:'bad'},'❌ №'+(x.index+1)+(x.title?' «'+x.title+'»':'')));x.reasons.forEach(function(re){c.appendChild(h('div',{class:'hint'},re.message+(re.where?' ('+re.where+')':'')+(re.hint?'. '+re.hint:'')));});});
 return c;}
function importCard(){
 var ta=h('textarea',{placeholder:'Вставьте JSON-пакет, массив сценариев или обычный текст одного сценария (первая строка — название)'});
 var fname='';var out=h('div',{});
 var file=h('input',{type:'file',accept:'.json,.txt,.md,application/json,text/plain'});
 file.addEventListener('change',function(){var f=file.files&&file.files[0];if(!f)return;fname=f.name;var fr=new FileReader();fr.onload=function(){ta.value=String(fr.result||'');};fr.readAsText(f);});
 var btn=h('button',{on:function(){if(!ta.value.trim())return;btn.disabled=true;api('POST','scripts/import',{text:ta.value,fileName:fname}).then(function(r){btn.disabled=false;while(out.firstChild)out.removeChild(out.firstChild);out.appendChild(importReport(r));if(!r.fatal&&!r.error&&r.accepted.length){ta.value='';scriptsList();}});}},'Импортировать');
 return card(h('div',{class:'hint'},'До 100 сценариев в пакете. Повторный файл и дубли не добавляются. Файл можно также прислать боту в Telegram.'),file,ta,btn,out);}
var listBox=null;
function scriptCard(i){
 var c=card(h('div',{},h('b',{},i.title)));
 var chips=h('div',{});chips.appendChild(chip(i.statusLabel,SCOL[i.status]));if(i.removed)chips.appendChild(chip('снят с очереди','warn'));chips.appendChild(chip(i.format==='text'?'текст':'раскадровка'));
 if(i.words)chips.appendChild(chip(i.words+' слов'));if(i.durationSec)chips.appendChild(chip(Math.round(i.durationSec)+' с'));
 if(i.qc&&i.qc.score!=null)chips.appendChild(chip('GPT-QC '+i.qc.score,i.qc.verdict==='accept'?'ok':'warn'));
 c.appendChild(chips);
 if(i.blockedReason)c.appendChild(h('div',{class:'hint bad'},'⛔ '+i.blockedReason));
 var canPick=(i.status==='ready_to_produce'||i.status==='imported')&&!i.removed&&!i.projectId;
 if(canPick){var cb=h('input',{type:'checkbox'});cb.checked=!!SEL[i.id];cb.addEventListener('change',function(){if(cb.checked)SEL[i.id]=1;else delete SEL[i.id];selBtn();});c.insertBefore(h('label',{class:'row'},cb,h('span',{},'Выбрать для запуска')),chips);}
 var pv=h('div',{});
 var act=function(op,extra){return function(){api('POST','scripts/action',Object.assign({id:i.id,op:op},extra||{})).then(function(r){if(r.error)window.alert(r.error);scriptsList();});};};
 var b=h('div',{class:'btns'});
 if(canPick){b.appendChild(h('button',{class:'sec',on:act('top')},'⤒'));b.appendChild(h('button',{class:'sec',on:act('up')},'↑'));b.appendChild(h('button',{class:'sec',on:act('down')},'↓'));}
 b.appendChild(h('button',{class:'sec',on:function(){if(pv.firstChild){while(pv.firstChild)pv.removeChild(pv.firstChild);return;}api('GET','scripts/preview?id='+encodeURIComponent(i.id)).then(function(p){pv.appendChild(previewView(p));});}},'👁'));
 if(!i.projectId&&!i.removed)b.appendChild(h('button',{class:'sec',on:function(){var t=window.prompt('Название',i.title);if(t)act('title',{title:t})();}},'✏️'));
 if(!i.projectId&&!i.removed)b.appendChild(h('button',{class:'sec',on:act('remove')},'✖'));
 if(i.removed)b.appendChild(h('button',{class:'sec',on:act('restore')},'↩ Вернуть'));
 if(i.status==='blocked'&&!i.removed)b.appendChild(h('button',{class:'sec',on:act('unblock')},'🔓'));
 if(i.status==='blocked'&&i.projectId&&!i.removed)b.appendChild(h('button',{class:'sec',on:act('rebuild')},'🔁 Пересобрать'));
 if(i.status==='blocked'&&i.projectId&&!i.removed)b.appendChild(h('button',{class:'sec',on:act('recheck')},'🔎 Повторить QC'));
 if(i.status==='blocked'&&i.projectId&&!i.removed)b.appendChild(h('button',{class:'sec',on:act('review')},'👁 Смотреть (QC не пройден)'));
 if(i.status==='blocked'&&i.projectId&&!i.removed)b.appendChild(h('button',{class:'sec',on:function(){api('POST','scripts/action',{id:i.id,op:'repair'}).then(function(r){if(r.error){window.alert(r.error);return;}if(r.needsApproval&&window.confirm('Ремонт: правки визуала в сценах '+r.scenes.join(', ')+'. Речь и озвучка не меняются. Расход ≈ '+r.rub.toFixed(2)+' ₽ (правки GPT + обязательная ИИ-проверка), в пределах общих лимитов. Запустить?'))api('POST','scripts/action',{id:i.id,op:'repair',approve:true}).then(function(x){window.alert(x.error||'Ремонт запущен');scriptsList();});});}},'🛠 Починить'));
 if(i.projectId&&!i.removed&&(i.status==='blocked'||i.status==='ready'))b.appendChild(h('button',{class:'sec',on:function(){api('GET','video-link?id='+encodeURIComponent(i.projectId)).then(function(r){if(r.error){window.alert(r.error);return;}if(window.Telegram&&window.Telegram.WebApp&&window.Telegram.WebApp.openLink)window.Telegram.WebApp.openLink(location.origin+r.url);else window.location.href=r.url;});}},'⬇ Скачать MP4'));
 c.appendChild(b);c.appendChild(pv);return c;}
function previewView(p){
 if(p.error)return h('div',{class:'bad'},p.error);
 var w=h('div',{});
 w.appendChild(row('Статус',p.status));
 (p.reasons||[]).forEach(function(r){w.appendChild(h('div',{class:'hint bad'},r.message));});
 (p.warnings||[]).forEach(function(r){w.appendChild(h('div',{class:'hint warn'},'⚠ '+r));});
 if(p.repairs&&p.repairs.length)w.appendChild(h('details',{},h('summary',{},'Авто-правки: '+p.repairs.length),h('pre',{},p.repairs.join('\\n'))));
 if(p.narration)w.appendChild(h('details',{},h('summary',{},'Озвучка и раскладка ('+p.narration.length+' фрагм.)'),h('pre',{},p.narration.map(function(x){return x.n+'. ['+x.mode+' · '+x.kind+'] '+x.text;}).join('\\n'))));
 if(p.sourceText)w.appendChild(h('details',{},h('summary',{},'Исходный текст'),h('pre',{},p.sourceText)));
 if(p.cta)w.appendChild(h('details',{},h('summary',{},'Призыв'),h('pre',{},p.cta.say)));
 if(p.descriptions)w.appendChild(h('details',{},h('summary',{},'Описания для площадок'),h('pre',{},JSON.stringify(p.descriptions,null,1))));
 w.appendChild(h('details',{},h('summary',{},'История'),h('pre',{},p.history.map(function(e){return e.at.slice(0,16).replace('T',' ')+' · '+e.event+(e.detail?' · '+e.detail:'');}).join('\\n'))));
 return w;}
var selBtnNode=null;
function selBtn(){if(!selBtnNode)return;var n=Object.keys(SEL).length;selBtnNode.disabled=!n;selBtnNode.textContent='▶️ Запустить выбранные ('+n+')';}
function scriptsList(){return api('GET','content').then(function(d){
 if(d.error||!d.scripts||!listBox)return;
 var s=d.scripts;while(listBox.firstChild)listBox.removeChild(listBox.firstChild);
 var c=s.counts;listBox.appendChild(card(row('Готовы к производству',c.ready_to_produce+c.imported),row('В работе',c.producing+c.checking+c.reworking),row('Готовы / опубликованы',c.done+' / '+c.published),row('Заблокированы',c.blocked,c.blocked?'warn':'')));
 selBtnNode=h('button',{on:function(){var ids=Object.keys(SEL);if(ids.length)launch({count:ids.length,ids:ids});}},'');listBox.appendChild(selBtnNode);selBtn();
 if(!s.items.length)listBox.appendChild(card(h('div',{class:'hint'},'Очередь пуста. Импортируйте пакет сценариев выше.')));
 s.items.forEach(function(i){listBox.appendChild(scriptCard(i));});
});}
function scriptsTab(){return api('GET','content').then(function(d){
 if(d.error)return show([fail(d)]);
 if(!d.scripts)return show([h('h1',{},'Очередь сценариев'),card(h('div',{class:'hint'},'Очередь не подключена.'))]);
 listBox=h('div',{});show([h('h1',{},'Очередь сценариев'),importCard(),sec('Сценарии'),listBox]);scriptsList();
});}
function scriptsContent(s){
 var out=[];
 var done=s.items.filter(function(i){return i.status==='done'||i.status==='published';});
 var blocked=s.items.filter(function(i){return i.status==='blocked'&&!i.removed;});
 var imp=s.items.filter(function(i){return i.status==='imported'||i.status==='ready_to_produce';});
 out.push(sec('Сценарии'),card(row('Импортированные / в очереди',imp.length),row('Готовые видео',done.length,'ok'),row('Заблокированные',blocked.length,blocked.length?'warn':'')));
 if(blocked.length)out.push(sec('Заблокированные'),card.apply(null,blocked.map(function(i){return h('div',{},h('b',{},i.title),h('div',{class:'hint bad'},i.blockedReason||'причина не записана'));})));
 var scored=s.items.filter(function(i){return i.qc;});
 if(scored.length){out.push(sec('Оценки GPT-QC и замечания'));scored.forEach(function(i){var c=card(h('b',{},i.title),row('Оценка',i.qc.score==null?'нет':i.qc.score+' / 100',i.qc.verdict==='accept'?'ok':'warn'),row('Вердикт',{accept:'принято',rework:'доработка',reject:'отклонено',blocked:'заблокировано',incomplete:'не завершён'}[i.qc.verdict]||i.qc.verdict),row('Автодоработок',i.reworks));
  (i.qcIssues||[]).forEach(function(q){c.appendChild(h('div',{class:'hint '+(q.severity==='critical'?'bad':q.severity==='major'?'warn':'')},(q.at!=null?'['+q.at.toFixed(1)+' с] ':'')+q.problem+' → '+q.fix));});
  var hist=i.history.filter(function(e){return /rework|qc|доработ|проверк/i.test(e.event+' '+(e.detail||''));});
  if(hist.length)c.appendChild(h('details',{},h('summary',{},'История исправлений'),h('pre',{},hist.map(function(e){return e.at.slice(0,16).replace('T',' ')+' · '+e.event+(e.detail?' · '+e.detail:'');}).join('\\n'))));
  out.push(c);});}
 if(s.rejections.length)out.push(sec('Отказы при импорте'),card.apply(null,s.rejections.slice(0,10).map(function(x){return h('div',{},h('b',{},x.title||'без названия'),h('div',{class:'hint bad'},(x.reasons||[]).map(function(r){return r.message;}).join('; ')));})));
 return out;}

function content(){return api('GET','content').then(function(d){
 if(d.error)return show([fail(d)]);
 var n=[h('h1',{},'Контент'),sec('Библиотека видео')];
 if(!d.videos.length)n.push(card(h('div',{class:'hint'},'Роликов пока нет. Запустите производство на вкладке «Главная».')));
 d.videos.forEach(function(v){
  var c=card(h('div',{},h('b',{},v.title)),h('div',{class:'hint'},(v.durationSec?Math.round(v.durationSec)+' с · ':'')+(v.blocked?'⛔ '+v.blocked:v.media?'готов к утверждению':'ожидает сборки')));
  if(v.media){var b=h('button',{class:'sec',on:function(){var vd=h('video',{controls:'',playsinline:'',preload:'metadata',src:v.media});c.insertBefore(vd,b);b.remove();vd.play&&vd.play();}},'▶️ Предпросмотр');c.appendChild(b);}
  if(v.review){var labels={passed:'пройдена',failed:'не пройдена',not_run:'не завершена'};c.appendChild(row('Технический рендер','успешен'));c.appendChild(row('Visual QA',labels[v.review.visual]));c.appendChild(row('ИИ-оценка',labels[v.review.ai]));}
  if(v.qc){c.appendChild(row('Контроль качества',{accept:'принято',rework:'доработка',reject:'отклонено',blocked:'заблокировано',incomplete:'не завершён'}[v.qc.verdict]||v.qc.verdict,v.qc.verdict==='accept'?'ok':'warn'));c.appendChild(row('Замечания','крит. '+v.qc.critical+' · важн. '+v.qc.major+' · мелк. '+v.qc.minor));}
  else c.appendChild(h('div',{class:'hint'},'Проверка качества: нет данных'));
  if(v.script.length)c.appendChild(h('details',{},h('summary',{},'Сценарий'),h('pre',{},v.script.join('\\n'))));
  c.appendChild(h('details',{},h('summary',{},'Описания для площадок'),h('pre',{},'YouTube: '+v.captions.youtube.title+'\\n'+v.captions.youtube.caption+'\\n\\nInstagram:\\n'+v.captions.instagram.caption)));
  n.push(c);
 });
 n.push(sec('Очередь публикаций'),card.apply(null,(d.queue.length?d.queue.map(function(q){return h('div',{},row(q.title.slice(0,28),({scheduled:'запланировано',publishing:'идёт',published:'✅ опубликовано',failed:'⚠️ ошибка',uncertain:'❓ статус неизвестен',cancelled:'отменено'}[q.status]||q.status)),h('div',{class:'hint'},q.platform+' · '+q.scheduledAt.slice(0,16).replace('T',' ')+' · '+q.basis),q.error?h('div',{class:'hint bad'},q.error):null);}):[h('div',{class:'hint'},'Очередь пуста. Публикации выключены или ещё не назначены.')])));
 if(d.scripts)scriptsContent(d.scripts).forEach(function(x){n.push(x);});
 if(!d.scripts)n.push(sec('Резерв тем'),card(row('Всего',d.reserve.total),row('Неиспользованных',d.reserve.unused),row('Запланировано',d.reserve.planned),row('Использовано',d.reserve.used),row('Отклонено',d.reserve.rejected)));
 if(!d.scripts)n.push(h('details',{},h('summary',{},'По столпам'),card.apply(null,d.reserve.byPillar.map(function(p){return row(p.pillar,p.unused);}))));
 if(!d.scripts)n.push(h('details',{},h('summary',{},'История'),card.apply(null,d.history.length?d.history.map(function(e){return row(e.at.slice(0,10)+' · '+({created:'создана',planned:'запланирована',used:'использована',released:'возвращена',rejected:'отклонена',angle_rejected:'угол отклонён'}[e.event]||e.event),e.title.slice(0,40));}):[h('div',{class:'hint'},'Истории пока нет.')])));
 show(n);
});}

function analytics(){return api('GET','analytics').then(function(d){
 if(d.error)return show([fail(d)]);
 var n=[h('h1',{},'Аналитика')];
 if(d.noData)n.push(card(h('div',{class:'hint'},d.noData)));
 n.push(sec('Просмотры и вовлечённость'),card(row('Просмотры',d.totals.views),row('Лайки',d.totals.likes),row('Комментарии',d.totals.comments),row('Вовлечённость',d.totals.engagementPct==null?'нет данных':d.totals.engagementPct+' %')));
 n.push(sec('Площадки'));
 if(!d.platforms.length)n.push(card(h('div',{class:'hint'},'Данных площадок нет.')));
 d.platforms.forEach(function(p){n.push(card(h('b',{},p.platform),row('Опубликовано',p.published),row('Просмотры',p.hasStats?p.views:'нет данных')));});
 n.push(sec('Воронка: переходы → заявки → оплаты'));
 var f=d.funnel;
 if(f){
  f.sources.forEach(function(x){n.push(card(row(x.label,x.status==='connected'?'подключён':'не подключён',x.status==='connected'?'ok':'warn'),x.status==='connected'?h('div',{class:'hint'},'событий: '+x.received+(x.duplicates?' · дублей отброшено: '+x.duplicates:'')):h('div',{class:'hint'},'Нет данных: источник не подключён.')));});
  var t=f.totals;
  n.push(card(row('Переходы',t.clicks==null?'нет данных':t.clicks),row('Заявки',t.leads==null?'нет данных':t.leads),row('Оплаты',t.payments==null?'нет данных':t.payments),row('Выручка',t.revenueRub==null?'нет данных':rub(t.revenueRub)),row('Переход → заявка',f.rates.clickToLeadPct==null?'нет данных':f.rates.clickToLeadPct+' %'),row('Заявка → оплата',f.rates.leadToPaymentPct==null?'нет данных':f.rates.leadToPaymentPct+' %')));
  [['По площадкам',f.byPlatform],['По рубрикам',f.byRubric],['По роликам',f.byVideo]].forEach(function(g){if(g[1].length)n.push(h('details',{},h('summary',{},g[0]),card.apply(null,g[1].map(function(r){return row(r.label.slice(0,30),r.clicks+' / '+r.leads+' / '+r.payments+(r.revenueRub?' · '+rub(r.revenueRub):''));}))));});
 }
 n.push(sec('ChatPlace: призыв «КАК»'),card.apply(null,d.chatplace.platforms.map(function(p){return row(p.platform,p.verified?'доставка проверена':'не подтверждена',p.verified?'ok':'warn');}).concat([h('div',{class:'hint'},d.chatplace.note)])));
 show(n);
});}

function autoForm(d){
 var a=d.autonomy; var mode=h('select',{}); a.modes.forEach(function(m){var o=h('option',{value:m.id},m.label);if(m.id===a.mode)o.selected=true;mode.appendChild(o);});
 var vids=h('input',{type:'number',min:'1',max:'10',value:String(a.approval?a.approval.videos:4)});
 var cap=h('input',{type:'number',min:'1',max:String(d.limits.dailyRub),step:'0.5',value:String(a.approval?a.approval.maxRunRub:Math.min(d.limits.dailyRub,15))});
 var ack=h('input',{type:'checkbox'}); var msg=h('div',{class:'hint'});
 return card(h('div',{class:'hint'},'Автоматические режимы выключены по умолчанию. Включение — один раз, с согласием на лимиты: после этого ежедневный запуск идёт без подтверждения цены, но не выше потолка цикла и глобальных лимитов.'),
  h('label',{},'Режим'),mode,h('label',{},'Роликов в цикле (1–10)'),vids,h('label',{},'Потолок стоимости цикла, ₽ (не выше дневного лимита '+d.limits.dailyRub+' ₽)'),cap,
  h('label',{class:'row'},ack,h('span',{},'Согласен с лимитами и политикой автономного режима')),
  h('button',{on:function(){api('POST','autonomy',{mode:mode.value,videos:Number(vids.value),maxRunRub:Number(cap.value),ack:ack.checked}).then(function(r){msg.textContent=r.error?r.error:'Сохранено';msg.className='hint '+(r.error?'bad':'ok');if(!r.error)settings();});}},'Применить'),msg);}
function policyForm(d){
 var p=d.publishPolicy; var msg=h('div',{class:'hint'});
 var yt=h('input',{type:'checkbox'}),ig=h('input',{type:'checkbox'}),test=h('input',{type:'checkbox'}),ack=h('input',{type:'checkbox'});
 test.checked=true;
 var per=h('input',{type:'number',min:'1',max:'10',value:'3'}),score=h('input',{type:'number',min:'85',max:'100',value:'88'});
 var c=card(row('Политика',p.approved?'утверждена':'не утверждена',p.approved?'ok':'warn'));
 if(p.approved)c.appendChild(h('div',{class:'hint'},p.policy.platforms.join(', ')+(p.policy.testMode?' · тестовый режим':'')+' · до '+p.policy.maxPerDay+' в сутки · QC не ниже '+p.policy.minScore));
 c.appendChild(row('Флаги окружения',(p.envFlags.publishing?'публикации вкл':'публикации выкл')+', YT '+(p.envFlags.youtube?'вкл':'выкл')+', IG '+(p.envFlags.instagram?'вкл':'выкл')));
 c.appendChild(h('div',{class:'hint'},'Политика не заменяет ручное одобрение: основание автодопуска (файл, QC, контентная политика) фиксируется отдельно. Реальная публикация включается только флагами окружения после отдельной приёмки.'));
 [['YouTube',yt],['Instagram',ig],['Тестовый режим (одна площадка)',test],['Согласен с политикой автопубликации',ack]].forEach(function(x){c.appendChild(h('label',{class:'row'},x[1],h('span',{},x[0])));});
 c.appendChild(h('label',{},'Публикаций в сутки (YouTube ≤ '+p.caps.youtube+', Instagram ≤ '+p.caps.instagram+')'));c.appendChild(per);c.appendChild(h('label',{},'Минимальный балл QC (85–100)'));c.appendChild(score);
 c.appendChild(h('button',{on:function(){var pl=[];if(yt.checked)pl.push('youtube');if(ig.checked)pl.push('instagram');api('POST','publish-policy',{platforms:pl,testMode:test.checked,maxPerDay:Number(per.value),minScore:Number(score.value),ack:ack.checked}).then(function(r){msg.textContent=r.error?r.error:'Политика утверждена';msg.className='hint '+(r.error?'bad':'ok');if(!r.error)settings();});}},'Утвердить политику'));
 if(p.approved)c.appendChild(h('button',{class:'danger',on:function(){api('POST','publish-policy',{revoke:true}).then(function(){settings();});}},'Отозвать политику'));
 c.appendChild(msg);return c;}
function costs(){return Promise.all([api('GET','costs'),api('GET','storage')]).then(function(rs){var d=rs[0],sg=rs[1];
 if(d.error)return show([fail(d)]);
 var n=[h('h1',{},'Расходы'),sec('Лимиты'),card(row('Сегодня',rub(d.limits.todayRub)+' из '+d.limits.dailyRub+' ₽'),row('Месяц',rub(d.limits.monthRub)+' из '+d.limits.monthlyRub+' ₽'),row('На запрос',d.limits.perOperationRub+' ₽')),
  sec('Себестоимость ролика'),card(row('Среднее',d.avgPerVideoRub==null?'нет данных':rub(d.avgPerVideoRub)),row('Ориентир',rub(d.targetPerVideoRub)),h('div',{class:'hint'},'Ориентир продукта; глобальные лимиты он не меняет.')),sec('Циклы')];
 if(!d.runs.length)n.push(card(h('div',{class:'hint'},'Завершённых циклов ещё нет.')));
 d.runs.forEach(function(c){n.push(card(row('Цикл '+c.id+' · '+c.date,rub(c.spentRub)+' из '+rub(c.ceilingRub)),row('Готово роликов',c.ready),row('За ролик',c.perVideoRub==null?'—':rub(c.perVideoRub))));});
 if(sg&&!sg.error){n.push(sec('Диск'));var mb=function(b){return Math.round(b/1048576)+' МБ';};
  n.push(card(row('Свободно',sg.freeMb+' МБ из '+sg.totalMb+' МБ',sg.verdict==='stop'?'bad':''),row('Роликов до остановки',sg.videosUntilStop==null?'—':sg.videosUntilStop),row('Хватит при 4 / 10 в день',(sg.daysUntilStopAt4==null?'—':sg.daysUntilStopAt4)+' / '+(sg.daysUntilStopAt10==null?'—':sg.daysUntilStopAt10)+' дн.')));
  n.push(card.apply(null,sg.categories.map(function(c){return row(c.label,mb(c.bytes)+' · '+c.files+' ф.');})));
  n.push(card.apply(null,sg.policy.map(function(x){return h('div',{class:'hint'},x);})));}
 show(n);
});}

function settings(){return api('GET','settings').then(function(d){
 if(d.error)return show([fail(d)]);
 var vids=h('input',{type:'number',min:'1',max:'10',value:String(d.videosPerRun)});
 var time=h('input',{type:'time',value:d.scheduleTime||''});
 var look=h('select',{}); d.look.options.forEach(function(o){var op=h('option',{value:o.id},o.label);if(o.id===d.look.id)op.selected=true;look.appendChild(op);});
 var msg=h('div',{class:'hint'});
 var n=[h('h1',{},'Настройки'),
  card(h('label',{},'Роликов в цикле (1–10)'),vids,h('label',{},'Ежедневное предложение цикла (МСК, пусто — выкл.)'),time,h('label',{},'Образ персонажа'),look,
   h('button',{on:function(){api('POST','settings',{videosPerRun:Number(vids.value),scheduleTime:time.value,look:look.value}).then(function(r){msg.textContent=r.error?r.error:'Сохранено';msg.className='hint '+(r.error?'bad':'ok');});}},'Сохранить'),msg),
  sec('Автономность'),autoForm(d),
  sec('Автопубликация'),policyForm(d),
  sec('Стратегия'),card(row('Версия',d.strategy.version),h('details',{},h('summary',{},'Веса категорий'),h('pre',{},Object.keys(d.strategy.weights).map(function(k){return k+': '+d.strategy.weights[k];}).join('\\n')))),
  sec('Голос'),card(row(d.voice.provider,d.voice.voice)),
  sec('Интеграции'),card.apply(null,d.integrations.map(function(i){return h('div',{class:'row'},h('span',{},h('span',{class:'dot'+(i.on?' on':'')}),i.name),h('span',{class:i.on?'ok':'hint'},i.on?'подключено':'нет'));})),
  sec('Бюджетные ограничения'),card(row('На запрос',d.limits.perOperationRub+' ₽'),row('В день',d.limits.dailyRub+' ₽'),row('В месяц',d.limits.monthlyRub+' ₽'),h('div',{class:'hint'},'Лимиты меняются только владельцем в окружении сервера.')),
  sec('Публикации'),card(row('Публикация',d.publishing.enabled?'включена':'выключена'),row('Согласование','вручную'),h('div',{class:'hint'},d.publishing.note))];
 show(n);
});}

var TABS=[['home','Главная',home],['scripts','Очередь',scriptsTab],['content','Контент',content],['analytics','Данные',analytics],['costs','Расходы',costs],['settings','Настройки',settings]];
function setTab(t){tab=t;clearTimeout(timer);TABS.forEach(function(x){var b=document.getElementById('t-'+x[0]);b.className=x[0]===t?'on':'';});TABS.filter(function(x){return x[0]===t;})[0][2]();}
var nav=document.getElementById('nav');TABS.forEach(function(x){nav.appendChild(h('button',{id:'t-'+x[0],on:function(){setTab(x[0]);}},x[1]));});
setTab('home');
})();
`;

export function renderPage(nonce: string): string {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Content Factory</title><script nonce="${nonce}" src="https://telegram.org/js/telegram-web-app.js"></script><style nonce="${nonce}">${CSS}</style></head><body><div id="v"></div><nav id="nav"></nav><script nonce="${nonce}">${JS}</script></body></html>`;
}
