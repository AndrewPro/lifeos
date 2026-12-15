import { TZ, todayStr, mondayOf, addDays } from "./score.js";

const hour = new Intl.DateTimeFormat("en-US", {timeZone:TZ, hour:"numeric", hourCycle:"h23"});
const clock = new Intl.DateTimeFormat("en-US", {timeZone:TZ, hour:"numeric", minute:"2-digit"});
export function slot(at) {
  return {day:todayStr(new Date(at)), habit_id:+hour.format(at) < 12 ? "bible-am" : "bible-pm"};
}
const dated = e => e.updated_at >= 1e12;
const dayOf = e => dated(e) ? slot(e.updated_at).day : e.imported_day;
export const eventKey = e => `${e.run}:${e.chapter}`;

export function overlay(entries, manual, events) {
  for (const [key, e] of entries) if (e.habit_id.startsWith("bible-")) entries.delete(key);
  function merge(e) {
    const key = `${e.habit_id}|${e.day}`;
    if (!entries.has(key) || entries.get(key).updated_at < e.updated_at) entries.set(key, e);
  }
  manual.forEach(merge);
  for (const e of events) if (e.chapter && !e.deleted && dated(e)) {
    merge({...slot(e.updated_at), state:"yes", updated_at:e.updated_at});
  }
}

function runs(events, books) {
  const all = new Map();
  for (const e of events) if (!e.chapter) {
    const total = books[e.book];
    all.set(e.run, {...e, total, chapters:Array.from({length:total}, (_,i)=>i+1), done:new Set()});
  }
  for (const e of events) if (e.chapter && !e.deleted) all.get(e.run)?.done.add(e.chapter);
  return [...all.values()].sort((a,b)=>b.updated_at-a.updated_at).map(t=>({
    ...t, next:t.chapters.find(n=>!t.done.has(n)) ?? null,
  }));
}
export function tracks(events, books) {
  const list = runs(events, books), names = Object.keys(books);
  return [names.slice(4), names.slice(0,4)].map(options=>({
    ...list.find(t=>options.includes(t.book)), options,
  }));
}

const period = at => slot(at).habit_id === "bible-am" ? "Morning" : "Evening";
function picker(t, i) {
  return `<div class="pick-script"><select aria-label="Choose ${i ? 'Gospel' : 'New Testament book'}">
    ${t.options.map(book=>`<option ${book===t.book?'selected':''}>${book}</option>`).join("")}</select>
    <button data-random="${i}">Random</button><button data-start="${i}">Start</button></div>`;
}

function history(rows, books, today) {
  const all = runs(rows, books);
  const logs = rows.filter(e=>e.chapter && !e.deleted).sort((a,b)=>b.updated_at-a.updated_at);
  const count = start => logs.filter(e=>dayOf(e)>=start && dayOf(e)<=today).length;
  const since = addDays(today,-6);
  const days = new Set(logs.map(dayOf).filter(d=>d>=since && d<=today));
  return `<div class="script-stats">${[[count(mondayOf(today)),"This week"],[count(today.slice(0,7)+'01'),"This month"],[logs.length,"Chapters"],[all.filter(t=>!t.next).length,"Books"]].map(([n,label])=>`<span><b>${n}</b>${label}</span>`).join("")}</div>
    <p>${days.size} of the last 7 days with a reading</p>
    <details><summary>New Testament · chapter map</summary>${Object.entries(books).map(([book,n])=>{
      const read = new Set(logs.filter(e=>e.book===book).map(e=>e.chapter));
      const times = all.filter(t=>t.book===book && !t.next).length;
      return `<details><summary>${book} · ${read.size}/${n}${times?` · Finished ×${times}`:''}</summary>
        <div class="chapter-map">${Array.from({length:n},(_,k)=>`<span class="${read.has(k+1)?'read':''}">${k+1}</span>`).join('')}</div></details>`;
    }).join('')}</details>
    <details><summary class="history">Reading history · ${logs.length}</summary>
    ${logs.map(e=>`<div class="script-log"><div>${e.book} ${e.chapter}<small>${dayOf(e)||'Earlier'}${dated(e)?` · ${clock.format(e.updated_at)} PT`:' · Starting record'}</small></div><button data-undo="${eventKey(e)}">Undo</button></div>`).join('')}
    <a href="/api/export-scripture.csv" download>Download CSV</a></details>`;
}

// Optional: shown only when a `bible-am` or `bible-pm` habit exists (see config/habits.example.json).
export function scripture(store, view, today) {
  if (!store.books || !store.habits.some(h => h.id.startsWith('bible-'))) return '';
  const rows = store.scripture;
  const plan = view === 'plan';
  const body = view === 'progress' ? history(rows,store.books,today) : tracks(rows,store.books).map((t,i)=>{
    const current = rows.filter(e=>e.run===t.run && e.chapter && !e.deleted).sort((a,b)=>b.updated_at-a.updated_at);
    const last = current[0];
    const readToday = current.filter(e=>dayOf(e)===today).length;
    return `<div class="script-track" style="--tone:${i?'#bd93f9':'#ff79c6'}">
      <small>${i?'Evening · Gospels':'Morning · New Testament'}${readToday?` · ✓ ${readToday} today`:''}</small>
      <div class="script-log"><strong>${t.book} ${t.next??'complete ✓'}</strong>
      ${!plan && t.next?`<button data-log="${i}" aria-label="Mark ${t.book} ${t.next} read">✓ Read</button>`:`${t.done.size} / ${t.total}`}</div>
      <div class="reading-meter"><i style="width:${100*t.done.size/t.total}%"></i></div>
      <small>${last?`Last: ${last.book} ${last.chapter}`:'Start here'} · ${t.done.size} of ${t.total} read</small>
      ${plan||!t.next?picker(t,i):''}</div>`;
  }).join('');
  return `<section class="panel scripture"><div class="sec-row"><div class="eyebrow">Bible tracker</div>
    ${view==='today'?'<a href="#/plan">Plan</a>':view==='plan'?'1 chapter per track':'Chapters read'}</div>${body}
    ${view==='today'?`<small>Checkoffs count toward ${period(Date.now())} now · noon cutoff PT</small>`:plan?'<small>Start at chapter 1. Previous readings stay in Progress.</small>':''}</section>`;
}

export function bindScripture(root,store,toast) {
  root.addEventListener('click', async ev=>{
    const btn = ev.target.closest('.scripture button');
    if (!btn) return;
    const {log,start,random,undo} = btn.dataset;
    const t = tracks(store.scripture,store.books)[Number(log??start??random)];
    const updated_at = Date.now();
    let event, message;
    if (undo) {
      const e = store.scripture.find(e=>eventKey(e)===undo);
      if (!confirm(`Undo ${e.book} ${e.chapter}? This removes its automatic habit credit.`)) return;
      event = {...e, deleted:true, updated_at};
      message = 'Reading removed';
    } else if (log !== undefined) {
      if (!t.next) return;
      event = {run:t.run,book:t.book,chapter:t.next,updated_at};
      message = `${t.book} ${t.next} · ${period(updated_at)} ✓`;
    } else {
      const select = btn.parentElement.querySelector('select');
      if (random !== undefined) {
        const pool = t.options.filter(b=>b!==select.value);
        select.value = pool[Math.floor(Math.random()*pool.length)];
        return;
      }
      if (!confirm(`Start ${select.value} at chapter 1? Your history will be kept.`)) return;
      event = {run:crypto.randomUUID(), book:select.value, chapter:0, updated_at};
      message = `Next: ${event.book} 1`;
    }
    try { await store.saveReading(event); toast(message); }
    catch { toast("Couldn't save on this device"); }
  });
}

