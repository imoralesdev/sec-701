const $app = document.getElementById('app');
const $status = document.getElementById('status');
const EXAM_SIZE = 90, EXAM_MINUTES = 90;

// localStorage puede fallar (modo privado); la app sigue funcionando sin guardar
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('sp701.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sp701.' + k, JSON.stringify(v)); } catch {} },
};

let db, byId, session = null, timer = null;
let stats = store.get('stats', {});           // id -> {seen, ok}
let settings = { key: 'pdf', ...store.get('settings', {}) };

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const keyOf = q => (settings.key === 'suggested' && q.review?.suggested) || q.answer;
const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));

// Convierte texto con bloques ``` y tablas en HTML seguro
function format(text) {
  return text.split(/```(?:\w+)?\n?/).map((part, i) => {
    if (i % 2) return `<pre>${esc(part.trimEnd())}</pre>`;
    return part.split(/\n{2,}/).filter(b => b.trim()).map(b =>
      b.trim().startsWith('|') ? `<pre>${esc(b.trim())}</pre>` : `<p>${esc(b.trim())}</p>`).join('');
  }).join('');
}

function setView(html) { $app.innerHTML = html; window.scrollTo(0, 0); }
const on = (sel, fn, ev = 'click') => $app.querySelectorAll(sel).forEach(el => el.addEventListener(ev, fn));

function saveSession() { store.set('session', session); }
function stopTimer() { clearInterval(timer); timer = null; $status.textContent = ''; }

/* ---------- Inicio ---------- */
function home() {
  stopTimer();
  session = null;
  const seen = db.questions.filter(q => stats[q.id]);
  const failed = seen.filter(q => !stats[q.id].ok);
  const saved = store.get('session', null);
  setView(`
    <h1>Práctica Security+</h1>
    <p class="muted">${db.total} preguntas · vistas ${seen.length} · correctas en el último intento ${seen.length - failed.length} · por repasar ${failed.length}</p>
    ${saved ? `<div class="card row spread"><span>Tienes una sesión sin terminar (${saved.mode === 'exam' ? 'examen' : 'estudio'}).</span>
      <span class="row"><button class="btn primary" id="resume">Continuar</button><button class="btn" id="discard">Descartar</button></span></div>` : ''}

    <div class="card">
      <h2 style="margin-top:0">Simulacro de examen</h2>
      <p class="muted">${EXAM_SIZE} preguntas, ${EXAM_MINUTES} minutos, repartidas según el peso de cada dominio. Sin respuestas hasta el final.</p>
      <button class="btn primary" id="exam">Empezar simulacro</button>
    </div>

    <div class="card">
      <h2 style="margin-top:0">Modo estudio</h2>
      <p class="muted">Respuesta inmediata después de cada pregunta.</p>
      <label class="field">Tema
        <select id="topic">
          <option value="all">Todos los dominios</option>
          ${db.domains.map(d => `<optgroup label="Dominio ${d.id}: ${esc(d.name)}">
            <option value="d${d.id}">Todo el dominio ${d.id}</option>
            ${db.objectives.filter(o => o.domain === d.id).map(o => `<option value="o${o.id}">${o.id} ${esc(o.name)}</option>`).join('')}
          </optgroup>`).join('')}
        </select>
      </label>
      <label class="field">Preguntas
        <select id="which">
          <option value="all">Todas</option>
          <option value="new">Solo las no vistas</option>
          <option value="failed">Solo las falladas</option>
          <option value="review">Solo con clave dudosa</option>
        </select>
      </label>
      <label class="field">Cantidad (vacío = todas)<input type="number" id="count" min="1" inputmode="numeric" placeholder="Todas"></label>
      <button class="btn primary" id="study">Estudiar</button>
      <p id="empty" class="muted" role="status"></p>
    </div>

    <div class="card">
      <label class="field">Calificar con
        <select id="key">
          <option value="pdf">Clave original del PDF</option>
          <option value="suggested">Clave sugerida (corrige las dudosas)</option>
        </select>
      </label>
      <details><summary>Progreso por dominio</summary>
        ${db.domains.map(d => {
          const all = db.questions.filter(q => q.domain === d.id);
          const ok = all.filter(q => stats[q.id]?.ok).length;
          return `<p>${d.id}. ${esc(d.name)} <span class="muted">${ok}/${all.length} · ${d.weight}% del examen</span></p><div class="bar"><i style="width:${100 * ok / all.length}%"></i></div>`;
        }).join('')}
        <p><button class="btn" id="reset">Borrar progreso</button></p>
      </details>
    </div>`);

  const $key = $app.querySelector('#key');
  $key.value = settings.key;
  $key.onchange = () => { settings.key = $key.value; store.set('settings', settings); };
  on('#resume', () => { session = saved; session.mode === 'exam' ? startClock() : null; show(); });
  on('#discard', () => { store.set('session', null); home(); });
  on('#exam', startExam);
  on('#study', startStudy);
  on('#reset', () => { if (confirm('¿Borrar todo el progreso guardado?')) { stats = {}; store.set('stats', stats); store.set('session', null); home(); } });
}

/* ---------- Sesiones ---------- */
function newSession(mode, questions) {
  session = {
    mode, i: 0,
    items: questions.map(q => ({ id: q.id, order: shuffle(q.options.map(o => o.id)), picked: [], checked: false, flag: false })),
    deadline: mode === 'exam' ? Date.now() + EXAM_MINUTES * 60000 : null,
  };
  saveSession();
}

function startExam() {
  // reparto por mayor residuo para que siempre sumen EXAM_SIZE
  const quota = db.domains.map(d => ({ d, n: Math.floor(EXAM_SIZE * d.weight / 100), r: (EXAM_SIZE * d.weight / 100) % 1 }));
  let left = EXAM_SIZE - quota.reduce((s, x) => s + x.n, 0);
  [...quota].sort((a, b) => b.r - a.r).forEach(x => { if (left-- > 0) x.n++; });
  const picked = quota.flatMap(x => shuffle(db.questions.filter(q => q.domain === x.d.id)).slice(0, x.n));
  newSession('exam', shuffle(picked));
  startClock();
  show();
}

function startStudy() {
  const topic = $app.querySelector('#topic').value, which = $app.querySelector('#which').value;
  const count = parseInt($app.querySelector('#count').value, 10);
  let list = db.questions.filter(q =>
    topic === 'all' || (topic[0] === 'd' ? q.domain === +topic.slice(1) : q.objective === topic.slice(1)));
  if (which === 'new') list = list.filter(q => !stats[q.id]);
  if (which === 'failed') list = list.filter(q => stats[q.id] && !stats[q.id].ok);
  if (which === 'review') list = list.filter(q => q.review);
  if (!list.length) { $app.querySelector('#empty').textContent = 'No hay preguntas con ese filtro.'; return; }
  list = shuffle(list);
  if (count > 0) list = list.slice(0, count);
  newSession('study', list);
  show();
}

function startClock() {
  clearInterval(timer);
  const tick = () => {
    const s = Math.max(0, Math.round((session.deadline - Date.now()) / 1000));
    $status.textContent = `⏱ ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    if (!s) finish();
  };
  timer = setInterval(tick, 1000);
  tick();
}

function record(item) {
  const q = byId[item.id];
  const ok = same(item.picked, keyOf(q));
  stats[q.id] = { seen: (stats[q.id]?.seen || 0) + 1, ok };
  store.set('stats', stats);
}

/* ---------- Pregunta ---------- */
function optionsHtml(q, item, reveal) {
  const key = keyOf(q), multi = q.answer.length > 1;
  return item.order.map((id, n) => {
    const o = q.options.find(x => x.id === id), picked = item.picked.includes(id);
    let cls = '', tag = '';
    if (reveal && key.includes(id)) { cls = 'correct'; tag = picked ? '✓ Tu respuesta' : 'Correcta'; }
    else if (reveal && picked) { cls = 'wrong'; tag = '✗ Tu respuesta'; }
    return `<label class="opt ${cls}"><input type="${multi ? 'checkbox' : 'radio'}" name="o" value="${id}" ${picked ? 'checked' : ''} ${reveal ? 'disabled' : ''}>
      <span><b>${'ABCDEFGH'[n]}.</b> ${esc(o.text)}</span><span class="tag">${tag}</span></label>`;
  }).join('');
}

function extrasHtml(q) {
  const texts = ids => ids.map(id => q.options.find(o => o.id === id).text).join(' + ');
  let h = '';
  if (q.review) {
    h += `<div class="note"><b>Revisa esta clave.</b> ${esc(q.review.note)}`;
    if (q.review.suggested) h += `<br><b>PDF:</b> ${esc(texts(q.answer))}<br><b>Sugerida:</b> ${esc(texts(q.review.suggested))}`;
    h += `</div>`;
  }
  if (q.addedPrompt) h += `<p class="muted">El PDF no traía la frase final de la pregunta; se añadió para completarla.</p>`;
  if (q.feedback) h += `<details class="card"><summary>Explicación del PDF</summary>${format(q.feedback.replace(/\*\*/g, ''))}</details>`;
  return h;
}

function show() {
  const item = session.items[session.i], q = byId[item.id], exam = session.mode === 'exam';
  const reveal = !exam && item.checked, last = session.i === session.items.length - 1;
  if (!exam) $status.textContent = `${session.items.filter(x => x.checked && same(x.picked, keyOf(byId[x.id]))).length} correctas`;
  setView(`
    <div class="row spread muted"><span>Pregunta ${session.i + 1} de ${session.items.length}</span><span>Dominio ${q.objective} · #${q.number}</span></div>
    <div class="bar"><i style="width:${100 * (session.i + 1) / session.items.length}%"></i></div>
    <div class="card q">${format(q.question)}${q.answer.length > 1 ? `<p class="muted">Selecciona ${q.answer.length} opciones.</p>` : ''}</div>
    <fieldset style="border:0;padding:0;margin:0"><legend hidden>Opciones</legend>${optionsHtml(q, item, reveal)}</fieldset>
    ${reveal ? `<p class="result ${same(item.picked, keyOf(q)) ? 'ok' : 'bad'}" role="status">${same(item.picked, keyOf(q)) ? '¡Correcto!' : 'Incorrecto'}</p>${extrasHtml(q)}` : ''}
    <div class="row spread" style="margin-top:14px">
      <button class="btn" id="prev" ${session.i ? '' : 'disabled'}>Anterior</button>
      ${exam ? `<button class="btn" id="flag" aria-pressed="${item.flag}">${item.flag ? '★ Marcada' : '☆ Marcar'}</button>` : ''}
      ${!exam && !item.checked ? `<button class="btn primary" id="check" ${item.picked.length === q.answer.length ? '' : 'disabled'}>Comprobar</button>`
        : `<button class="btn primary" id="next">${last ? 'Terminar' : 'Siguiente'}</button>`}
    </div>
    ${exam ? `<div class="grid">${session.items.map((x, n) => `<button data-n="${n}" class="${x.picked.length === byId[x.id].answer.length ? 'done' : ''} ${x.flag ? 'flag' : ''} ${n === session.i ? 'cur' : ''}">${n + 1}</button>`).join('')}</div>
      <p><button class="btn" id="end">Entregar examen</button></p>`
      : `<p><button class="btn" id="end">Terminar ahora</button></p>`}`);

  on('input[name=o]', e => {
    let picked = [...$app.querySelectorAll('input[name=o]:checked')].map(x => x.value);
    if (picked.length > q.answer.length) { e.target.checked = false; return; }
    item.picked = picked; saveSession();
    const check = $app.querySelector('#check');
    if (check) check.disabled = picked.length !== q.answer.length;
    $app.querySelector(`.grid button[data-n="${session.i}"]`)?.classList.toggle('done', picked.length === q.answer.length);
  }, 'change');
  const go = n => { session.i = n; saveSession(); show(); };
  on('#prev', () => go(session.i - 1));
  on('#next', () => last ? (exam ? confirmFinish() : finish()) : go(session.i + 1));
  on('#check', () => { item.checked = true; record(item); saveSession(); show(); });
  on('#flag', () => { item.flag = !item.flag; saveSession(); show(); });
  on('.grid button', e => go(+e.target.dataset.n));
  on('#end', () => exam ? confirmFinish() : finish());
}

function confirmFinish() {
  const missing = session.items.filter(x => x.picked.length !== byId[x.id].answer.length).length;
  if (confirm(missing ? `Te faltan ${missing} preguntas por contestar. ¿Entregar?` : '¿Entregar examen?')) finish();
}

/* ---------- Resultados ---------- */
function finish() {
  const exam = session.mode === 'exam';
  stopTimer();
  // en estudio solo cuentan las comprobadas; en examen cuentan todas
  const items = exam ? session.items : session.items.filter(x => x.checked);
  if (exam) items.forEach(record);
  store.set('session', null);
  const wrong = items.filter(x => !same(x.picked, keyOf(byId[x.id])));
  const ok = items.length - wrong.length, pct = items.length ? Math.round(100 * ok / items.length) : 0;
  setView(`
    <h1>Resultado</h1>
    <div class="card"><div class="big">${pct}%</div><p>${ok} correctas de ${items.length}</p>
      ${exam ? `<p class="muted">El examen real usa una escala de 100 a 900 (aprueba con 750), que no es un porcentaje directo. Como meta de práctica, apunta a 85% o más.</p>` : ''}</div>
    <div class="card">${db.domains.map(d => {
      const all = items.filter(x => byId[x.id].domain === d.id);
      if (!all.length) return '';
      const good = all.filter(x => !wrong.includes(x)).length;
      return `<p>${d.id}. ${esc(d.name)} <span class="muted">${good}/${all.length}</span></p><div class="bar"><i style="width:${100 * good / all.length}%"></i></div>`;
    }).join('') || '<p>No comprobaste ninguna pregunta.</p>'}</div>
    <div class="row">${wrong.length ? `<button class="btn primary" id="retry">Repetir las ${wrong.length} falladas</button>` : ''}<button class="btn" id="back">Inicio</button></div>
    ${wrong.length ? '<h2>Para repasar</h2>' : ''}
    ${wrong.map(x => { const q = byId[x.id]; return `<div class="card"><div class="muted">#${q.number} · ${q.objective}</div><div class="q">${format(q.question)}</div>${optionsHtml(q, x, true)}${extrasHtml(q)}</div>`; }).join('')}`);
  // los grupos de radio de la revisión necesitan nombres distintos para conservar la marca
  $app.querySelectorAll('.card').forEach((c, n) => c.querySelectorAll('input').forEach(i => { i.name = 'r' + n; i.checked = i.defaultChecked; }));
  session = null;
  on('#back', home);
  on('#retry', () => { newSession('study', shuffle(wrong.map(x => byId[x.id]))); show(); });
}

/* ---------- Arranque ---------- */
document.getElementById('home').onclick = () => db && home();
fetch('data/questions.json')
  .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then(data => { db = data; byId = Object.fromEntries(db.questions.map(q => [q.id, q])); home(); })
  .catch(() => setView('<p>No se pudieron cargar las preguntas. Revisa tu conexión y recarga la página.</p>'));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
