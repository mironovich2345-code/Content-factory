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
nav{position:fixed;left:0;right:0;bottom:0;display:flex;background:var(--bg);border-top:1px solid var(--line);padding-bottom:env(safe-area-inset-bottom)}nav button{background:none;color:var(--hint);border-radius:0;margin:0;padding:12px 4px;font-size:13px;font-weight:500}nav button.on{color:var(--btn);font-weight:700}
video{width:100%;border-radius:12px;background:#000;max-height:60vh}details{margin:6px 0}summary{cursor:pointer;color:var(--hint)}pre{white-space:pre-wrap;font:13px/1.4 inherit;margin:6px 0}
input,select{font:inherit;width:100%;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--fg);margin:4px 0 10px}label{font-size:14px;color:var(--hint)}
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
function card(){var c=h('div',{class:'card'});for(var i=0;i<arguments.length;i++)c.appendChild(arguments[i]);return c;}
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
 } else {
  n.push(card(h('div',{class:'hint'},'Производство'),h('div',{},'Роликов в цикле: '+d.videosPerRun),h('button',{on:launch},'▶️ Запустить производство'),r?h('div',{class:'hint'},'Последний цикл '+r.id+': '+r.statusLine):null));
 }
 n.push(sec('Автопилот'),autoCard(d.autonomy,r));
 n.push(sec('Расходы'),card(row('Сегодня',rub(d.spend.todayRub)+' из '+d.spend.dailyLimitRub+' ₽'),row('Месяц',rub(d.spend.monthRub)+' из '+d.spend.monthlyLimitRub+' ₽'),row('Лимит на запрос',d.spend.perOperationLimitRub+' ₽')));
 n.push(sec('Ролики'),card(row('Готово',d.totals.ready),row('Опубликовано',d.totals.published),d.publishingEnabled?null:h('div',{class:'hint'},'Публикации выключены.')));
 if(r&&r.items.length){n.push(sec('Текущий цикл'),card.apply(null,r.items.map(function(i){return row(i.title,{ready:'✅ готов',queued:'в очереди',rendering:'рендер',blocked:'⛔ заблокирован',failed:'⚠️ сбой'}[i.state]||i.state);})));}
 show(n);
 clearTimeout(timer); if(r&&r.active)timer=setTimeout(function(){if(tab==='home')home();},5000);
});}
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
function launch(){api('POST','offer').then(function(o){
 if(o.error)return show([fail(o)]);
 var n=[h('h1',{},'Запуск производства')];
 if(o.kind==='active'){n.push(card(h('div',{},'Цикл уже идёт: '+o.status)));}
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
 n.push(sec('Резерв тем'),card(row('Всего',d.reserve.total),row('Неиспользованных',d.reserve.unused),row('Запланировано',d.reserve.planned),row('Использовано',d.reserve.used),row('Отклонено',d.reserve.rejected)));
 n.push(h('details',{},h('summary',{},'По столпам'),card.apply(null,d.reserve.byPillar.map(function(p){return row(p.pillar,p.unused);}))));
 n.push(h('details',{},h('summary',{},'История'),card.apply(null,d.history.length?d.history.map(function(e){return row(e.at.slice(0,10)+' · '+({created:'создана',planned:'запланирована',used:'использована',released:'возвращена',rejected:'отклонена',angle_rejected:'угол отклонён'}[e.event]||e.event),e.title.slice(0,40));}):[h('div',{class:'hint'},'Истории пока нет.')])));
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

var TABS=[['home','Главная',home],['content','Контент',content],['analytics','Аналитика',analytics],['costs','Расходы',costs],['settings','Настройки',settings]];
function setTab(t){tab=t;clearTimeout(timer);TABS.forEach(function(x){var b=document.getElementById('t-'+x[0]);b.className=x[0]===t?'on':'';});TABS.filter(function(x){return x[0]===t;})[0][2]();}
var nav=document.getElementById('nav');TABS.forEach(function(x){nav.appendChild(h('button',{id:'t-'+x[0],on:function(){setTab(x[0]);}},x[1]));});
setTab('home');
})();
`;

export function renderPage(nonce: string): string {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Content Factory</title><script nonce="${nonce}" src="https://telegram.org/js/telegram-web-app.js"></script><style nonce="${nonce}">${CSS}</style></head><body><div id="v"></div><nav id="nav"></nav><script nonce="${nonce}">${JS}</script></body></html>`;
}
