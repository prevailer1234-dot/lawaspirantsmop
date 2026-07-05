(() => {
  const SUBJECTS = ['english', 'literature', 'government', 'crs'];
  const SUBJECT_LABELS = { english:'English', literature:'Literature', government:'Government', crs:'CRS' };
  const username = (window.SESSION && window.SESSION.username) || '';

  let activeSubject = (window.SESSION && window.SESSION.activeSubject) || 'english';
  let subjectState = {};
  let globalRemaining = 20 * 60;
  let globalInterval = null;
  let syncInterval = null;
  const subjectIntervals = {};

  function format(seconds) {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function shuffleArray(array) {
    for (let i = array.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
  }

  function shuffleSubjectQuestions(subject) {
    const panel = document.querySelector(`.subject-panel[data-subject="${subject}"]`);
    if (!panel) return;
    const cards = Array.from(panel.querySelectorAll('.mcq-question'));
    if (cards.length <= 1) return;

    const shuffled = shuffleArray(cards.slice());
    shuffled.forEach((card, index) => {
      card.dataset.index = index;
      const progress = card.querySelector('.question-progress');
      if (progress) {
        progress.textContent = `Question ${index + 1} of ${shuffled.length}`;
      }
      card.classList.toggle('active', index === 0);
    });
    const form = panel.querySelector('.subject-form');
    if (!form) return;
    form.innerHTML = '';
    shuffled.forEach(card => form.appendChild(card));
    updateQuestionHeader(subject);
  }

  function shuffleSubjectOptions(subject) {
    const panel = document.querySelector(`.subject-panel[data-subject="${subject}"]`);
    if (!panel) return;
    const questions = panel.querySelectorAll('.mcq-question');
    questions.forEach(question => {
      const optionContainer = question.querySelector('.options');
      if (!optionContainer) return;
      const options = Array.from(optionContainer.querySelectorAll('.mcq-option'));
      if (options.length <= 1) return;
      const shuffled = shuffleArray(options.slice());
      shuffled.forEach(option => optionContainer.appendChild(option));
    });
  }

  function shuffleAllSubjects() {
    SUBJECTS.forEach(subject => shuffleSubjectQuestions(subject));
  }

  async function syncAndStart() {
    const resp = await fetch('/time-status');
    const json = await resp.json();
    if (json.error) return window.location.reload();
    globalRemaining = json.globalRemaining;
    subjectState = json.subjects || {};
    renderSubjectStatus();
    renderActiveSubject();
    startGlobalTimer(globalRemaining);
    SUBJECTS.forEach(subject => {
      const state = subjectState[subject] || { status:'Not Started', remaining:300 };
      updateSubjectTimerDisplay(subject, state.remaining ?? 300);
      if (state.status === 'Completed') {
        disableSubject(subject);
      }
    });
    const activeState = subjectState[activeSubject] || { status:'Not Started', remaining:300 };
    if (activeState.status === 'In Progress') {
      startSubjectTimer(activeSubject, activeState.remaining ?? 300);
    } else if (activeState.status === 'Not Started') {
      await fetch(`/subject/start/${activeSubject}`, { method: 'POST' });
      startSubjectTimer(activeSubject, 300);
      subjectState[activeSubject] = { status:'In Progress', remaining:300 };
      renderSubjectStatus();
    }
    if (syncInterval) clearInterval(syncInterval);
    syncInterval = setInterval(pollTimeStatus, 5000);
  }

  function renderSubjectStatus() {
    const statusList = document.getElementById('section-status');
    const statusSubject = document.getElementById('status-subject');
    const statusGlobal = document.getElementById('status-global');
    statusList.innerHTML = '';
    statusSubject.textContent = SUBJECT_LABELS[activeSubject];
    statusGlobal.textContent = format(globalRemaining);

    SUBJECTS.forEach(subject => {
      const state = subjectState[subject] || { status:'Not Started', remaining:300 };
      const item = document.createElement('li');
      item.textContent = `${SUBJECT_LABELS[subject]} — ${state.status === 'Completed' ? 'Done' : format(state.remaining || 300)}`;
      if (state.status === 'Completed') item.classList.add('completed');
      statusList.appendChild(item);
    });
  }

  function updateQuestionHeader(subject) {
    const activePanel = document.querySelector(`.subject-panel[data-subject="${subject}"]`);
    if (!activePanel) return;
    const questionNumberEls = activePanel.querySelectorAll('.current-question-number');
    const totalQuestionEls = activePanel.querySelectorAll('.total-questions');
    const mcqQuestions = activePanel.querySelectorAll('.mcq-question');
    let total = mcqQuestions.length;
    let current = 1;
    if (mcqQuestions.length) {
      const active = activePanel.querySelector('.mcq-question.active');
      if (active) {
        current = Number(active.dataset.index) + 1;
      }
    } else {
      const inputs = activePanel.querySelectorAll('input[type="text"], input:not([type]):not([type="radio"]), textarea');
      total = inputs.length;
    }
    questionNumberEls.forEach(el => el.textContent = String(current));
    totalQuestionEls.forEach(el => el.textContent = String(total));
  }

  function renderActiveSubject() {
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.subject === activeSubject);
    });
    document.querySelectorAll('.subject-panel').forEach(panel => {
      panel.classList.toggle('active', panel.dataset.subject === activeSubject);
    });
    document.getElementById('status-subject').textContent = SUBJECT_LABELS[activeSubject];
    renderQuestionPalette();
    updateQuestionHeader(activeSubject);
    renderAnswerCount();
  }

  function showQuestion(subject, index) {
    const questions = document.querySelectorAll(`.subject-panel[data-subject="${subject}"] .mcq-question`);
    if (!questions.length) return;
    const clampedIndex = Math.max(0, Math.min(index, questions.length - 1));
    questions.forEach(q => q.classList.toggle('active', Number(q.dataset.index) === clampedIndex));
    const activePanel = document.querySelector(`.subject-panel[data-subject="${subject}"]`);
    if (activePanel) {
      activePanel.querySelectorAll('.current-question-number').forEach(el => el.textContent = clampedIndex + 1);
      activePanel.querySelectorAll('.total-questions').forEach(el => el.textContent = questions.length);
    }
    renderQuestionPalette();
    renderAnswerCount();
  }

  function startGlobalTimer(initial) {
    const display = document.getElementById('global-timer');
    if (globalInterval) clearInterval(globalInterval);
    if (initial <= 0) {
      display.textContent = '00:00';
      finishAll();
      return;
    }
    display.textContent = format(initial);
    if (initial < 60) display.classList.add('low');
    globalInterval = setInterval(() => {
      globalRemaining = Math.max(0, globalRemaining - 1);
      display.textContent = format(globalRemaining);
      if (globalRemaining < 60) display.classList.add('low');
      if (globalRemaining <= 0) {
        clearInterval(globalInterval);
        finishAll();
      }
    }, 1000);
  }

  async function pollTimeStatus() {
    const resp = await fetch('/time-status');
    const json = await resp.json();
    if (json.error) return;
    globalRemaining = json.globalRemaining;
    subjectState = json.subjects || {};
    renderSubjectStatus();
    document.getElementById('global-timer').textContent = format(globalRemaining);
    SUBJECTS.forEach(subject => {
      const state = subjectState[subject] || { status:'Not Started', remaining:300 };
      updateSubjectTimerDisplay(subject, state.remaining ?? 300);
      if (state.status === 'Completed') disableSubject(subject);
    });
    const activeState = subjectState[activeSubject] || { status:'Not Started', remaining:300 };
    if (activeState.status === 'In Progress') {
      if (!subjectIntervals[activeSubject]) {
        startSubjectTimer(activeSubject, activeState.remaining ?? 300);
      }
    }
    if (globalRemaining <= 0) {
      finishAll();
    }
  }

  function startSubjectTimer(subject, remaining) {
    if (subject !== activeSubject) return;
    const panel = document.querySelector(`.subject-panel[data-subject="${subject}"]`);
    if (!panel) return;
    const display = panel.querySelector('.subject-timer');
    if (subjectIntervals[subject]) clearInterval(subjectIntervals[subject]);
    let rem = Math.max(0, remaining);
    if (display) display.textContent = format(rem);
    subjectIntervals[subject] = setInterval(async () => {
      if (subject !== activeSubject) {
        clearInterval(subjectIntervals[subject]);
        return;
      }
      rem = Math.max(0, rem - 1);
      display.textContent = format(rem);
      if (rem <= 0) {
        clearInterval(subjectIntervals[subject]);
        await autoSubmitSubject(subject);
      }
    }, 1000);
  }

  function updateSubjectTimerDisplay(subject, remaining) {
    const panel = document.querySelector(`.subject-panel[data-subject="${subject}"]`);
    const display = panel ? panel.querySelector('.subject-timer') : null;
    if (display) display.textContent = format(Math.max(0, remaining));
    updateSubjectTimerBadge(subject, remaining);
    // No per-question timer; only section timer is shown.
  }

  function updateSubjectTimerBadge(subject, remaining) {
    const panel = document.querySelector(`.subject-panel[data-subject="${subject}"]`);
    if (!panel) return;
    panel.querySelectorAll('.subject-timer').forEach(el => el.textContent = format(Math.max(0, remaining)));
  }

  function renderQuestionPalette() {
    const palette = document.getElementById('question-palette');
    if (!palette) return;
    const activePanel = document.querySelector(`.subject-panel[data-subject="${activeSubject}"]`);
    if (!activePanel) {
      palette.innerHTML = '';
      return;
    }
    const questions = Array.from(activePanel.querySelectorAll('.mcq-question'));
    palette.innerHTML = '';
    if (activeSubject !== 'english' || questions.length === 0) return;
    questions.forEach((question, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = String(index + 1);
      btn.className = `palette-btn${question.classList.contains('active') ? ' active' : ''}`;
      btn.addEventListener('click', () => showQuestion('english', index));
      palette.appendChild(btn);
    });
  }

  function renderAnswerCount() {
    const countEl = document.getElementById('answer-count');
    const totalEl = document.getElementById('answer-total');
    if (!countEl || !totalEl) return;
    const activePanel = document.querySelector(`.subject-panel[data-subject="${activeSubject}"]`);
    if (!activePanel) return;
    const mcqQuestions = activePanel.querySelectorAll('.mcq-question');
    let total = mcqQuestions.length;
    let answered = activePanel.querySelectorAll('.mcq-question input[type="radio"]:checked').length;
    if (!total) {
      const inputs = Array.from(activePanel.querySelectorAll('input[type="text"], input:not([type]):not([type="radio"]), textarea'));
      total = inputs.length;
      answered = inputs.filter(input => String(input.value || '').trim() !== '').length;
    }
    countEl.textContent = `${answered}/${total} Answered`;
    totalEl.textContent = String(total);
  }

  function disableSubject(subject) {
    const form = document.querySelector(`.subject-panel[data-subject="${subject}"] .subject-form`);
    if (form) {
      form.querySelectorAll('input,button').forEach(el => el.disabled = true);
    }
  }

  async function clearSubjectTimer(subject) {
    if (subjectIntervals[subject]) {
      clearInterval(subjectIntervals[subject]);
      delete subjectIntervals[subject];
    }
  }

  async function setSubjectActive(subject) {
    if (subject === activeSubject) return;
    await fetch(`/subject/pause/${activeSubject}`, { method: 'POST' });
    await clearSubjectTimer(activeSubject);
    activeSubject = subject;
    renderActiveSubject();
    await fetch(`/subject/start/${subject}`, { method: 'POST' });
    const resp = await fetch('/time-status');
    const data = await resp.json();
    if (!data.error) {
      subjectState = data.subjects;
      renderSubjectStatus();
      const state = subjectState[subject] || { remaining:300, status:'In Progress' };
      updateSubjectTimerDisplay(subject, state.remaining || 300);
      if (state.status === 'In Progress') {
        startSubjectTimer(subject, state.remaining || 300);
      }
    }
  }

  async function autoSubmitSubject(subject) {
    const form = document.querySelector(`.subject-panel[data-subject="${subject}"] .subject-form`);
    if (!form) return;
    const data = new FormData(form);
    const obj = Object.fromEntries(data.entries());
    await fetch(`/submit/${subject}`, { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(obj) });
    disableSubject(subject);
    const resp = await fetch('/time-status');
    const json = await resp.json();
    if (json.globalRemaining <= 0 || Object.values(json.subjects).every(s => s.status === 'Completed')) {
      return window.location.href = '/student/review';
    }
    subjectState = json.subjects;
    renderSubjectStatus();
    updateSubjectTimerBadge(subject, 0);
  }

  async function finishAll() {
    await fetch('/submit/finish', { method:'POST' }).catch(() => {});
    window.location.href = '/student/review';
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => setSubjectActive(btn.dataset.subject));
    });
    if (activeSubject) {
      renderActiveSubject();
    }

    document.querySelectorAll('.subject-form').forEach(form => {
      form.addEventListener('submit', event => {
        event.preventDefault();
      });
    });

    function attachNavButtons() {
      document.querySelectorAll('.next-btn').forEach(button => {
        button.addEventListener('click', event => {
          const card = event.currentTarget.closest('.mcq-question');
          const panel = event.currentTarget.closest('.subject-panel');
          if (!card || !panel) return;
          const subject = panel.dataset.subject;
          const nextIndex = Number(card.dataset.index) + 1;
          showQuestion(subject, nextIndex);
        });
      });
      document.querySelectorAll('.prev-btn').forEach(button => {
        button.addEventListener('click', event => {
          const card = event.currentTarget.closest('.mcq-question');
          const panel = event.currentTarget.closest('.subject-panel');
          if (!card || !panel) return;
          const subject = panel.dataset.subject;
          const prevIndex = Number(card.dataset.index) - 1;
          showQuestion(subject, prevIndex);
        });
      });
    }

    attachNavButtons();
    renderQuestionPalette();
    renderAnswerCount();

    const shuffleButton = document.getElementById('shuffle-btn');
    if (shuffleButton) {
      shuffleButton.addEventListener('click', () => {
        shuffleSubjectQuestions(activeSubject);
        renderQuestionPalette();
        renderAnswerCount();
      });
    }

    const shuffleOptionsButton = document.getElementById('shuffle-options-btn');
    if (shuffleOptionsButton) {
      shuffleOptionsButton.addEventListener('click', () => {
        shuffleSubjectOptions(activeSubject);
      });
    }

    const submitButton = document.getElementById('submit-all-btn');
    const scoreModal = document.getElementById('score-modal');
    const finalScore = document.getElementById('final-score');
    const finalPercent = document.getElementById('final-percent');
    const goReviewBtn = document.getElementById('go-review-btn');

    if (submitButton) {
      submitButton.addEventListener('click', async () => {
        const forms = document.querySelectorAll('.subject-form');
        const payload = {};
        forms.forEach(form => {
          new FormData(form).forEach((value, key) => {
            payload[key] = value;
          });
        });
        const response = await fetch('/submit/finish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (response.ok) {
          const data = await response.json();
          if (data.score != null) {
            finalScore.textContent = data.score + ' / 400';
            finalPercent.textContent = data.percent != null ? data.percent + '% overall' : '';
            scoreModal.style.display = 'flex';
          } else {
            window.location.href = data.redirect || '/student/review';
          }
        } else {
          alert('Unable to submit exam at this time. Please try again.');
        }
      });
    }

    if (goReviewBtn) {
      goReviewBtn.addEventListener('click', () => {
        window.location.href = '/student/review';
      });
    }

    let blurTimer = null;
    window.addEventListener('blur', () => {
      blurTimer = setTimeout(async () => {
        await fetch('/anticheat/terminate', { method:'POST' });
        alert('Exam terminated and submitted automatically due to focus loss exceeding 10 seconds.');
        window.location.href = '/';
      }, 10000);
    });
    window.addEventListener('focus', () => {
      if (blurTimer) clearTimeout(blurTimer);
    });

    syncAndStart();
  });
})();
