(() => {
  'use strict';

  const MODES = { focus: 25 * 60, short: 5 * 60, long: 15 * 60 };
  const KEY_TODOS = 'onebaitime.todos.v1';
  const KEY_MODE = 'onebaitime.mode.v1';

  const $ = (id) => document.getElementById(id);
  const clock = $('clock');
  const greeting = $('greeting');
  const today = $('today');
  const pomodoroTime = $('pomodoroTime');
  const pomodoroState = $('pomodoroState');
  const timerToggle = $('timerToggle');
  const progressBar = $('progressBar');
  const todoList = $('todoList');
  const todoInput = $('todoInput');
  const todoStat = $('todoStat');

  let mode = 'focus';
  let remaining = MODES[mode];
  let running = false;
  let ticker = null;
  let todos = [];

  function pad(v) { return String(v).padStart(2, '0'); }

  function renderClock() {
    const now = new Date();
    clock.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    today.textContent = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()]}`;
    const h = now.getHours();
    greeting.textContent = h < 6 ? '夜深了，注意休息' : h < 11 ? '早上好，开始新的一天' : h < 14 ? '中午好，记得吃饭' : h < 18 ? '下午好，继续保持' : '晚上好，辛苦了';
  }

  function renderTimer() {
    pomodoroTime.textContent = `${pad(Math.floor(remaining / 60))}:${pad(remaining % 60)}`;
    const total = MODES[mode];
    progressBar.style.width = `${Math.max(0, (remaining / total) * 100)}%`;
    pomodoroState.textContent = running ? '进行中' : remaining === total ? '待开始' : '已暂停';
  }

  function setMode(next) {
    mode = next;
    remaining = MODES[mode];
    stopTimer();
    try { localStorage.setItem(KEY_MODE, mode); } catch (_) { /* 忽略 */ }
    document.querySelectorAll('#modeSwitch button').forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('active', active);
    });
    renderTimer();
  }

  function stopTimer() {
    running = false;
    if (ticker) { clearInterval(ticker); ticker = null; }
    timerToggle.textContent = '开始';
  }

  function startTimer() {
    running = true;
    timerToggle.textContent = '暂停';
    ticker = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        remaining = 0;
        stopTimer();
        renderTimer();
        if (window.confirm('计时结束，休息一下吧。再开一轮？')) {
          remaining = MODES[mode];
          startTimer();
        }
        return;
      }
      renderTimer();
    }, 1000);
    renderTimer();
  }

  function readTodos() {
    try {
      const value = JSON.parse(localStorage.getItem(KEY_TODOS) || '[]');
      return Array.isArray(value) ? value : [];
    } catch (_) { return []; }
  }

  function saveTodos() {
    try { localStorage.setItem(KEY_TODOS, JSON.stringify(todos)); } catch (_) { /* 忽略 */ }
  }

  function renderTodos() {
    todoList.innerHTML = '';
    const done = todos.filter((t) => t.done).length;
    todoStat.textContent = `${done} / ${todos.length}`;

    if (!todos.length) {
      const empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = '还没有待办，写下一件事吧。';
      todoList.appendChild(empty);
      return;
    }

    todos.forEach((item, index) => {
      const li = document.createElement('li');
      if (item.done) li.className = 'done';

      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = item.done;
      check.setAttribute('aria-label', `完成 ${item.text}`);
      check.addEventListener('change', () => {
        todos[index].done = check.checked;
        saveTodos();
        renderTodos();
      });

      const text = document.createElement('span');
      text.className = 'text';
      text.textContent = item.text;

      const remove = document.createElement('button');
      remove.className = 'remove';
      remove.type = 'button';
      remove.textContent = '×';
      remove.title = `删除 ${item.text}`;
      remove.setAttribute('aria-label', `删除 ${item.text}`);
      remove.addEventListener('click', () => {
        todos.splice(index, 1);
        saveTodos();
        renderTodos();
      });

      li.append(check, text, remove);
      todoList.appendChild(li);
    });
  }

  $('todoForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const value = todoInput.value.trim();
    if (!value) return;
    todos.push({ text: value, done: false });
    saveTodos();
    todoInput.value = '';
    renderTodos();
  });

  $('clearDone').addEventListener('click', () => {
    todos = todos.filter((t) => !t.done);
    saveTodos();
    renderTodos();
  });

  document.querySelectorAll('#modeSwitch button').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  timerToggle.addEventListener('click', () => {
    if (running) stopTimer(); else startTimer();
  });

  $('timerReset').addEventListener('click', () => setMode(mode));

  let savedMode = 'focus';
  try { savedMode = localStorage.getItem(KEY_MODE) || 'focus'; } catch (_) { /* 忽略 */ }
  todos = readTodos();

  renderClock();
  setInterval(renderClock, 1000);
  setMode(MODES[savedMode] ? savedMode : 'focus');
  renderTodos();
})();
