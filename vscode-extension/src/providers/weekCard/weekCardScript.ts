import { MAX_FEEDBACK_LENGTH } from "../../engagement/feedbackSubmit.js";
import { WEEK_CARD_NOTE_PREFIX_MAX } from "../../engagement/weekCardFeedback.js";

/** The home card's page script: Recent, This week and Activity as tabs, the share dialog and the "do you like this card"
 *  question. It needs `vscode` and the shared share-canvas script; every string that came from the engine is shown with
 *  textContent. The Recent Sessions section is moved into the first tab while the card shows, and back out otherwise. */
export function getWeekCardScript(): string {
  return String.raw`
    const WEEK_AUTO_MS = 8000;
    const WEEK_RELOAD_MS = 60000;
    const WEEK_RETRY_MS = 15000;
    const WEEK_NOTE_MAX = ${MAX_FEEDBACK_LENGTH - WEEK_CARD_NOTE_PREFIX_MAX};
    const weekCardEl = document.getElementById('week-card');
    const weekState = {
      enabled: null, status: 'idle', requestedAt: 0, week: null, signature: '', tab: '', tabBy: 'default', userMoved: false,
      hiddenByUser: false, activityNoted: false, weekShownSent: false, pendingOpen: false, autoArmed: false, autoDone: false, autoTimer: 0,
      autoLeft: WEEK_AUTO_MS, autoSince: 0, hovering: false, focused: false, waitVisible: false, step: 'none',
      share: { image: '', blob: null, caption: '', opener: null, run: 0 },
    };
    const WEEK_TABS = ['recent', 'week', 'activity'];
    const WEEK_PANES = { recent: 'week-pane-recent', week: 'week-slide-week', activity: 'week-slide-activity' };
    const WEEK_TAB_NAMES = { recent: 'Recent sessions', week: 'Your week', activity: 'Activity map' };
    const WEEK_ICONS = {
      ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
      time: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>',
      guard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8.5-8 9-4.5-.5-8-4-8-9V6z"/></svg>',
      up: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v11"/><path d="M15 5.9 14 10h5.8a2 2 0 0 1 1.9 2.5l-1.7 7a2 2 0 0 1-1.9 1.5H7V10l4-8a2 2 0 0 1 4 0z"/></svg>',
      down: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 14V3"/><path d="M9 18.1 10 14H4.2a2 2 0 0 1-1.9-2.5l1.7-7A2 2 0 0 1 5.9 3H17v11l-4 8a2 2 0 0 1-4 0z"/></svg>',
    };

    function weekEl(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }
    function weekAdd(parent) {
      for (let i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
      return parent;
    }
    function weekClear(node) {
      while (node.firstChild) node.removeChild(node.firstChild);
    }
    function weekIcon(name) {
      const holder = weekEl('span', 'week-icon');
      holder.innerHTML = WEEK_ICONS[name];
      return holder.firstChild || holder;
    }
    function weekPlural(count, one, many) {
      return count === 1 ? one : many;
    }
    function weekTokens(value) {
      return value >= 1e6 ? (value / 1e6).toFixed(1) + 'M' : value >= 1e3 ? Math.round(value / 1e3) + 'k' : String(value);
    }
    function weekButton(className, label, id) {
      const button = weekEl('button', className, label);
      button.setAttribute('type', 'button');
      if (id) button.setAttribute('id', id);
      return button;
    }
    function weekReducedMotion() {
      try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (error) { return false; }
    }
    function weekHomeVisible() {
      const hero = document.getElementById('ready-hero-section');
      const zero = document.getElementById('zero-state');
      return !!hero && hero.style.display !== 'none' && (!zero || zero.style.display !== 'none');
    }

    function weekFilesLine(week) {
      const line = weekEl('div', 'week-headline');
      const files = Number(week.files_changed) || 0;
      const projects = Number(week.projects) || 0;
      weekAdd(line, weekEl('span', 'week-big', shareNumber(files)),
        weekEl('span', 'week-what', weekPlural(files, 'file', 'files') + ' changed' + (projects > 0 ? ' in ' + shareNumber(projects) + weekPlural(projects, ' project', ' projects') : '')));
      return line;
    }

    function weekFact(kind, parts) {
      const row = weekEl('div', 'week-fact ' + kind);
      row.appendChild(weekIcon(kind));
      const body = weekEl('span');
      parts.forEach(part => body.appendChild(typeof part === 'string' ? document.createTextNode(part) : part));
      row.appendChild(body);
      return row;
    }

    function weekBiggestMeta(task) {
      const tests = task.tests === 'green' ? 'tests green' : task.tests === 'failed' ? 'tests failed'
        : task.tests === 'unknown' ? 'test result unknown' : 'no tests run';
      const meta = [task.files + ' ' + weekPlural(task.files, 'file', 'files'), tests];
      if (task.seconds) meta.push(shareDuration(task.seconds));
      return meta.join(' · ');
    }

    function weekIsNew(week) {
      return !(week.sessions > 0) && Object.keys(week.activity && typeof week.activity === 'object' ? week.activity : {}).length === 0;
    }
    function weekMapDays(week) {
      const days = Math.floor(Number(week.activity_days));
      return days > 0 ? Math.min(days, 400) : 126;
    }

    function weekHasResults(week) {
      return !!week && Number(week.tasks) > 0 && ['files_changed', 'check_runs', 'risky_stopped', 'sensitive_kept'].some(key => Number(week[key]) > 0);
    }

    function weekRenderEmpty(slide, week) {
      const brandNew = weekIsNew(week);
      weekAdd(slide,
        weekEl('div', 'week-empty-title', brandNew ? 'Your first week starts here' : 'No file changes yet this week'),
        weekEl('div', 'week-empty-text', brandNew
          ? 'Run a task that changes files in a Git project. Files changed, tests that passed, agent time and risky commands stopped add up here, from receipts written by code.'
          : 'Files changed, tests and risky commands stopped add up here when a task edits files in a Git project.'));
    }

    function weekRenderWeek(slide, week) {
      weekClear(slide);
      if (!weekHasResults(week)) { weekRenderEmpty(slide, week); return; }
      const changed = Number(week.files_changed) > 0;
      if (changed) {
        slide.appendChild(weekFilesLine(week));
        slide.appendChild(weekAdd(weekEl('div', 'week-lines'),
          weekEl('span', 'week-add', '+' + shareNumber(week.lines_added)), document.createTextNode(' / '),
          weekEl('span', 'week-del', '−' + shareNumber(week.lines_removed)), document.createTextNode(' lines')));
      } else {
        slide.appendChild(weekEl('div', 'week-empty-title', 'No file changes yet this week'));
      }
      const facts = weekEl('div', 'week-facts');
      if (week.tasks_with_tests > 0) {
        const parts = ['Tests ran ' + week.test_runs + '× · ended green in ', weekEl('strong', null, week.tasks_tests_green + ' of ' + week.tasks_with_tests), ' ' + weekPlural(week.tasks_with_tests, 'task', 'tasks')];
        if (week.check_runs > week.test_runs) parts.push(' · ' + (week.check_runs - week.test_runs) + ' lint or build ' + weekPlural(week.check_runs - week.test_runs, 'run', 'runs'));
        facts.appendChild(weekFact('ok', parts));
      } else if (week.check_runs > 0) {
        facts.appendChild(weekFact('ok', ['Checks ran ' + week.check_runs + '× (lint or build, no tests)']));
      }
      if (week.agent_seconds > 0 || week.plans_approved > 0) {
        const parts = [];
        if (week.agent_seconds > 0) parts.push('The agent worked ', weekEl('strong', null, shareDuration(week.agent_seconds)));
        if (week.plans_approved > 0) parts.push((parts.length ? ' · ' : '') + 'you approved ' + week.plans_approved + ' ' + weekPlural(week.plans_approved, 'plan', 'plans'));
        facts.appendChild(weekFact('time', parts));
      }
      if (week.risky_stopped > 0 || week.sensitive_kept > 0) {
        const parts = [];
        if (week.risky_stopped > 0) {
          parts.push('Stopped ', weekEl('strong', null, week.risky_stopped + ' risky ' + weekPlural(week.risky_stopped, 'command', 'commands')));
          if (Array.isArray(week.risky_examples) && week.risky_examples.length) {
            parts.push(' (');
            week.risky_examples.forEach((example, index) => {
              if (index) parts.push(', ');
              parts.push(weekEl('code', null, example));
            });
            parts.push(')');
          }
        }
        if (week.sensitive_kept > 0) parts.push((parts.length ? ' · ' : '') + 'kept sensitive files private ' + week.sensitive_kept + '×');
        facts.appendChild(weekFact('guard', parts));
      }
      if (facts.firstChild) slide.appendChild(facts);
      if (week.biggest) {
        slide.appendChild(weekAdd(weekEl('div', 'week-biggest'),
          weekEl('div', 'week-biggest-k', 'Biggest task'), weekEl('div', 'week-biggest-task', week.biggest.title),
          weekEl('div', 'week-biggest-m', weekBiggestMeta(week.biggest))));
      }
      if (changed) {
        const actions = weekEl('div', 'week-actions');
        const share = weekButton('week-btn primary', 'Share my week', 'week-share-open');
        share.addEventListener('click', () => weekOpenShare(share));
        actions.appendChild(share);
        slide.appendChild(actions);
      }
      if (week.truncated) slide.appendChild(weekEl('div', 'week-fine', 'This is a very large history, so some of it is not counted.'));
    }

    function weekRenderActivity(slide, week) {
      weekClear(slide);
      const days = shareDays(week.activity, weekMapDays(week), new Date());
      const stats = usageActivityStats(days);
      const sessions = days.reduce((total, day) => total + day.count, 0);
      const tokens = days.reduce((total, day) => total + day.tokens, 0);
      const map = weekEl('div', 'week-map');
      map.innerHTML = usageGridSvg(days, 320, 'var(--vscode-descriptionForeground, #8b8b8b)', {
        minWidth: '0', focusable: false, emptyColor: 'var(--vscode-widget-border, rgba(128, 128, 128, 0.3))',
        label: sessions + ' ' + weekPlural(sessions, 'session', 'sessions') + ' in the last 18 weeks, current streak ' + stats.current + ' ' + weekPlural(stats.current, 'day', 'days'),
      });
      slide.appendChild(map);
      if (sessions === 0) {
        slide.appendChild(weekEl('div', 'week-empty-text', 'Your map fills in as you work, one square a day.'));
      } else {
        slide.appendChild(weekAdd(weekEl('div', 'week-map-foot'),
          weekAdd(weekEl('span'), weekEl('strong', null, shareNumber(sessions)), document.createTextNode(' ' + weekPlural(sessions, 'session', 'sessions'))),
          weekAdd(weekEl('span'), weekEl('strong', null, weekTokens(tokens)), document.createTextNode(' tokens')),
          weekAdd(weekEl('span'), weekEl('strong', null, String(stats.current)), document.createTextNode('-day streak'))));
      }
    }

    function weekRender() {
      const week = weekState.week;
      if (!week) return;
      weekRenderWeek(document.getElementById('week-slide-week'), week);
      weekRenderActivity(document.getElementById('week-slide-activity'), week);
    }

    function weekRecentAvailable() {
      const section = document.getElementById('recent-sessions-section');
      const list = document.getElementById('recent-sessions-list');
      if (!section || !list || section.style.display === 'none') return false;
      return Array.from(list.querySelectorAll('.recent-session-card')).some(card => !card.classList.contains('skeleton'));
    }

    function weekMountRecent(inside) {
      const section = document.getElementById('recent-sessions-section');
      const pane = document.getElementById('week-pane-recent');
      if (!section || !pane) return;
      if (inside) {
        if (section.parentNode !== pane) pane.appendChild(section);
      } else if (section.parentNode === pane && weekCardEl.parentNode) {
        weekCardEl.parentNode.insertBefore(section, weekCardEl);
      }
    }

    function weekLayout() {
      if (weekState.enabled !== true || !weekState.week) {
        weekMountRecent(false);
        if (weekState.enabled === false && weekState.hiddenByUser) weekShowNote();
        else weekCardEl.hidden = true;
        return;
      }
      const recent = weekRecentAvailable();
      const single = !recent && weekIsNew(weekState.week);
      const shown = { recent, week: true, activity: !single };
      weekMountRecent(recent);
      WEEK_TABS.forEach(name => { document.getElementById('week-tab-' + name).hidden = !shown[name]; });
      document.getElementById('week-tabs').hidden = single;
      document.getElementById('week-card-title').hidden = !single;
      document.getElementById('week-card-note').hidden = true;
      document.getElementById('week-card-body').hidden = false;
      const holdStill = weekState.hovering || weekState.focused;
      if (!shown[weekState.tab] || (weekState.tabBy === 'default' && !holdStill)) {
        weekState.tab = recent ? 'recent' : 'week';
        weekState.tabBy = 'default';
      }
      weekCardEl.hidden = false;
      const focused = document.activeElement;
      const focusLost = !!focused && focused.getAttribute && focused.getAttribute('role') === 'tab' && focused.hidden;
      weekShowTab(weekState.tab, false);
      if (focusLost) document.getElementById('week-tab-' + weekState.tab).focus();
    }

    function weekSeen() {
      return !weekCardEl.hidden && weekHomeVisible() && !document.hidden;
    }

    function weekNoteShown() {
      if (weekState.tab !== 'week' || weekState.weekShownSent || !weekSeen()) return;
      weekState.weekShownSent = true;
      vscode.postMessage({ type: 'week_card_week_shown' });
    }

    function weekShareOpen() {
      const dialog = weekDialog();
      return !!dialog && (dialog.open === true || dialog.hasAttribute('open'));
    }

    /** Opens on This week when the host offered it, once the person can see the card and is not pointing at it, and
     *  never over a tab they picked. An offer that arrives while the view is hidden waits until it is seen. */
    function weekTryAutoOpen() {
      if (!weekState.pendingOpen) return false;
      if (weekState.tabBy === 'user' || !weekHasResults(weekState.week) || weekState.hovering || weekState.focused || weekShareOpen()) {
        weekState.pendingOpen = false;
        return false;
      }
      if (!weekHomeVisible() || document.hidden) return false;
      weekState.pendingOpen = false;
      if (weekState.tab === 'week' && weekState.tabBy === 'auto') return false;
      weekState.tab = 'week';
      weekState.tabBy = 'auto';
      weekState.userMoved = false;
      weekState.autoArmed = true;
      weekState.autoDone = false;
      weekState.autoLeft = WEEK_AUTO_MS;
      vscode.postMessage({ type: 'week_card_auto_opened' });
      return true;
    }

    function weekHomeShown() {
      if (weekState.enabled === true && weekState.week) {
        weekTryAutoOpen();
        weekLayout();
        weekScheduleAuto();
      }
      weekRequest(false);
    }

    function weekHomeHidden() {
      weekPauseAuto();
      weekState.autoArmed = false;
      weekState.tabBy = 'default';
    }

    function weekSyncRecent() {
      if (weekCardEl && weekState.enabled === true && weekState.week) weekLayout();
    }

    function weekSyncFeedback() {
      const box = document.getElementById('week-card-feedback');
      const askWithoutResults = weekState.step === 'ask' && !weekHasResults(weekState.week);
      box.hidden = !box.firstChild || weekState.tab === 'recent' || weekCardEl.hidden || askWithoutResults;
    }

    function weekShowTab(tab, user) {
      weekState.tab = tab;
      WEEK_TABS.forEach(name => {
        const active = name === tab;
        document.getElementById(WEEK_PANES[name]).hidden = !active;
        const button = document.getElementById('week-tab-' + name);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
        button.setAttribute('tabindex', active ? '0' : '-1');
      });
      const week = weekState.week;
      const range = week ? shareRangeLabel(week.window, false) : '';
      document.getElementById('week-card-sub').textContent = tab === 'week' ? 'Last 7 days' + (range ? ' · ' + range : '')
        : tab === 'activity' ? 'Last 18 weeks · UTC days' : '';
      document.getElementById('week-card-all').hidden = tab !== 'recent';
      document.getElementById('week-card-hide').hidden = tab === 'recent';
      weekSyncFeedback();
      weekNoteShown();
      if (user) {
        document.getElementById('week-card-live').textContent = WEEK_TAB_NAMES[tab];
        if (tab === 'activity' && !weekState.activityNoted) {
          weekState.activityNoted = true;
          vscode.postMessage({ type: 'week_card_event', event: 'slide_activity' });
        }
      }
    }

    function weekGo(tab, user) {
      if (user) { weekState.userMoved = true; weekState.tabBy = 'user'; weekPauseAuto(); }
      weekShowTab(tab, user);
    }

    function weekPauseAuto() {
      if (!weekState.autoTimer) return;
      clearTimeout(weekState.autoTimer);
      weekState.autoTimer = 0;
      weekState.autoLeft = Math.max(1000, weekState.autoLeft - (Date.now() - weekState.autoSince));
    }
    function weekResumeAuto() {
      if (!weekState.autoArmed || weekState.autoDone || weekState.userMoved || weekState.autoTimer || weekState.hovering || weekState.focused) return;
      weekState.autoSince = Date.now();
      weekState.autoTimer = setTimeout(weekAutoFire, weekState.autoLeft);
    }
    function weekScheduleAuto() {
      if (!weekState.autoArmed || weekState.autoDone || weekState.userMoved || weekState.autoTimer || weekCardEl.hidden) return;
      if (weekReducedMotion()) { weekState.autoDone = true; return; }
      weekResumeAuto();
    }
    function weekAutoFire() {
      weekState.autoTimer = 0;
      if (weekState.autoDone || weekState.userMoved || !weekState.autoArmed) return;
      if (weekReducedMotion() || !weekHomeVisible() || weekShareOpen()) { weekState.autoDone = true; return; }
      if (document.hidden) { weekState.autoLeft = WEEK_AUTO_MS; weekState.waitVisible = true; return; }
      weekState.autoDone = true;
      if (weekState.tab === 'week' && !document.getElementById('week-tab-activity').hidden) weekShowTab('activity', false);
    }

    function weekShowNote() {
      weekCardEl.hidden = false;
      document.getElementById('week-card-body').hidden = true;
      document.getElementById('week-card-note').hidden = false;
      const open = document.getElementById('week-card-open-settings');
      if (open) open.focus();
    }

    function weekSetEnabled(enabled) {
      const wasOn = weekState.enabled === true;
      weekState.enabled = enabled;
      if (enabled) {
        weekState.hiddenByUser = false;
        if (!wasOn) weekState.status = 'idle';
        weekLayout();
        weekRequest();
        return;
      }
      weekPauseAuto();
      weekCloseShare();
      weekLayout();
    }

    function weekRequest(engineStarted) {
      if (weekState.enabled !== true || weekState.status === 'loading' || !weekHomeVisible()) return;
      const now = Date.now();
      const retryNow = engineStarted === true && weekState.status === 'error';
      if (!retryNow && weekState.status !== 'idle' && now - weekState.requestedAt < (weekState.status === 'error' ? WEEK_RETRY_MS : WEEK_RELOAD_MS)) return;
      weekState.status = 'loading';
      weekState.requestedAt = now;
      vscode.postMessage({ type: 'week_card_load' });
    }

    function weekReceive(msg) {
      if (weekState.enabled !== true) return;
      if (!msg.ok || !msg.week || typeof msg.week !== 'object') {
        weekState.status = 'error';
        weekLayout();
        return;
      }
      weekState.status = 'ready';
      weekState.week = msg.week;
      const signature = JSON.stringify(msg.week);
      if (signature !== weekState.signature) { weekState.signature = signature; weekRender(); }
      if (msg.open === 'week' && weekHasResults(msg.week)) weekState.pendingOpen = true;
      weekTryAutoOpen();
      weekLayout();
      if (msg.feedback !== weekState.step) weekApplyFeedback({ step: msg.feedback });
      weekScheduleAuto();
    }

    function weekApplyFeedback(msg) {
      weekState.step = msg.step || 'none';
      const box = document.getElementById('week-card-feedback');
      const hadFocus = box.contains(document.activeElement);
      const typed = document.getElementById('week-note-input');
      const kept = typed ? typed.value : '';
      weekClear(box);
      const busy = msg.busy === true;
      if (weekState.step === 'ask') {
        weekAdd(box, weekEl('span', null, 'Do you like this card?'));
        const up = weekButton('week-thumb', null, 'week-rate-up'); up.innerHTML = WEEK_ICONS.up; up.setAttribute('aria-label', 'I like this card'); up.disabled = busy;
        const down = weekButton('week-thumb', null, 'week-rate-down'); down.innerHTML = WEEK_ICONS.down; down.setAttribute('aria-label', 'I do not like this card'); down.disabled = busy;
        up.addEventListener('click', () => vscode.postMessage({ type: 'week_card_rate', rating: 'up' }));
        down.addEventListener('click', () => vscode.postMessage({ type: 'week_card_rate', rating: 'down' }));
        const never = weekButton('week-link', "Don't ask again", 'week-rate-never');
        never.addEventListener('click', () => vscode.postMessage({ type: 'week_card_feedback_never' }));
        weekAdd(box, up, down, never);
      } else if (weekState.step === 'note-up' || weekState.step === 'note-down') {
        const label = weekEl('label', null, weekState.step === 'note-up' ? 'Thanks! Anything to add? (optional)' : 'Sorry about that. What would you change? (optional)');
        label.setAttribute('for', 'week-note-input');
        const input = weekEl('input'); input.setAttribute('id', 'week-note-input'); input.setAttribute('type', 'text'); input.setAttribute('maxlength', String(WEEK_NOTE_MAX));
        input.value = kept;
        const send = weekButton('week-btn', 'Send', 'week-note-send'); send.disabled = busy;
        const skip = weekButton('week-link', 'Skip', 'week-note-skip');
        const sendNote = () => vscode.postMessage({ type: 'week_card_note', message: input.value });
        send.addEventListener('click', sendNote);
        input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); sendNote(); } });
        skip.addEventListener('click', () => vscode.postMessage({ type: 'week_card_note_skip' }));
        weekAdd(box, label, input, send, skip);
        if (!typed || hadFocus) input.focus();
      } else if (msg.notice) {
        weekAdd(box, weekEl('span', null, msg.notice));
      }
      if (msg.error) box.appendChild(weekEl('span', 'week-feedback-error', msg.error)).setAttribute('role', 'alert');
      weekSyncFeedback();
    }

    function weekHide() {
      weekState.hiddenByUser = true;
      vscode.postMessage({ type: 'week_card_hide' });
    }

    function weekDialog() {
      return document.getElementById('week-share-dialog');
    }
    function weekCloseShare() {
      const dialog = weekDialog();
      if (!dialog) return;
      if (typeof dialog.close === 'function') dialog.close(); else dialog.removeAttribute('open');
    }
    function weekShareStatus(text) {
      document.getElementById('week-share-status').textContent = text;
    }
    function weekShareButtons(enabled) {
      ['week-share-save', 'week-share-copy-image', 'week-share-caption'].forEach(id => { document.getElementById(id).disabled = !enabled; });
    }

    async function weekRenderShare() {
      const run = ++weekState.share.run;
      weekShareButtons(false);
      try {
        const logo = document.getElementById('week-brand-logo');
        if (logo && !logo.complete && logo.decode) await logo.decode();
        if (run !== weekState.share.run) return;
        const format = document.getElementById('week-share-format').value;
        const { canvas, facts } = shareWeekCanvas(format, weekState.week, document.getElementById('week-share-projects').checked, logo);
        weekState.share.image = canvas.toDataURL('image/png');
        weekState.share.blob = null;
        if (canvas.toBlob) canvas.toBlob(blob => { if (run === weekState.share.run) weekState.share.blob = blob; }, 'image/png');
        weekState.share.caption = shareWeekCaption(weekState.week);
        const preview = document.getElementById('week-share-preview');
        preview.src = weekState.share.image;
        preview.alt = 'Share image: ' + facts.files + ' files changed, ' + facts.added + ' / ' + facts.removed + ' lines, ' + facts.time + ' of agent work, ' + facts.stopped + ' risky commands stopped';
        weekShareStatus('');
        weekShareButtons(true);
      } catch (error) {
        weekState.share.image = '';
        weekShareStatus('Could not create the image. Close the preview and try again.');
      }
    }

    function weekOpenShare(opener) {
      const dialog = weekDialog();
      if (!dialog || !weekState.week) return;
      weekState.userMoved = true;
      weekPauseAuto();
      weekState.share.opener = opener || null;
      weekRenderShare();
      if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
      vscode.postMessage({ type: 'week_card_event', event: 'share_opened' });
    }

    async function weekCopyImage() {
      try {
        if (!weekState.share.blob || !window.ClipboardItem || !navigator.clipboard || !navigator.clipboard.write) throw new Error('unsupported');
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': weekState.share.blob })]);
        weekShareStatus('Image copied. Paste it into your post.');
        vscode.postMessage({ type: 'week_card_event', event: 'share_copied' });
      } catch (error) {
        weekShareStatus('This view cannot copy images. Use Save PNG instead.');
      }
    }

    function weekShareResult(msg) {
      weekShareButtons(!!weekState.share.image);
      if (msg.success) {
        weekCloseShare();
        document.getElementById('week-card-live').textContent = 'Weekly card saved.';
        return;
      }
      weekShareStatus(msg.cancelled ? 'Save cancelled.' : 'Could not save the PNG. Try another folder.');
    }

    function weekCardMessage(msg) {
      if (!weekCardEl || !msg || typeof msg !== 'object') return;
      if (msg.type === 'week_card_config') weekSetEnabled(msg.enabled === true);
      else if (msg.type === 'week_card_data') weekReceive(msg);
      else if (msg.type === 'week_card_feedback_state') weekApplyFeedback(msg);
      else if (msg.type === 'week_card_image_result') weekShareResult(msg);
      else if (msg.type === 'week_card_caption_result') weekShareStatus(msg.success === true ? 'Caption copied. Paste it into your post.' : 'Could not copy the caption. Try again.');
    }

    if (weekCardEl) {
      weekCardEl.addEventListener('mouseenter', () => { weekState.hovering = true; weekPauseAuto(); });
      weekCardEl.addEventListener('mouseleave', () => { weekState.hovering = false; weekResumeAuto(); });
      weekCardEl.addEventListener('focusin', () => { weekState.focused = true; weekPauseAuto(); });
      weekCardEl.addEventListener('focusout', event => {
        if (event.relatedTarget && weekCardEl.contains(event.relatedTarget)) return;
        weekState.focused = false;
        weekResumeAuto();
      });
      document.getElementById('week-card-hide').addEventListener('click', weekHide);
      WEEK_TABS.forEach(name => {
        const button = document.getElementById('week-tab-' + name);
        button.addEventListener('click', () => weekGo(name, true));
        button.addEventListener('keydown', event => {
          const visible = WEEK_TABS.filter(tab => !document.getElementById('week-tab-' + tab).hidden);
          const at = visible.indexOf(name);
          const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (at + 1) % visible.length
            : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (at - 1 + visible.length) % visible.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : -1;
          if (next < 0 || at < 0) return;
          event.preventDefault();
          weekGo(visible[next], true);
          document.getElementById('week-tab-' + visible[next]).focus();
        });
      });
      document.getElementById('week-card-open-settings').addEventListener('click', () => vscode.postMessage({ type: 'open_personalisation' }));
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        if (weekTryAutoOpen()) {
          weekLayout();
          weekScheduleAuto();
        }
        weekNoteShown();
        if (!weekState.waitVisible) return;
        weekState.waitVisible = false;
        weekResumeAuto();
      });
      const shareDialog = weekDialog();
      if (shareDialog) {
        document.getElementById('week-share-close').addEventListener('click', weekCloseShare);
        shareDialog.addEventListener('close', () => {
          const opener = weekState.share.opener;
          weekState.share.opener = null;
          if (opener && typeof opener.focus === 'function') opener.focus();
        });
        ['week-share-format', 'week-share-projects'].forEach(id => document.getElementById(id).addEventListener('change', weekRenderShare));
        document.getElementById('week-share-save').addEventListener('click', () => {
          if (!weekState.share.image) return;
          weekShareButtons(false);
          weekShareStatus('Choose where to save your PNG…');
          vscode.postMessage({ type: 'week_card_save_image', image: weekState.share.image, format: document.getElementById('week-share-format').value });
        });
        document.getElementById('week-share-caption').addEventListener('click', () => {
          if (!weekState.share.caption) return;
          weekShareStatus('');
          vscode.postMessage({ type: 'week_card_copy_caption', caption: weekState.share.caption });
        });
        document.getElementById('week-share-copy-image').addEventListener('click', weekCopyImage);
      }
    }
  `;
}
