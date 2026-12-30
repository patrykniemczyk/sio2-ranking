(() => {
  "use strict";

  const STORAGE_KEY = "enabled";
  const FULL_SCORE = 100;
  const MAX_PAGES = 30;
  const ROW_BATCH_SIZE = 35;

  const numberFormatter = new Intl.NumberFormat("pl-PL", { maximumFractionDigits: 2 });

  let isEnabled = false;
  let problemsScoresPromise = null;
  const rankingViews = [];

  /* ---------------- Helpers ---------------- */

  function createElement(tagName, properties = {}, ...children) {
    const element = document.createElement(tagName);
    Object.assign(element, properties);
    element.append(...children);
    return element;
  }

  function parseNumericScore(rawText) {
    const normalized = String(rawText ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/\u2212/g, "-")
      .trim();

    if (!normalized || /^[-–—?]$/.test(normalized)) {
      return null;
    }

    const numeric = Number(normalized.replace(/\s+/g, "").replace(",", "."));
    return Number.isFinite(numeric) ? numeric : null;
  }

  function extractProblemSlug(href) {
    const match = (href || "").match(/\/p\/([^/?#]+)(?:\/|$)/);
    if (!match) return "";
    try {
      return decodeURIComponent(match[1]).toLowerCase();
    } catch {
      return match[1].toLowerCase();
    }
  }

  function formatRoundBadge(label) {
    const text = (label || "").trim();
    const dayMatch = text.match(/^(?:dzień|dzien|day)\s+(\d+)/i);
    if (dayMatch) return `D${dayMatch[1]}`;
    const roundMatch = text.match(/^(?:runda|round)\s+(\d+)/i);
    if (roundMatch) return `R${roundMatch[1]}`;
    return text.slice(0, 6);
  }

  function nextAnimationFrame() {
    return new Promise((resolve) => requestAnimationFrame(resolve));
  }

  async function fetchHtmlDocument(url, signal) {
    const response = await fetch(url, {
      credentials: "same-origin",
      cache: "no-cache",
      signal,
    });
    if (!response.ok || /\/login\/?(?:\?|$)/.test(response.url)) {
      return null;
    }
    const html = await response.text();
    return new DOMParser().parseFromString(html, "text/html");
  }

  function detectPagination(paginationNode, baseUrl) {
    const currentPage = Math.max(
      1,
      parseInt(new URL(baseUrl, location.href).searchParams.get("page") || "1", 10) || 1
    );
    let lastPage = currentPage;

    if (paginationNode) {
      // Staszic pagination displays "current / total" inside a disabled item
      for (const item of paginationNode.querySelectorAll(".page-link, span, li")) {
        const match = item.textContent.trim().match(/^(\d+)\s*\/\s*(\d+)$/);
        if (match) {
          lastPage = Math.max(lastPage, parseInt(match[2], 10) || 1);
        }
      }
      // Classic OIOIOI pagination exposes explicit ?page=N links
      for (const link of paginationNode.querySelectorAll("a[href]")) {
        try {
          const page = parseInt(new URL(link.getAttribute("href"), baseUrl).searchParams.get("page") || "0", 10);
          if (page > lastPage) lastPage = page;
        } catch {
          // Ignore malformed links
        }
      }
    }

    return { currentPage, lastPage: Math.min(lastPage, MAX_PAGES) };
  }

  /* ---------------- Persistence ---------------- */

  async function loadEnabledState() {
    try {
      const stored = await chrome.storage.local.get({ [STORAGE_KEY]: false });
      isEnabled = Boolean(stored[STORAGE_KEY]);
    } catch {
      isEnabled = false;
    }
  }

  async function saveEnabledState(enabled) {
    isEnabled = Boolean(enabled);
    try {
      await chrome.storage.local.set({ [STORAGE_KEY]: isEnabled });
    } catch {
      // Ignore storage errors if the extension context was reloaded
    }

    for (const view of rankingViews) {
      if (isEnabled && !view.hasLoaded) {
        loadViewData(view);
      } else {
        renderView(view);
      }
    }
  }

  /* ---------------- User scores from /c/<contest>/p/ ---------------- */

  function collectProblemScoresFromDocument(doc, targetMap) {
    for (const table of doc.querySelectorAll("table")) {
      const headerRow = table.tHead?.rows?.[table.tHead.rows.length - 1];
      const scoreColumnIndex = headerRow
        ? [...headerRow.cells].findIndex((cell) => /^(score|wynik|punkty|pkt)$/i.test(cell.textContent.trim()))
        : -1;

      for (const row of table.tBodies[0]?.rows || []) {
        if (row.classList.contains("problemlist-subheader")) continue;

        const problemLink = row.querySelector('a[href*="/p/"]');
        const keys = [
          extractProblemSlug(problemLink?.getAttribute("href")),
          row.id?.trim().toLowerCase(),
          row.cells[0]?.textContent?.trim().toLowerCase(),
        ].filter(Boolean);
        if (keys.length === 0) continue;

        // Read strictly from .problem-score, the Score column, or classic submission status cells
        // so we never mistake "Initial tests: OK" badges in the name column for a score.
        const scoreNode =
          row.querySelector(".problem-score") ||
          (scoreColumnIndex >= 0 ? row.cells[scoreColumnIndex] : null) ||
          row.querySelector(
            "td.submission--OK100, td.submission--OK75, td.submission--OK50, td.submission--OK25, td.submission--OK0, td.submission--OK"
          );

        const score = parseNumericScore(scoreNode?.textContent);
        if (score === null) continue;

        for (const key of keys) {
          const previous = targetMap.get(key);
          if (previous === undefined || score > previous) {
            targetMap.set(key, score);
          }
        }
      }
    }
  }

  function loadUserProblemScores() {
    if (problemsScoresPromise) return problemsScoresPromise;

    const contestMatch = location.pathname.match(/^\/c\/([^/]+)\//);
    if (!contestMatch) return Promise.resolve(new Map());

    const problemsUrl = `${location.origin}/c/${contestMatch[1]}/p/`;
    problemsScoresPromise = (async () => {
      const scores = new Map();
      try {
        const firstDoc = await fetchHtmlDocument(problemsUrl);
        if (!firstDoc) return scores;

        collectProblemScoresFromDocument(firstDoc, scores);
        const { currentPage, lastPage } = detectPagination(firstDoc.querySelector(".pagination"), problemsUrl);
        const pageNumbers = [];
        for (let page = 1; page <= lastPage; page++) {
          if (page !== currentPage) pageNumbers.push(page);
        }

        const extraDocs = await Promise.all(
          pageNumbers.map(async (page) => {
            const url = new URL(problemsUrl);
            url.searchParams.set("page", String(page));
            try {
              return await fetchHtmlDocument(url.toString());
            } catch {
              return null;
            }
          })
        );

        for (const doc of extraDocs) {
          if (doc) collectProblemScoresFromDocument(doc, scores);
        }
      } catch {
        // Fall back to the user's ranking row if /p/ cannot be fetched
      }
      return scores;
    })();

    return problemsScoresPromise;
  }

  /* ---------------- Ranking table parsing ---------------- */

  function parseRankingTable(table) {
    const isStaszic = table.classList.contains("staszic-ranking");
    const thead = table.tHead;
    const tbody = table.tBodies[0];
    if (!thead || !tbody || thead.rows.length === 0) return null;

    const headerRow = thead.rows[thead.rows.length - 1];
    const roundHeaderRow = thead.rows.length >= 2 ? thead.rows[thead.rows.length - 2] : null;
    const headerCells = [...headerRow.cells];
    if (headerCells.length < 3) return null;

    const summaryColumnIndex = isStaszic
      ? headerCells.findIndex(
        (th) =>
          (th.dataset.rankingTransitionKey || "").includes("-heading-summary-") ||
          /^[∑Σ]$|^sum$|^suma$/i.test(th.textContent.trim())
      )
      : Math.max(
        2,
        headerCells.findIndex((th, idx) => idx >= 1 && idx <= 3 && /^(sum|suma|∑|Σ)$/i.test(th.textContent.trim()))
      );

    const taskColumns = isStaszic
      ? headerCells
        .map((th, index) => ({ th, index }))
        .filter(
          ({ th, index }) =>
            index !== summaryColumnIndex &&
            ((th.dataset.rankingTransitionKey || "").includes("-heading-problem-") ||
              th.querySelector('a[href*="/p/"]'))
        )
      : headerCells
        .map((th, index) => ({ th, index }))
        .filter(({ index }) => index > summaryColumnIndex);

    if (taskColumns.length === 0) return null;

    const tasks = taskColumns.map(({ th, index }, originalIndex) => {
      const link = th.querySelector('a[href*="/p/"]') || th.querySelector("a");
      const label = th.textContent.trim();
      const slug = extractProblemSlug(link?.getAttribute("href"));
      th.classList.add("s2r-task-header");

      return {
        originalIndex,
        columnIndex: index,
        headerCell: th,
        keys: [...new Set([slug, label.toLowerCase()].filter(Boolean))],
        label: label || slug,
        title: link?.getAttribute("title")?.trim() || label,
        isMasked: th.classList.contains("table-secondary"),
        roundIndex: -1,
        roundName: "",
        gainCell: null,
      };
    });

    const rounds = [];
    if (roundHeaderRow) {
      const taskByColumn = new Map(tasks.map((task) => [task.columnIndex, task]));
      let columnCursor = 0;

      for (const th of roundHeaderRow.cells) {
        const span = Math.max(1, th.colSpan || 1);
        const roundTasks = [];
        for (let col = columnCursor; col < columnCursor + span; col++) {
          const task = taskByColumn.get(col);
          if (task) roundTasks.push(task);
        }
        columnCursor += span;
        if (roundTasks.length === 0) continue;

        const roundName = th.querySelector("span[title]")?.getAttribute("title")?.trim() || th.textContent.trim();
        const badge = formatRoundBadge(roundName);
        const roundIndex = rounds.length;
        rounds.push({ headerCell: th, tasks: roundTasks });

        for (const task of roundTasks) {
          task.roundIndex = roundIndex;
          task.roundName = roundName;
          if (badge) task.headerCell.dataset.s2rRound = badge;
        }
      }
    }

    const firstTaskCol = tasks[0].columnIndex;
    const lastTaskCol = tasks[tasks.length - 1].columnIndex;
    const summaryAtEnd = summaryColumnIndex > lastTaskCol;

    const bodyRows = [...tbody.rows].map((tr) => ({
      rowElement: tr,
      insertAnchor: tr.cells[lastTaskCol + 1] || null,
      taskCells: tasks.map((task) => tr.cells[task.columnIndex] || null),
    }));

    return {
      isStaszic,
      table,
      thead,
      headerRow,
      roundHeaderRow,
      tasks,
      rounds,
      bodyRows,
      summaryColumnIndex,
      summaryAtEnd,
      summaryHeaderCell: summaryColumnIndex >= 0 ? headerCells[summaryColumnIndex] : null,
      leadingHeaders: headerCells.slice(0, firstTaskCol),
      middleHeaders: summaryAtEnd ? headerCells.slice(lastTaskCol + 1, summaryColumnIndex) : [],
      trailingHeaders: summaryAtEnd ? headerCells.slice(summaryColumnIndex + 1) : [],
    };
  }

  function extractRankingEntries(table, tasks, activeFilter, isStaszic, username) {
    const entries = [];

    for (const tr of table.tBodies[0]?.rows || []) {
      if (activeFilter && tr.hasAttribute("data-ranking-filters")) {
        const memberships = tr.dataset.rankingFilters.split(/\s+/);
        if (!memberships.includes(activeFilter)) continue;
      }

      const scores = new Array(tasks.length);
      let hasSubmissionLink = false;
      let matchesUsername = false;

      for (let i = 0; i < tasks.length; i++) {
        const cell = tr.cells[tasks[i].columnIndex];
        scores[i] = parseNumericScore(cell?.textContent);
        if (isStaszic && cell?.querySelector('a[href*="/s/"]')) {
          hasSubmissionLink = true;
        }
        if (!isStaszic && username && cell?.querySelector("span[data-username]")?.dataset.username === username) {
          matchesUsername = true;
        }
      }

      entries.push({
        rowId: tr.dataset.rankingTransitionKey || tr.id || "",
        scores,
        hasSubmissionLink,
        isHighlighted: tr.classList.contains("highlighted") || matchesUsername,
      });
    }

    return entries;
  }

  /* ---------------- Gain calculation ---------------- */

  function calculateTaskGains(entries, tasks, problemScores) {
    // On Staszic ranking, the logged-in participant's row is the only row containing /s/ links.
    const linkedEntries = entries.filter((entry) => entry.hasSubmissionLink);
    const currentUserEntry =
      linkedEntries.length === 1 ? linkedEntries[0] : entries.find((entry) => entry.isHighlighted) || null;

    const myScores = new Array(tasks.length).fill(null);
    for (const task of tasks) {
      let best = currentUserEntry ? currentUserEntry.scores[task.originalIndex] : null;
      for (const key of task.keys) {
        const fromProblemsPage = problemScores?.get(key);
        if (fromProblemsPage !== undefined && (best === null || fromProblemsPage > best)) {
          best = fromProblemsPage;
        }
      }
      myScores[task.originalIndex] = best;
    }

    const gains = new Float64Array(tasks.length);
    const aheadCounts = new Uint32Array(tasks.length);

    for (const entry of entries) {
      if (currentUserEntry && entry === currentUserEntry) continue;
      for (let i = 0; i < tasks.length; i++) {
        const otherScore = entry.scores[i];
        if (otherScore === null) continue;
        const baseline = Math.max(0, myScores[i] ?? 0);
        const diff = Math.max(0, otherScore - baseline);
        if (diff > 0) {
          gains[i] += diff;
          aheadCounts[i]++;
        }
      }
    }

    return {
      gains,
      aheadCounts,
      myScores,
      currentUserRowId: currentUserEntry?.rowId || "",
      otherParticipantsCount: Math.max(0, entries.length - (currentUserEntry ? 1 : 0)),
    };
  }

  /* ---------------- UI mounting & rendering ---------------- */

  function mountControls(view) {
    const { structure } = view;

    const checkbox = createElement("input", {
      type: "checkbox",
      className: "form-check-input",
      checked: isEnabled,
    });
    checkbox.addEventListener("change", () => saveEnabledState(checkbox.checked));

    const toolbar = createElement(
      "div",
      { className: "s2r-toolbar d-print-none" },
      createElement("label", { className: "s2r-checkbox-label" }, checkbox, createElement("span", { textContent: "opłacalność dobicia" }))
    );

    const tableWrapper = structure.table.closest(".table-responsive, .table-responsive-md") || structure.table;
    tableWrapper.parentNode.insertBefore(toolbar, tableWrapper);

    const gainLabelCell = createElement("th", {
      className: "text-end pe-2",
      colSpan: structure.summaryAtEnd ? structure.leadingHeaders.length : structure.summaryColumnIndex,
      textContent: "zysk",
    });
    const gainTotalCell = createElement("th", { className: "s2r-gain-total", textContent: "—" });
    const gainRow = createElement("tr", { className: "s2r-gain-row s2r-hidden" }, gainLabelCell);

    if (!structure.summaryAtEnd && structure.summaryColumnIndex >= 0) {
      gainRow.append(gainTotalCell);
    }
    for (const task of structure.tasks) {
      task.gainCell = createElement("th", {
        className: "s2r-gain-cell",
        textContent: task.isMasked ? "?" : "—",
      });
      gainRow.append(task.gainCell);
    }
    if (structure.summaryAtEnd && structure.summaryColumnIndex >= 0) {
      gainRow.append(gainTotalCell);
    }
    structure.thead.append(gainRow);

    return { checkbox, gainRow, gainLabelCell, gainTotalCell };
  }

  function appendOrdered(parent, nodes) {
    const fragment = document.createDocumentFragment();
    for (const node of nodes) {
      if (node) fragment.append(node);
    }
    parent.append(fragment);
  }

  async function renderView(view) {
    const renderToken = ++view.renderToken;
    const { structure, ui, metrics } = view;
    ui.checkbox.checked = isEnabled;

    const active = isEnabled && Boolean(metrics);
    structure.table.classList.toggle("s2r-active", active);
    ui.gainRow.classList.toggle("s2r-hidden", !active);

    const hiddenTaskIndices = new Set();
    if (active) {
      const maxGain = Math.max(1, ...metrics.gains);
      let visibleTotalGain = 0;

      for (const task of structure.tasks) {
        const gain = metrics.gains[task.originalIndex];
        const myScore = metrics.myScores[task.originalIndex];
        const isSolved = myScore !== null && myScore >= FULL_SCORE;

        if (isSolved) hiddenTaskIndices.add(task.originalIndex);
        if (!task.isMasked && !isSolved) visibleTotalGain += gain;

        if (task.isMasked) {
          task.gainCell.textContent = "?";
          task.gainCell.style.setProperty("--s2r-bar-width", "0%");
          task.gainCell.title = task.label;
        } else {
          task.gainCell.textContent = numberFormatter.format(gain);
          task.gainCell.style.setProperty("--s2r-bar-width", `${Math.min(100, (gain / maxGain) * 100).toFixed(1)}%`);

          const titleText = task.title !== task.label ? `${task.label} — ${task.title}` : task.label;
          const roundText = task.roundName ? ` (${task.roundName})` : "";
          const baselineText = myScore !== null ? numberFormatter.format(myScore) : "brak (0)";
          task.gainCell.title = [
            `${titleText}${roundText}`,
            `Zysk: ${numberFormatter.format(gain)} pkt (${metrics.aheadCounts[task.originalIndex]} os. wyżej)`,
            `Twój wynik: ${baselineText}`,
          ].join("\n");
        }
      }

      ui.gainLabelCell.title = `Suma max(0, wynik − Twój wynik) dla ${metrics.otherParticipantsCount} innych uczestników`;
      ui.gainTotalCell.textContent = numberFormatter.format(visibleTotalGain);
    }

    const orderedTasks = [...structure.tasks].sort((a, b) => {
      if (!active) return a.originalIndex - b.originalIndex;
      if (a.isMasked !== b.isMasked) return a.isMasked ? 1 : -1;
      return metrics.gains[b.originalIndex] - metrics.gains[a.originalIndex] || a.originalIndex - b.originalIndex;
    });

    const visibleTasks = orderedTasks.filter((task) => !hiddenTaskIndices.has(task.originalIndex));
    const dividerIndices = new Set();
    if (structure.isStaszic) {
      if (active || structure.rounds.length === 0) {
        if (visibleTasks.length > 0) dividerIndices.add(visibleTasks[0].originalIndex);
      } else {
        let previousRound = -1;
        for (const task of visibleTasks) {
          if (task.roundIndex !== previousRound) {
            dividerIndices.add(task.originalIndex);
            previousRound = task.roundIndex;
          }
        }
      }
    }

    for (const row of structure.bodyRows) {
      const rowId = row.rowElement.dataset.rankingTransitionKey || row.rowElement.id || "";
      row.rowElement.classList.toggle("s2r-current-user", active && Boolean(metrics.currentUserRowId) && rowId === metrics.currentUserRowId);
    }

    await nextAnimationFrame();
    if (renderToken !== view.renderToken) return;

    if (structure.roundHeaderRow) {
      structure.roundHeaderRow.classList.toggle("s2r-hidden", active);
      if (!active) {
        for (const round of structure.rounds) {
          round.headerCell.classList.remove("s2r-hidden");
          round.headerCell.colSpan = round.tasks.length;
        }
      }
    }

    if (structure.summaryAtEnd) {
      appendOrdered(structure.headerRow, [
        ...structure.leadingHeaders,
        ...orderedTasks.map((task) => task.headerCell),
        ...structure.middleHeaders,
        structure.summaryHeaderCell,
        ...structure.trailingHeaders,
      ]);
      appendOrdered(ui.gainRow, [
        ui.gainLabelCell,
        ...orderedTasks.map((task) => task.gainCell),
        ui.gainTotalCell,
      ]);
    } else {
      appendOrdered(structure.headerRow, [
        ...structure.leadingHeaders,
        ...orderedTasks.map((task) => task.headerCell),
      ]);
      appendOrdered(ui.gainRow, [
        ui.gainLabelCell,
        ui.gainTotalCell,
        ...orderedTasks.map((task) => task.gainCell),
      ]);
    }

    for (const task of orderedTasks) {
      const isHidden = hiddenTaskIndices.has(task.originalIndex);
      const hasDivider = dividerIndices.has(task.originalIndex);
      task.headerCell.classList.toggle("s2r-hidden", isHidden);
      task.gainCell.classList.toggle("s2r-hidden", isHidden);
      if (structure.isStaszic) {
        task.headerCell.classList.toggle("s2r-round-divider", !isHidden && hasDivider);
        task.headerCell.classList.toggle("s2r-no-divider", !isHidden && !hasDivider);
        task.gainCell.classList.toggle("s2r-round-divider", !isHidden && hasDivider);
        task.gainCell.classList.toggle("s2r-no-divider", !isHidden && !hasDivider);
      }
    }

    // Batch row cell reordering across animation frames so large tables stay responsive
    for (let start = 0; start < structure.bodyRows.length; start += ROW_BATCH_SIZE) {
      const batch = structure.bodyRows.slice(start, start + ROW_BATCH_SIZE);
      for (const row of batch) {
        const fragment = document.createDocumentFragment();
        for (const task of orderedTasks) {
          const cell = row.taskCells[task.originalIndex];
          if (!cell) continue;
          const isHidden = hiddenTaskIndices.has(task.originalIndex);
          const hasDivider = dividerIndices.has(task.originalIndex);
          cell.classList.toggle("s2r-hidden", isHidden);
          if (structure.isStaszic) {
            cell.classList.toggle("s2r-round-divider", !isHidden && hasDivider);
            cell.classList.toggle("s2r-no-divider", !isHidden && !hasDivider);
          }
          fragment.append(cell);
        }
        if (row.insertAnchor) {
          row.rowElement.insertBefore(fragment, row.insertAnchor);
        } else {
          row.rowElement.append(fragment);
        }
      }

      if (start + ROW_BATCH_SIZE < structure.bodyRows.length) {
        await nextAnimationFrame();
        if (renderToken !== view.renderToken) return;
      }
    }
  }

  /* ---------------- Data loading ---------------- */

  async function loadViewData(view) {
    view.abortController?.abort();
    view.abortController = new AbortController();
    const requestId = ++view.requestId;

    const { structure } = view;
    const activeFilter = view.modeRoot?.querySelector("[data-ranking-filter]")?.value || "";
    const username = document.querySelector("#username, .oioioi-navbar__user .username")?.textContent?.trim() || "";
    const pager =
      view.modeRoot?.querySelector(".pagination") ||
      structure.table.closest(".table-responsive, .table-responsive-md")?.parentElement?.querySelector(".pagination");

    const { currentPage, lastPage } = detectPagination(pager, location.href);
    const allEntries = extractRankingEntries(structure.table, structure.tasks, activeFilter, structure.isStaszic, username);

    // Render immediately with current-page data while fetching remaining pages and /p/
    view.metrics = calculateTaskGains(allEntries, structure.tasks, new Map());
    renderView(view);

    const remainingPages = [];
    for (let page = 1; page <= lastPage; page++) {
      if (page !== currentPage) remainingPages.push(page);
    }

    const rankingMode = view.modeRoot?.dataset.rankingMode;
    const rankingPath = view.modeRoot?.dataset.rankingUrl
      ? new URL(view.modeRoot.dataset.rankingUrl, location.href).pathname
      : location.pathname;

    let problemScores = new Map();
    let fetchedPages = [];
    try {
      [problemScores, fetchedPages] = await Promise.all([
        loadUserProblemScores(),
        Promise.all(
          remainingPages.map(async (page) => {
            const url = new URL(location.href);
            url.pathname = rankingPath;
            url.hash = "";
            url.searchParams.set("page", String(page));

            try {
              const doc = await fetchHtmlDocument(url.toString(), view.abortController.signal);
              if (!doc) return [];
              const table = structure.isStaszic
                ? (rankingMode && doc.querySelector(`[data-ranking-mode="${CSS.escape(rankingMode)}"] table.staszic-ranking`)) ||
                doc.querySelector("table.staszic-ranking")
                : doc.querySelector("table.table-ranking");
              return table ? extractRankingEntries(table, structure.tasks, activeFilter, structure.isStaszic, username) : [];
            } catch (error) {
              if (error?.name === "AbortError") throw error;
              return [];
            }
          })
        ),
      ]);
    } catch (error) {
      if (error?.name === "AbortError") return;
    }

    if (requestId !== view.requestId) return;

    for (const pageEntries of fetchedPages) {
      allEntries.push(...pageEntries);
    }
    view.metrics = calculateTaskGains(allEntries, structure.tasks, problemScores);
    view.hasLoaded = true;
    renderView(view);
  }

  /* ---------------- Bootstrap ---------------- */

  async function init() {
    const tables = [...document.querySelectorAll("table.staszic-ranking, table.table-ranking")];
    if (tables.length === 0) return;

    await loadEnabledState();

    for (const table of tables) {
      const structure = parseRankingTable(table);
      if (!structure) continue;

      const view = {
        structure,
        modeRoot: table.closest("[data-ranking-mode]"),
        ui: null,
        metrics: null,
        hasLoaded: false,
        abortController: null,
        requestId: 0,
        renderToken: 0,
      };
      view.ui = mountControls(view);
      rankingViews.push(view);

      if (isEnabled) {
        loadViewData(view);
      }
    }

    for (const filterSelect of document.querySelectorAll("#staszic-ranking-content [data-ranking-filter]")) {
      filterSelect.addEventListener("change", () => {
        for (const view of rankingViews) {
          view.hasLoaded = false;
          if (isEnabled) loadViewData(view);
        }
      });
    }
  }

  init();
})();
