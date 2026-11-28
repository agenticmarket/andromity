/** Page script shared by every webview that draws a branded share image or the GitHub-style activity grid:
 *  the Usage tab and the home card. It defines functions only and reads no page state of its own. */
export function getShareCanvasScript(): string {
  return String.raw`
    const usageColors = ['#1b2833', '#174c36', '#217a46', '#32b45b', '#6ee787'];
    const shareFormats = { square: [1080, 1080], landscape: [1200, 675], story: [1080, 1920] };
    const shareMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    function usageLevel(tokens, max) {
      return tokens <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil(Math.sqrt(tokens / Math.max(1, max)) * 4)));
    }

    function shareDays(daily, count, now = new Date()) {
      const total = Math.min(400, Math.max(1, Math.floor(Number(count)) || 1));
      const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      const start = new Date(end);
      start.setUTCDate(start.getUTCDate() - total + 1);
      const days = [];
      for (let i = 0; i < total; i++) {
        const date = new Date(start);
        date.setUTCDate(date.getUTCDate() + i);
        const key = date.toISOString().slice(0, 10);
        const data = (daily || {})[key] || {};
        days.push({ key, date, tokens: Number(data.tokens) || 0, count: Number(data.count) || 0, cost: Number(data.cost) || 0 });
      }
      return days;
    }

    function usageActivityStats(days) {
      let best = 0, streak = 0, active = 0;
      days.forEach(day => {
        if (day.tokens > 0) { active++; streak++; best = Math.max(best, streak); }
        else streak = 0;
      });
      // An unfinished UTC day should not end yesterday's streak.
      let index = days.length - 1;
      if (index >= 0 && days[index].tokens === 0) index--;
      let current = 0;
      while (index >= 0 && days[index--].tokens > 0) current++;
      return { active, best, current };
    }

    function usageGridSvg(days, width = 900, textColor = 'var(--text-muted)', options = {}) {
      const focusable = options.focusable !== false;
      const palette = options.emptyColor ? [options.emptyColor, ...usageColors.slice(1)] : usageColors;
      const offset = days[0].date.getUTCDay();
      const weeks = Math.ceil((offset + days.length) / 7);
      const step = Math.min(30, (width - 54) / weeks);
      const size = step - Math.max(2, step * .18);
      const height = 42 + step * 7 + 32;
      const max = Math.max(1, ...days.map(day => day.tokens));
      let content = '';
      let lastMonth = -1;
      days.forEach((day, index) => {
        const column = Math.floor((offset + index) / 7);
        const row = (offset + index) % 7;
        if ((index === 0 || row === 0) && day.date.getUTCMonth() !== lastMonth) {
          const label = day.date.toLocaleDateString('en', { month: 'short', timeZone: 'UTC' });
          content += '<text x="' + (50 + column * step) + '" y="22" fill="' + textColor + '" font-size="12">' + label + '</text>';
          lastMonth = day.date.getUTCMonth();
        }
        const title = day.key + ': ' + day.tokens.toLocaleString() + ' tokens · ' + day.count + ' sessions (UTC)';
        content += '<rect class="usage-day"' + (focusable ? ' tabindex="0"' : '') + ' role="img" aria-label="' + title + '" x="' + (50 + column * step) + '" y="' + (36 + row * step) + '" width="' + size + '" height="' + size + '" rx="2" fill="' + palette[usageLevel(day.tokens, max)] + '"><title>' + title + '</title></rect>';
      });
      [1, 3, 5].forEach(row => {
        content += '<text x="0" y="' + (36 + row * step + size * .8) + '" fill="' + textColor + '" font-size="11">' + ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][row] + '</text>';
      });
      content += '<text x="' + (width - 164) + '" y="' + (height - 6) + '" fill="' + textColor + '" font-size="11">Less</text>';
      palette.forEach((color, index) => {
        content += '<rect x="' + (width - 132 + index * 16) + '" y="' + (height - 17) + '" width="12" height="12" rx="2" fill="' + color + '"/>';
      });
      content += '<text x="' + (width - 45) + '" y="' + (height - 6) + '" fill="' + textColor + '" font-size="11">More</text>';
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height + '" style="width:100%;min-width:' + (options.minWidth || '520px') + '" aria-label="' + (options.label || 'Daily session token activity') + '" role="img">' + content + '</svg>';
    }

    function shareCanvasFrame(format, logo, headline, subline) {
      const dimensions = shareFormats[format] || shareFormats.square;
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = dimensions;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      const w = canvas.width, h = canvas.height;
      const story = format === 'story', landscape = format === 'landscape';
      const pad = 64, top = story ? 260 : 56;
      const gradient = ctx.createLinearGradient(0, 0, w, h);
      gradient.addColorStop(0, '#0b1421'); gradient.addColorStop(1, '#142f28');
      ctx.fillStyle = gradient; ctx.fillRect(0, 0, w, h);
      const text = (value, x, y, size, color = '#f1f7f4', weight = '600') => {
        ctx.fillStyle = color; ctx.font = weight + ' ' + size + 'px Arial, Helvetica, sans-serif'; ctx.fillText(value, x, y, w - x - pad);
      };
      const line = (y) => { ctx.fillStyle = '#294339'; ctx.fillRect(pad, y, w - pad * 2, 1); };
      if (!logo || !logo.complete || !logo.naturalWidth) throw new Error('Logo unavailable');
      ctx.drawImage(logo, pad, top - 38, 54, 54);
      text('ANDROMITY', pad + 70, top, 25, '#6ee787', '700');
      text(headline, pad, top + 74, landscape ? 42 : 48, '#f1f7f4', '700');
      text(subline, pad, top + 113, 20, '#a2bbb0', '400');
      return { canvas, ctx, w, h, pad, top, story, landscape, text, line };
    }

    function shareCanvasGrid(frame, days, gridTop, maxStep) {
      const { ctx, w, pad, text } = frame;
      const offset = days[0].date.getUTCDay();
      const weeks = Math.ceil((offset + days.length) / 7);
      const step = Math.min(maxStep, (w - 2 * pad) / weeks);
      const size = step - Math.max(2, step * .18);
      const max = Math.max(1, ...days.map(day => day.tokens));
      let lastMonth = -1;
      days.forEach((day, index) => {
        const col = Math.floor((offset + index) / 7), row = (offset + index) % 7;
        if ((index === 0 || row === 0) && day.date.getUTCMonth() !== lastMonth) {
          text(day.date.toLocaleDateString('en', { month: 'short', timeZone: 'UTC' }), pad + col * step, gridTop + 35, 13, '#a2bbb0', '400');
          lastMonth = day.date.getUTCMonth();
        }
        ctx.fillStyle = usageColors[usageLevel(day.tokens, max)];
        ctx.fillRect(pad + col * step, gridTop + 50 + row * step, size, size);
      });
      return { bottom: gridTop + 50 + step * 7, right: pad + weeks * step };
    }

    function shareCanvasMetrics(frame, metrics, y, valueSize) {
      const width = (frame.w - 2 * frame.pad) / 3;
      metrics.forEach(([value, label], index) => {
        frame.text(value, frame.pad + index * width, y, valueSize, '#6ee787', '700');
        frame.text(label, frame.pad + index * width, y + 34, 16, '#a2bbb0');
      });
    }

    function shareCanvasFooter(frame) {
      const footer = frame.story ? frame.h - 245 : frame.h - 62;
      frame.line(footer - 35);
      frame.text('Build your next idea with Andromity.', frame.pad, footer, 21);
      frame.text('github.com/agenticmarket/andromity', frame.pad, footer + 30, 17, '#6ee787', '500');
    }

    function shareDuration(seconds) {
      const value = Math.max(0, Number(seconds) || 0);
      const minutes = Math.round(value / 60);
      if (value > 0 && minutes < 1) return '<1 min';
      return minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
    }

    function shareNumber(value) {
      return (Number(value) || 0).toLocaleString('en-US');
    }

    function shareRangeLabel(window, withYear) {
      const parse = value => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return null;
        const date = new Date(String(value) + 'T00:00:00Z');
        return !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === String(value) ? date : null;
      };
      const a = parse(window && window.start), b = parse(window && window.end);
      if (!a || !b) return '';
      const month = date => shareMonths[date.getUTCMonth()];
      const range = a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear()
        ? a.getUTCDate() + '–' + b.getUTCDate() + ' ' + month(b)
        : a.getUTCDate() + ' ' + month(a) + ' – ' + b.getUTCDate() + ' ' + month(b);
      return range + (withYear ? ' ' + b.getUTCFullYear() : '');
    }

    function shareWeekFacts(week, showProjects) {
      const names = showProjects && Array.isArray(week.project_names) ? week.project_names.filter(name => typeof name === 'string' && name) : [];
      const withTests = Number(week.tasks_with_tests) || 0;
      return {
        range: shareRangeLabel(week.window, true),
        projects: names,
        files: shareNumber(week.files_changed),
        added: '+' + shareNumber(week.lines_added),
        removed: '−' + shareNumber(week.lines_removed),
        tests: withTests > 0 ? [shareNumber(week.tasks_tests_green) + ' of ' + shareNumber(withTests), 'TASKS ENDED WITH TESTS GREEN']
          : [shareNumber(week.tasks), 'TASKS WITH RECEIPTS'],
        time: shareDuration(week.agent_seconds),
        stopped: shareNumber(week.risky_stopped),
        plans: shareNumber(week.plans_approved),
        projectCount: shareNumber(week.projects),
        kept: shareNumber(week.sensitive_kept),
      };
    }

    function shareWeekCaption(week) {
      const facts = shareWeekFacts(week, false);
      const one = (value, single, many) => (Number(value) === 1 ? single : many);
      const parts = [facts.files + one(week.files_changed, ' file changed', ' files changed'), facts.added + ' / ' + facts.removed + ' lines'];
      if ((Number(week.tasks_with_tests) || 0) > 0) parts.push('tests green in ' + facts.tests[0] + one(week.tasks_with_tests, ' task', ' tasks'));
      parts.push(facts.time + ' of agent work');
      if ((Number(week.risky_stopped) || 0) > 0) parts.push(facts.stopped + one(week.risky_stopped, ' risky command stopped', ' risky commands stopped'));
      return 'My week with Andromity' + (facts.range ? ' (' + facts.range + ')' : '') + ': ' + parts.join(', ') + '. Numbers from receipts written by code, not by the AI.\nhttps://github.com/agenticmarket/andromity #Andromity #BuildInPublic';
    }

    function shareWeekActivity(frame, week, gridTop) {
      const { text, line, pad, story } = frame;
      const span = Math.floor(Number(week.activity_days));
      const days = shareDays(week.activity, span > 0 ? Math.min(span, 400) : 126, new Date());
      const stats = usageActivityStats(days);
      const sessions = days.reduce((total, day) => total + day.count, 0);
      line(gridTop - 24);
      text('DAILY SESSION ACTIVITY · LAST ' + Math.round(days.length / 7) + ' WEEKS (UTC)', pad, gridTop + 6, 16, '#a2bbb0');
      const grid = shareCanvasGrid(frame, days, gridTop, story ? 40 : 24);
      const figures = [[shareNumber(sessions), sessions === 1 ? 'SESSION' : 'SESSIONS'],
        [shareNumber(stats.active), stats.active === 1 ? 'ACTIVE DAY' : 'ACTIVE DAYS'], [shareNumber(stats.current), 'DAY CURRENT STREAK']];
      if (story) {
        shareCanvasMetrics(frame, figures, grid.bottom + 100, 60);
        return;
      }
      const x = grid.right + 48;
      figures.forEach(([value, label], index) => {
        const y = gridTop + 82 + index * 58;
        text(value, x, y, 34, '#6ee787', '700');
        text(label, x, y + 22, 14, '#a2bbb0');
      });
    }

    function shareWeekCanvas(format, week, showProjects, logo) {
      const facts = shareWeekFacts(week, showProjects);
      const frame = shareCanvasFrame(format, logo, "This week's work.", 'Last 7 days' + (facts.range ? ' · ' + facts.range : ''));
      const { text, line, top, story, landscape, pad } = frame;
      if (facts.projects.length) text(facts.projects.join('  ·  '), pad, top + 146, 18, '#a2bbb0', '400');
      const valueSize = landscape ? 40 : story ? 60 : 52;
      const first = top + (landscape ? 204 : story ? 320 : 240);
      shareCanvasMetrics(frame, [[facts.files, 'FILES CHANGED'], facts.tests, [facts.time, 'AGENT TIME']], first, valueSize);
      const gap = landscape ? 104 : story ? 170 : 140;
      line(first + gap - 50);
      shareCanvasMetrics(frame, [[facts.added, 'LINES ADDED'], [facts.removed, 'LINES REMOVED'], [facts.stopped, 'RISKY COMMANDS STOPPED']], first + gap, valueSize);
      let last = first + gap;
      if (!landscape) {
        last = first + gap * 2;
        line(first + gap * 2 - 50);
        shareCanvasMetrics(frame, [[facts.projectCount, 'PROJECTS'], [facts.plans, 'PLANS APPROVED'], [facts.kept, 'SENSITIVE FILES KEPT PRIVATE']], last, valueSize);
      }
      text('Numbers from receipts written by code, not by the AI.', pad, last + (landscape ? 76 : 92), 16, '#8ea99c', '400');
      if (!landscape) shareWeekActivity(frame, week, last + (story ? 200 : 150));
      shareCanvasFooter(frame);
      return { canvas: frame.canvas, facts };
    }
  `;
}
