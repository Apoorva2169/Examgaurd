/**
 * ================================================================
 *  EXAM PROCTORING MIDDLEWARE  v2.0
 *  ================================================================
 *  Mandatory Features:
 *   1. Tab-Switch Blur Timer   — logs exact seconds away
 *   2. Window Resize Guard     — flags if < 80% of screen
 *   3. Keyboard Hijacking      — blocks & logs Ctrl+C/V, F12, PrintScreen
 *   4. Idle Detection          — flags no mouse/keyboard > 60s
 * ================================================================
 */

class ExamProctor {
  constructor(config = {}) {
    this.config = {
      endpoint:          config.endpoint          || '/api/proctor/event',
      sessionId:         config.sessionId         || this._genId(),
      userId:            config.userId            || 'anonymous',
      batchInterval:     config.batchInterval      || 5000,   // ms
      idleThreshold:     config.idleThreshold     || 60,     // seconds
      windowSizeLimit:   config.windowSizeLimit   || 0.80,   // 80% of screen
      blockedKeys:       config.blockedKeys       || true,   // block & log shortcuts
      maxRetries:        config.maxRetries        || 3,
      onEvent:           config.onEvent           || null,   // (event) => void
      onViolation:       config.onViolation       || null,   // (violation) => void
      debug:             config.debug             || false,
    };

    // Internal state
    this._active         = false;
    this._listeners      = [];
    this._queue          = [];
    this._batchTimer     = null;

    // Feature state
    this._blurTime       = null;     // when the tab was blurred
    this._idleTimer      = null;     // setTimeout handle
    this._lastActivity   = Date.now();
    this._idleFlagged    = false;
  }

  // ─────────────────────────────────────────────────────────────
  //  Public API
  // ─────────────────────────────────────────────────────────────

  start() {
    if (this._active) return;
    this._active = true;
    this._attach();
    this._startBatch();
    this._resetIdleTimer();
    this._log('ExamProctor started', { sessionId: this.config.sessionId });
    this._enqueue('SESSION_START', { sessionId: this.config.sessionId });
  }

  async stop() {
    if (!this._active) return;
    this._active = false;
    this._detach();
    clearInterval(this._batchTimer);
    clearTimeout(this._idleTimer);
    this._enqueue('SESSION_END', {});
    await this._flush();
    this._log('ExamProctor stopped');
  }

  /** Manually push a custom event */
  record(type, details = {}) {
    this._enqueue(type, details);
  }

  // ─────────────────────────────────────────────────────────────
  //  Feature 1 — Tab-Switch / Blur Timer
  // ─────────────────────────────────────────────────────────────

  _onVisibilityChange() {
    if (document.hidden) {
      // Student left the tab
      this._blurTime = Date.now();
      this._enqueue('TAB_LEFT', {});
      this._fireViolation('TAB_SWITCH', 'Student switched away from exam tab');
    } else {
      // Student returned
      const awaySeconds = this._blurTime
        ? parseFloat(((Date.now() - this._blurTime) / 1000).toFixed(2))
        : 0;
      this._blurTime = null;
      this._enqueue('TAB_RETURNED', { awaySeconds });
      if (awaySeconds > 0) {
        this._fireViolation('TAB_AWAY_DURATION', `Student was away for ${awaySeconds}s`, { awaySeconds });
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  //  Feature 2 — Window Resize Guard (< 80% of screen)
  // ─────────────────────────────────────────────────────────────

  _onResize() {
    const wRatio = window.innerWidth  / window.screen.width;
    const hRatio = window.innerHeight / window.screen.height;
    const isFlagged = wRatio < this.config.windowSizeLimit || hRatio < this.config.windowSizeLimit;

    const data = {
      windowWidth:  window.innerWidth,
      windowHeight: window.innerHeight,
      screenWidth:  window.screen.width,
      screenHeight: window.screen.height,
      widthRatio:   parseFloat(wRatio.toFixed(3)),
      heightRatio:  parseFloat(hRatio.toFixed(3)),
      flagged:      isFlagged,
    };

    this._enqueue('WINDOW_RESIZED', data);

    if (isFlagged) {
      this._fireViolation(
        'WINDOW_TOO_SMALL',
        `Window reduced to ${Math.round(wRatio * 100)}% W × ${Math.round(hRatio * 100)}% H of screen`,
        data
      );
    }
  }

  // ─────────────────────────────────────────────────────────────
  //  Feature 3 — Keyboard Hijacking
  // ─────────────────────────────────────────────────────────────

  _onKeyDown(e) {
    this._touchActivity();

    const ctrl = e.ctrlKey || e.metaKey;
    const blocked = this._getBlockedCombo(e);

    if (blocked && this.config.blockedKeys) {
      e.preventDefault();
      e.stopPropagation();

      this._enqueue('KEY_BLOCKED', { combo: blocked, key: e.key, code: e.code });
      this._fireViolation('KEYBOARD_SHORTCUT', `Blocked key combo: ${blocked}`, { combo: blocked });
      this._log(`Blocked: ${blocked}`);
    }
  }

  _getBlockedCombo(e) {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key.toLowerCase() === 'c')  return 'Ctrl+C';
    if (ctrl && e.key.toLowerCase() === 'v')  return 'Ctrl+V';
    if (ctrl && e.key.toLowerCase() === 'x')  return 'Ctrl+X';
    if (ctrl && e.key.toLowerCase() === 'u')  return 'Ctrl+U';  // View Source
    if (ctrl && e.key.toLowerCase() === 's')  return 'Ctrl+S';  // Save page
    if (ctrl && e.key.toLowerCase() === 'p')  return 'Ctrl+P';  // Print
    if (ctrl && e.shiftKey && e.key.toLowerCase() === 'i') return 'Ctrl+Shift+I'; // DevTools
    if (ctrl && e.shiftKey && e.key.toLowerCase() === 'j') return 'Ctrl+Shift+J'; // Console
    if (e.key === 'F12')          return 'F12';
    if (e.key === 'PrintScreen')  return 'PrintScreen';
    return null;
  }

  // ─────────────────────────────────────────────────────────────
  //  Feature 4 — Idle Detection (60s default)
  // ─────────────────────────────────────────────────────────────

  _touchActivity() {
    this._lastActivity = Date.now();
    if (this._idleFlagged) {
      this._idleFlagged = false;
      this._enqueue('IDLE_ENDED', { idledFor: this.config.idleThreshold });
    }
    this._resetIdleTimer();
  }

  _resetIdleTimer() {
    clearTimeout(this._idleTimer);
    this._idleTimer = setTimeout(() => this._onIdle(), this.config.idleThreshold * 1000);
  }

  _onIdle() {
    if (!this._active) return;
    this._idleFlagged = true;
    const idleSecs = Math.round((Date.now() - this._lastActivity) / 1000);
    this._enqueue('IDLE_DETECTED', { idleSeconds: idleSecs, threshold: this.config.idleThreshold });
    this._fireViolation('IDLE', `No activity for ${idleSecs}s (threshold: ${this.config.idleThreshold}s)`, { idleSeconds: idleSecs });
  }

  // ─────────────────────────────────────────────────────────────
  //  Listener Management
  // ─────────────────────────────────────────────────────────────

  _attach() {
    // Feature 1 — Tab switch
    this._on(document, 'visibilitychange', () => this._onVisibilityChange());

    // Feature 2 — Window resize (debounced 400ms)
    let resizeDebounce;
    this._on(window, 'resize', () => {
      clearTimeout(resizeDebounce);
      resizeDebounce = setTimeout(() => this._onResize(), 400);
    });

    // Feature 3 — Keyboard blocking
    this._on(document, 'keydown',  (e) => this._onKeyDown(e), true); // capture phase
    this._on(document, 'keyup',    ()  => this._touchActivity());

    // Feature 4 — Idle detection via mouse + keyboard
    this._on(document, 'mousemove', () => this._touchActivity());
    this._on(document, 'mousedown', () => this._touchActivity());
    this._on(document, 'scroll',    () => this._touchActivity());
    this._on(document, 'touchstart',() => this._touchActivity());

    // Copy/paste events (log even when not blocked by keydown)
    this._on(document, 'copy',  (e) => {
      const sel = window.getSelection()?.toString() || '';
      this._enqueue('COPY_ATTEMPT', { charCount: sel.length, preview: sel.slice(0, 60) });
      if (this.config.blockedKeys) e.preventDefault();
    });
    this._on(document, 'paste', (e) => {
      this._enqueue('PASTE_ATTEMPT', {});
      if (this.config.blockedKeys) e.preventDefault();
    });
    this._on(document, 'cut', (e) => {
      this._enqueue('CUT_ATTEMPT', {});
      if (this.config.blockedKeys) e.preventDefault();
    });

    // Context menu (right-click) block
    this._on(document, 'contextmenu', (e) => {
      e.preventDefault();
      this._enqueue('CONTEXT_MENU_BLOCKED', { x: e.clientX, y: e.clientY });
    });

    // Page unload
    this._on(window, 'beforeunload', () => {
      this._enqueue('PAGE_EXIT', { url: window.location.href });
      this._beacon();
    });

    // DevTools resize detection (heuristic)
    this._on(window, 'resize', () => {
      const threshold = 160;
      if (
        (window.outerWidth - window.innerWidth > threshold) ||
        (window.outerHeight - window.innerHeight > threshold)
      ) {
        this._enqueue('DEVTOOLS_OPEN_SUSPECTED', {
          outerW: window.outerWidth, innerW: window.innerWidth,
          outerH: window.outerHeight, innerH: window.innerHeight,
        });
        this._fireViolation('DEVTOOLS', 'DevTools may be open (size heuristic)');
      }
    });
  }

  _detach() {
    this._listeners.forEach(({ target, type, fn, opts }) =>
      target.removeEventListener(type, fn, opts)
    );
    this._listeners = [];
  }

  _on(target, type, fn, capture = false) {
    target.addEventListener(type, fn, capture);
    this._listeners.push({ target, type, fn, opts: capture });
  }

  // ─────────────────────────────────────────────────────────────
  //  Event Queue & Transport
  // ─────────────────────────────────────────────────────────────

  _enqueue(type, details = {}) {
    const event = {
      type,
      sessionId:  this.config.sessionId,
      userId:     this.config.userId,
      timestamp:  new Date().toISOString(),
      url:        window.location.href,
      details,
    };
    this._queue.push(event);
    this._log(`Event: ${type}`, details);
    if (this.config.onEvent) this.config.onEvent(event);
  }

  _fireViolation(code, message, data = {}) {
    const violation = {
      code, message,
      sessionId: this.config.sessionId,
      userId:    this.config.userId,
      timestamp: new Date().toISOString(),
      data,
    };
    this._log(`VIOLATION: ${code} — ${message}`, data);
    if (this.config.onViolation) this.config.onViolation(violation);
  }

  _startBatch() {
    this._batchTimer = setInterval(() => this._flush(), this.config.batchInterval);
  }

  async _flush() {
    if (!this._queue.length) return;
    const batch = [...this._queue];
    this._queue = [];
    await this._send(batch);
  }

  async _send(events, attempt = 1) {
  if (!this.config.endpoint) return;  // ✅ ADD THIS LINE
  try {
    const res = await fetch(this.config.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
      keepalive: true,
    });
      
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this._log(`Sent ${events.length} events`);
    } catch (err) {
      if (attempt < this.config.maxRetries) {
        setTimeout(() => this._send(events, attempt + 1), attempt * 2000);
      } else {
        console.warn('[ExamProctor] Max retries reached — events lost:', events);
      }
    }
  }

  _beacon() {
    if (!this._queue.length) return;
    navigator.sendBeacon(this.config.endpoint, JSON.stringify({ events: this._queue }));
    this._queue = [];
  }

  // ─────────────────────────────────────────────────────────────
  //  Utilities
  // ─────────────────────────────────────────────────────────────

  _genId() {
    return 'sess_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
  }

  _log(msg, data) {
    if (this.config.debug) console.log(`[ExamProctor] ${msg}`, data ?? '');
  }
}

// ─────────────────────────────────────────────────────────────
//  Express Backend Receiver  (Node.js)
// ─────────────────────────────────────────────────────────────
//
//  app.use(express.json());
//  const { examProctoringReceiver } = require('./proctoring-middleware');
//  app.post('/api/proctor/event', examProctoringReceiver);
//

function examProctoringReceiver(req, res) {
  const { events } = req.body || {};

  if (!Array.isArray(events) || events.length === 0) {
    return res.status(400).json({ error: 'No events' });
  }

  const HIGH_RISK = [
    'TAB_LEFT', 'TAB_AWAY_DURATION', 'WINDOW_TOO_SMALL',
    'KEY_BLOCKED', 'IDLE_DETECTED', 'DEVTOOLS_OPEN_SUSPECTED',
    'COPY_ATTEMPT', 'PASTE_ATTEMPT', 'PAGE_EXIT',
  ];

  const processed = events.map(e => ({
    ...e,
    receivedAt: new Date().toISOString(),
    ip: req.ip,
    highRisk: HIGH_RISK.includes(e.type),
  }));

  const violations = processed.filter(e => e.highRisk);

  // ── Replace with your DB / logger / alerting ──
  console.log(`[ExamProctor] ${processed.length} events (${violations.length} violations)`);
  violations.forEach(v =>
    console.warn(`  ⚠  [${v.sessionId}] ${v.type}`, v.details)
  );
  // ─────────────────────────────────────────────

  res.json({ ok: true, received: processed.length, violations: violations.length });
}

if (typeof module !== 'undefined') {
  module.exports = { ExamProctor, examProctoringReceiver };
}

window.ProctoringMiddleware = ExamProctor;