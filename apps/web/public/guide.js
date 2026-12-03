    (function () {
      'use strict';

      var isCrawler = !!(navigator.webdriver || /bingbot|msnbot|adidxbot|googlebot|baiduspider|yandex|duckduckbot|slurp|applebot|bot\b|crawl|spider|headless/i.test(navigator.userAgent || ''));
      var prefersReduced = isCrawler || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      if (!prefersReduced) {
        document.documentElement.classList.add('js-anim');
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            document.documentElement.classList.add('hero-ready');
            setTimeout(function () {
              document.documentElement.classList.add('hero-settled');
            }, 980);
          });
        });
      } else {
        document.documentElement.classList.add('hero-ready', 'hero-settled');
      }

      /* ============================================================
         GLOBAL PHYSICAL KEYCAP FEEDBACK HELPER
      ============================================================ */
      var allKbds = Array.prototype.slice.call(document.querySelectorAll('kbd'));
      function setKeycapPressed(keyText, pressed) {
        var norm = keyText.toLowerCase();
        for (var i = 0; i < allKbds.length; i++) {
          var txt = (allKbds[i].textContent || '').trim().toLowerCase();
          if (txt === norm) {
            allKbds[i].classList.toggle('is-pressed', pressed);
          }
        }
      }

      function isTypingContext(target) {
        if (!target || !target.tagName) return false;
        var tag = target.tagName.toLowerCase();
        return tag === 'input' || tag === 'textarea' || target.isContentEditable;
      }

      /* ============================================================
         1. SCROLL REVEAL, GPU RULER & SLIDING NAV / VERNIER CURSORS
      ============================================================ */
      var revealEls = document.querySelectorAll('[data-reveal]');
      if ('IntersectionObserver' in window && !prefersReduced) {
        var io = new IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-visible');
              io.unobserve(entry.target);
            }
          });
        }, { threshold: 0.12, rootMargin: '0px 0px -24px 0px' });
        revealEls.forEach(function (el) { io.observe(el); });
      } else {
        revealEls.forEach(function (el) { el.classList.add('is-visible'); });
      }

      var scrollBar = document.getElementById('scrollProgress');
      var navActiveBar = document.getElementById('navActiveBar');
      var railVernier = document.getElementById('railVernier');
      var sectionIds = ['hero', 'features', 'quickstart', 'shortcuts', 'editions', 'faq'];
      var sectionEls = sectionIds.map(function (id) { return document.getElementById(id); }).filter(Boolean);
      var navLinks = Array.prototype.slice.call(document.querySelectorAll('.nav-link'));
      var railItems = Array.prototype.slice.call(document.querySelectorAll('.rail-item'));
      var scrollRafPending = false;
      var lastActiveSection = '';

      function syncNavCursors(activeId) {
        var navTargetId = activeId === 'hero' ? 'features' : activeId;
        var activeNavEl = null;
        navLinks.forEach(function (a) {
          var isCur = a.getAttribute('href') === '#' + navTargetId;
          a.classList.toggle('is-active', isCur);
          if (isCur) activeNavEl = a;
        });
        if (navActiveBar && activeNavEl && activeNavEl.offsetWidth > 0) {
          var barX = activeNavEl.offsetLeft + 11;
          var barW = Math.max(12, activeNavEl.offsetWidth - 22);
          navActiveBar.style.transform = 'translate3d(' + barX.toFixed(1) + 'px, 0, 0) scaleX(' + (barW / 100).toFixed(4) + ')';
        }

        var activeRailEl = null;
        railItems.forEach(function (a) {
          var isCur = a.getAttribute('href') === '#' + activeId;
          a.classList.toggle('is-active', isCur);
          if (isCur) activeRailEl = a;
        });
        if (railVernier && activeRailEl && activeRailEl.offsetHeight > 0) {
          var vy = activeRailEl.offsetTop + (activeRailEl.offsetHeight - 18) / 2;
          railVernier.style.transform = 'translate3d(0, ' + vy.toFixed(1) + 'px, 0)';
        }
      }

      function updateScrollUI() {
        scrollRafPending = false;
        var scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
        var maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        var ratio = Math.min(1, Math.max(0, scrollTop / maxScroll));
        if (scrollBar) {
          scrollBar.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
        }

        var activeId = 'hero';
        var triggerY = scrollTop + 140;
        for (var i = 0; i < sectionEls.length; i++) {
          if (sectionEls[i].offsetTop <= triggerY) {
            activeId = sectionEls[i].id;
          }
        }
        if (activeId !== lastActiveSection) {
          lastActiveSection = activeId;
          syncNavCursors(activeId);
        }
      }

      function requestScrollTick() {
        if (!scrollRafPending) {
          scrollRafPending = true;
          requestAnimationFrame(updateScrollUI);
        }
      }

      window.addEventListener('scroll', requestScrollTick, { passive: true });
      window.addEventListener('resize', function () {
        lastActiveSection = '';
        requestScrollTick();
      }, { passive: true });
      updateScrollUI();
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function () {
          lastActiveSection = '';
          updateScrollUI();
        });
      }

      /* ============================================================
         2. HELPER: CALIPER-STRETCH & CLIP-OVERLAY SEGMENTED CONTROLS
      ============================================================ */
      function initSegmented(containerId, onChange) {
        var wrap = document.getElementById(containerId);
        if (!wrap) return null;
        var slider = wrap.querySelector('.seg-slider');
        var buttons = Array.prototype.slice.call(wrap.querySelectorAll('.seg-btn'));
        if (!buttons.length) return null;

        // Build aria-hidden synchronized inverse label overlay so text flips at exact sub-pixel ink edge
        var overlay = document.createElement('div');
        overlay.className = 'seg-clip-overlay';
        overlay.setAttribute('aria-hidden', 'true');
        var overlayLabels = buttons.map(function (b) {
          var sp = document.createElement('span');
          sp.className = 'seg-clip-label';
          sp.textContent = b.textContent;
          overlay.appendChild(sp);
          return sp;
        });
        wrap.appendChild(overlay);
        wrap.classList.add('has-clip-overlay');
        if (slider) slider.style.opacity = '0';

        var curL = 2;
        var curR = 2;
        var targetL = 2;
        var targetR = 2;
        var dirRight = true;
        var segRaf = 0;
        var lastSegTs = 0;

        function applyGeometry(l, r, totalW) {
          var rightInset = Math.max(0, totalW - r);
          overlay.style.clipPath = 'inset(2px ' + rightInset.toFixed(1) + 'px 2px ' + l.toFixed(1) + 'px)';
          if (slider) {
            var w = Math.max(4, r - l);
            slider.style.transform = 'translate3d(' + l.toFixed(1) + 'px, 0, 0) scaleX(' + (w / 100).toFixed(4) + ')';
          }
        }

        function stepSeg(now) {
          var dt = Math.min(0.04, (now - lastSegTs) / 1000);
          lastSegTs = now;
          var totalW = wrap.clientWidth || 200;

          // Asymmetric caliper velocity: leading edge darts fast, trailing edge snaps cleanly behind it
          var rateLead = Math.min(1, dt * 26);
          var rateTrail = Math.min(1, dt * 15);
          var rateL = dirRight ? rateTrail : rateLead;
          var rateR = dirRight ? rateLead : rateTrail;

          curL += (targetL - curL) * rateL;
          curR += (targetR - curR) * rateR;

          if (Math.abs(targetL - curL) < 0.25 && Math.abs(targetR - curR) < 0.25) {
            curL = targetL;
            curR = targetR;
            applyGeometry(curL, curR, totalW);
            segRaf = 0;
            return;
          }
          applyGeometry(curL, curR, totalW);
          segRaf = requestAnimationFrame(stepSeg);
        }

        function measureActive(activeBtn, immediate) {
          if (!activeBtn) return;
          var totalW = wrap.clientWidth || 200;
          var nextL = activeBtn.offsetLeft;
          var nextR = nextL + activeBtn.offsetWidth;
          if (nextR <= nextL) return;

          dirRight = nextL >= curL;
          targetL = nextL;
          targetR = nextR;

          if (immediate || prefersReduced) {
            if (segRaf) { cancelAnimationFrame(segRaf); segRaf = 0; }
            curL = nextL;
            curR = nextR;
            applyGeometry(curL, curR, totalW);
          } else if (!segRaf) {
            lastSegTs = performance.now();
            segRaf = requestAnimationFrame(stepSeg);
          }
        }

        function activate(btn, emit, immediate) {
          var prevIdx = buttons.indexOf(wrap.querySelector('.seg-btn.is-active'));
          var nextIdx = buttons.indexOf(btn);
          buttons.forEach(function (b, idx) {
            var isCur = b === btn;
            b.classList.toggle('is-active', isCur);
            if (b.getAttribute('role') === 'tab') {
              b.setAttribute('aria-selected', isCur ? 'true' : 'false');
            }
            if (overlayLabels[idx]) {
              overlayLabels[idx].textContent = b.textContent;
            }
          });
          measureActive(btn, Boolean(immediate));
          if (emit && onChange) onChange(btn, nextIdx, prevIdx);
        }

        buttons.forEach(function (btn) {
          btn.addEventListener('click', function () { activate(btn, true, false); });
        });

        var initActive = wrap.querySelector('.seg-btn.is-active') || buttons[0];
        measureActive(initActive, true);
        if (document.fonts && document.fonts.ready) {
          document.fonts.ready.then(function () {
            measureActive(wrap.querySelector('.seg-btn.is-active') || buttons[0], true);
          });
        }
        window.addEventListener('resize', function () {
          measureActive(wrap.querySelector('.seg-btn.is-active') || buttons[0], true);
        }, { passive: true });

        return {
          activate: activate,
          sync: function () { measureActive(wrap.querySelector('.seg-btn.is-active') || buttons[0], true); }
        };
      }

      /* ============================================================
         3. HERO INTERACTIVE DUAL-SCALE PHONETIC SCORE SPECIMEN
            - Smart idle/offscreen rAF hibernation (0% background CPU)
            - Direct pointer scrubbing & smooth magnetic click-seek
            - Hover tier cell -> live projection neck highlight
            - Radial caliper wave on Dual-Scale <-> 1:1 Linear switch
      ============================================================ */
      var heroTogglePlayFromKey = null;

      (function initHeroSpecimen() {
        var NS = 'http://www.w3.org/2000/svg';
        var X0 = 64;
        var X1 = 556;
        var W = X1 - X0;
        var TOTAL_T = 1.80;

        var segs = [
          { t0: 0.00, t1: 0.24, ipa: '//',       folded: true,  dual0: 0.000, dual1: 0.050, shortStop: false },
          { t0: 0.24, t1: 0.44, ipa: 'wɔ²¹',     folded: false, dual0: 0.050, dual1: 0.165, shortStop: false },
          { t0: 0.44, t1: 0.64, ipa: 'ʂwɔ⁵⁵',    folded: false, dual0: 0.165, dual1: 0.285, shortStop: false },
          { t0: 0.64, t1: 0.71, ipa: 'tʰ',       folded: false, dual0: 0.285, dual1: 0.365, shortStop: true },
          { t0: 0.71, t1: 0.84, ipa: 'ɛks',      folded: false, dual0: 0.365, dual1: 0.480, shortStop: false },
          { t0: 0.84, t1: 0.89, ipa: 't̚',        folded: false, dual0: 0.480, dual1: 0.555, shortStop: true },
          { t0: 0.89, t1: 1.14, ipa: 'ɡɹɪd',     folded: false, dual0: 0.555, dual1: 0.695, shortStop: false },
          { t0: 1.14, t1: 1.38, ipa: 'ʈʂɤ⁵¹kə',  folded: false, dual0: 0.695, dual1: 0.835, shortStop: false },
          { t0: 1.38, t1: 1.62, ipa: 'tsʰɿ³⁵',   folded: false, dual0: 0.835, dual1: 0.955, shortStop: false },
          { t0: 1.62, t1: 1.80, ipa: '//',       folded: true,  dual0: 0.955, dual1: 1.000, shortStop: false }
        ];

        var words = [
          { t0: 0.00, t1: 0.24, text: '//',       folded: true,  dual0: 0.000, dual1: 0.050 },
          { t0: 0.24, t1: 0.44, text: '我',       folded: false, dual0: 0.050, dual1: 0.165 },
          { t0: 0.44, t1: 0.64, text: '说',       folded: false, dual0: 0.165, dual1: 0.285 },
          { t0: 0.64, t1: 1.14, text: 'TextGrid', folded: false, dual0: 0.285, dual1: 0.695, accent: true },
          { t0: 1.14, t1: 1.38, text: '这个',     folded: false, dual0: 0.695, dual1: 0.835 },
          { t0: 1.38, t1: 1.62, text: '词',       folded: false, dual0: 0.835, dual1: 0.955 },
          { t0: 1.62, t1: 1.80, text: '//',       folded: true,  dual0: 0.955, dual1: 1.000 }
        ];

        var pointEvents = [
          { t: 0.64, label: '语码切换', color: '#1D4ED8' },
          { t: 0.89, label: 'ɡ 除阻',   color: '#B45309' },
          { t: 1.54, label: '句末升调 H*', color: '#B91C1C' }
        ];

        function svgEl(tag, attrs) {
          var el = document.createElementNS(NS, tag);
          if (attrs) {
            Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
          }
          return el;
        }

        var rulerG = document.getElementById('heroRulerTicks');
        for (var i = 0; i <= 18; i++) {
          var t = i * 0.1;
          var rx = X0 + (t / TOTAL_T) * W;
          var major = i % 3 === 0;
          rulerG.appendChild(svgEl('line', {
            x1: rx.toFixed(1), y1: major ? '12' : '18',
            x2: rx.toFixed(1), y2: '24',
            stroke: major ? '#6A675F' : '#C5C0B5', 'stroke-width': '1'
          }));
          if (major) {
            var isLast = i === 18;
            var lbl = svgEl('text', {
              x: (isLast ? rx - 1 : rx + 2).toFixed(1),
              y: '10.5',
              'text-anchor': isLast ? 'end' : 'start',
              'font-family': 'JetBrains Mono, Consolas, monospace',
              'font-size': '9', fill: '#6A675F'
            });
            lbl.textContent = t.toFixed(1) + 's';
            rulerG.appendChild(lbl);
          }
        }

        function voicedEnergy(t) {
          var vowels = [
            { c: 0.34, w: 0.085, a: 0.90 },
            { c: 0.56, w: 0.068, a: 0.86 },
            { c: 0.75, w: 0.042, a: 0.82 },
            { c: 1.01, w: 0.095, a: 0.92 },
            { c: 1.27, w: 0.088, a: 0.85 },
            { c: 1.52, w: 0.075, a: 0.94 }
          ];
          var e = 0;
          for (var i = 0; i < vowels.length; i++) {
            var d = (t - vowels[i].c) / vowels[i].w;
            e = Math.max(e, vowels[i].a * Math.exp(-d * d * 1.45));
          }
          return e;
        }

        function fricativeEnergy(t) {
          var frics = [
            { c: 0.475, w: 0.032, a: 0.70 },
            { c: 0.675, w: 0.024, a: 0.62 },
            { c: 0.810, w: 0.028, a: 0.78 },
            { c: 0.868, w: 0.015, a: 0.58 },
            { c: 1.168, w: 0.028, a: 0.64 },
            { c: 1.415, w: 0.032, a: 0.74 }
          ];
          var e = 0;
          for (var i = 0; i < frics.length; i++) {
            var d = (t - frics[i].c) / frics[i].w;
            e = Math.max(e, frics[i].a * Math.exp(-d * d * 1.9));
          }
          return e;
        }

        var wavePts = [];
        for (var k = 0; k <= 320; k++) {
          var wt = (k / 320) * TOTAL_T;
          var wx = X0 + (wt / TOTAL_T) * W;
          var ve = voicedEnergy(wt);
          var fe = fricativeEnergy(wt);
          var voicedOsc = Math.sin(k * 1.65) * 0.62 + Math.sin(k * 3.3 + 0.5) * 0.28 + Math.sin(k * 5.0) * 0.1;
          var noiseOsc = Math.sin(k * 19.7) * Math.cos(k * 7.3);
          var amp = ve * voicedOsc * 21 + fe * noiseOsc * 11 + 0.45 * Math.sin(k * 3.7);
          var wy = 51 + amp;
          wavePts.push((k === 0 ? 'M' : 'L') + wx.toFixed(1) + ' ' + wy.toFixed(1));
        }
        document.getElementById('heroWavePath').setAttribute('d', wavePts.join(' '));

        var specG = document.getElementById('heroSpecBars');
        var specRects = [];
        var cols = 92;
        var rows = 9;
        var colW = W / cols;
        var rowH = 74 / rows;
        for (var c = 0; c < cols; c++) {
          var ct = ((c + 0.5) / cols) * TOTAL_T;
          var ve = voicedEnergy(ct);
          var fe = fricativeEnergy(ct);
          for (var row = 0; row < rows; row++) {
            var fNorm = 1 - row / (rows - 1);
            var f1Band = Math.exp(-Math.pow((fNorm - 0.18) / 0.14, 2));
            var f2Band = Math.exp(-Math.pow((fNorm - (0.50 + 0.12 * Math.sin(ct * 6.5))) / 0.15, 2));
            var f3Band = Math.exp(-Math.pow((fNorm - 0.78) / 0.14, 2)) * 0.45;
            var hiFricBand = Math.exp(-Math.pow((fNorm - 0.82) / 0.20, 2));
            var val = ve * (f1Band * 0.72 + f2Band * 0.64 + f3Band * 0.4) + fe * hiFricBand * 0.72;
            var alpha = Math.min(0.72, val);
            if (alpha > 0.045) {
              var baseStr = alpha.toFixed(2);
              var rect = svgEl('rect', {
                x: (X0 + c * colW).toFixed(1),
                y: (81 + row * rowH).toFixed(1),
                width: Math.max(1, colW - 0.4).toFixed(1),
                height: (rowH - 0.5).toFixed(1),
                fill: '#141413',
                opacity: baseStr
              });
              specG.appendChild(rect);
              specRects.push({ el: rect, base: alpha, baseStr: baseStr, t: ct, boosted: false });
            }
          }
        }

        function makeVoicedContour(fn) {
          var d = '';
          var active = false;
          for (var i = 0; i <= 160; i++) {
            var t = (i / 160) * TOTAL_T;
            if (voicedEnergy(t) > 0.28) {
              var x = X0 + (t / TOTAL_T) * W;
              var y = fn(t);
              d += (active ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1) + ' ';
              active = true;
            } else {
              active = false;
            }
          }
          return d;
        }

        var f0El = document.getElementById('heroF0Path');
        f0El.setAttribute('d', makeVoicedContour(function (t) {
          if (t < 0.45) return 124 + (t - 0.24) * 65;
          if (t < 0.65) return 105 + Math.sin(t * 14) * 1.5;
          if (t < 0.85) return 109 + (t - 0.71) * 45;
          if (t < 1.15) return 118 + (t - 0.89) * 32;
          if (t < 1.39) return 108 + (t - 1.14) * 78;
          return 134 - (t - 1.38) * 105;
        }));
        document.getElementById('heroF1Path').setAttribute('d', makeVoicedContour(function (t) {
          return 141 + Math.cos(t * 10.5) * 4.5;
        }));
        document.getElementById('heroF2Path').setAttribute('d', makeVoicedContour(function (t) {
          return 107 + Math.sin(t * 7.8 + 0.4) * 10;
        }));

        var neckG = document.getElementById('heroNeckPaths');
        var wordG = document.getElementById('heroTierWord');
        var ipaG = document.getElementById('heroTierIpa');
        var pointG = document.getElementById('heroTierPoints');
        var captionEl = document.getElementById('heroModeCaption');

        var morph = 1;
        var targetMorph = 1;
        var caliperPulse = 0;
        var maxLoops = 2;
        var completedLoops = 0;
        var playing = false;
        var isScrubbing = false;
        var wasPlayingBeforeScrub = false;
        var curTime = 0.0;
        var seekTargetTime = null;
        var hoveredRange = null; // { t0, t1, label }
        var heroInView = true;
        var rafId = 0;
        var lastTs = performance.now();

        function getModeDefaultCaption() {
          return targetMorph > 0.5
            ? '长静默折叠 · 短塞音自动舒展 · 三层与点标同步对齐'
            : '1:1 线性模式 · 注意「tʰ」「t̚」极短塞音被挤窄、静默占宽';
        }

        function setHoverRange(rangeObj) {
          hoveredRange = rangeObj;
          if (captionEl) {
            if (rangeObj) {
              var physMs = Math.round((rangeObj.t1 - rangeObj.t0) * 1000);
              var dualPct = Math.round(((rangeObj.dual1 - rangeObj.dual0) / ((rangeObj.t1 - rangeObj.t0) / TOTAL_T) - 1) * 100);
              var stretchTxt = dualPct > 8 ? (' · 双尺舒展 +' + dualPct + '%') : '';
              captionEl.textContent = '区间 [' + rangeObj.label + '] · 物理时长 ' + physMs + ' ms' + (targetMorph > 0.5 ? stretchTxt : ' · 1:1 物理比例');
            } else {
              captionEl.textContent = getModeDefaultCaption();
            }
          }
          renderSingleSnapshot();
        }

        var wordNodes = words.map(function (w) {
          var rect = svgEl('rect', {
            y: '200', height: '42',
            fill: w.folded ? 'url(#silenceHatch)' : '#FFFFFF',
            stroke: '#D3CFC5', 'stroke-width': '1'
          });
          var text = svgEl('text', {
            y: '225.5', 'text-anchor': 'middle',
            'font-family': w.accent ? 'JetBrains Mono, Inter, sans-serif' : 'Inter, Noto Sans SC, sans-serif',
            'font-size': w.folded ? '10.5' : '13.5',
            'font-weight': w.folded ? '400' : '700',
            fill: w.folded ? '#9E9B92' : '#141413'
          });
          text.textContent = w.text;
          if (!w.folded) {
            rect.addEventListener('pointerenter', function () {
              setHoverRange({ t0: w.t0, t1: w.t1, dual0: w.dual0, dual1: w.dual1, label: w.text });
            });
            rect.addEventListener('pointerleave', function () { setHoverRange(null); });
          }
          wordG.appendChild(rect);
          wordG.appendChild(text);
          return { word: w, rect: rect, text: text };
        });

        var cellNodes = segs.map(function (s, idx) {
          var ipaRect = svgEl('rect', {
            y: '242', height: '48',
            fill: s.folded ? 'url(#silenceHatch)' : '#FFFFFF',
            stroke: '#D3CFC5', 'stroke-width': '1'
          });
          var ipaText = svgEl('text', {
            y: '270.5', 'text-anchor': 'middle',
            'font-family': s.folded ? 'var(--font-mono)' : 'var(--font-ipa)',
            'font-size': s.folded ? '10' : '12.5',
            fill: s.folded ? '#9E9B92' : '#5C5951'
          });
          ipaText.textContent = s.ipa;
          if (!s.folded) {
            ipaRect.addEventListener('pointerenter', function () {
              setHoverRange({ t0: s.t0, t1: s.t1, dual0: s.dual0, dual1: s.dual1, label: s.ipa });
            });
            ipaRect.addEventListener('pointerleave', function () { setHoverRange(null); });
          }
          ipaG.appendChild(ipaRect);
          ipaG.appendChild(ipaText);

          var neckLine = idx > 0 ? svgEl('path', { fill: 'none', stroke: '#C5C0B5', 'stroke-width': '1' }) : null;
          if (neckLine) neckG.appendChild(neckLine);

          var bandFill = !s.folded ? svgEl('path', { fill: '#1D4ED8', opacity: '0' }) : null;
          if (bandFill) neckG.insertBefore(bandFill, neckG.firstChild);

          return { seg: s, ipaRect: ipaRect, ipaText: ipaText, neckLine: neckLine, bandFill: bandFill };
        });

        var pointNodes = pointEvents.map(function (pt) {
          var g = svgEl('g');
          var stem = svgEl('line', { y1: '290', y2: '317', stroke: pt.color, 'stroke-width': '1.25' });
          var diamond = svgEl('polygon', { fill: pt.color });
          var box = svgEl('rect', { y: '322', height: '16', fill: '#FFFFFF', stroke: pt.color, 'stroke-width': '1' });
          var label = svgEl('text', {
            y: '333', 'text-anchor': 'middle',
            'font-family': 'Inter, Noto Sans SC, sans-serif', 'font-size': '9.5', 'font-weight': '600',
            fill: pt.color
          });
          label.textContent = pt.label;
          g.appendChild(stem);
          g.appendChild(diamond);
          g.appendChild(box);
          g.appendChild(label);
          pointG.appendChild(g);
          return { pt: pt, stem: stem, diamond: diamond, box: box, label: label };
        });

        var clockEl = document.getElementById('heroClock');
        var loopHintEl = document.getElementById('heroLoopHint');
        var headUpper = document.getElementById('heroHeadUpper');
        var headNeck = document.getElementById('heroHeadNeck');
        var headLower = document.getElementById('heroHeadLower');
        var headCap = document.getElementById('heroHeadCap');
        var playBtn = document.getElementById('heroPlayBtn');
        var playIcon = document.getElementById('heroPlayIcon');

        function syncPlayIcon() {
          playIcon.innerHTML = playing
            ? '<g class="t-pause-root"><rect class="bar bar-l" x="3.8" y="2.8" width="3" height="10.4" rx="1.1"/><rect class="bar bar-r" x="9.2" y="2.8" width="3" height="10.4" rx="1.1"/></g>'
            : '<path class="t-play" d="M4.3 3.55 C4.3 2.75 5.18 2.26 5.86 2.68 L12.92 7.13 C13.56 7.53 13.56 8.47 12.92 8.87 L5.86 13.32 C5.18 13.74 4.3 13.25 4.3 12.45 Z"/>';
          if (loopHintEl) {
            if (isScrubbing) {
              loopHintEl.textContent = '实时擦除定位 · ' + curTime.toFixed(3) + ' s';
            } else if (playing) {
              loopHintEl.textContent = '演示中（第 ' + (completedLoops + 1) + ' / ' + maxLoops + ' 遍）';
            } else if (completedLoops >= maxLoops) {
              loopHintEl.textContent = '已播放 2 遍并停止 · 拖谱擦除或点播放重播';
            } else {
              loopHintEl.textContent = '已暂停 · 按住谱面左右拖动可擦除定位';
            }
          }
        }

        // Radial wave morph: center short stops (t ~ 0.78s) lead expansion when entering dual-scale!
        function getBoundaryMorph(physFrac) {
          if (Math.abs(targetMorph - morph) < 0.002) return morph;
          var centerDist = Math.abs(physFrac - 0.43); // 0.78s / 1.80s = 0.433
          var waveBias = (0.28 - centerDist) * 0.22 * Math.sin(morph * Math.PI);
          return Math.min(1, Math.max(0, morph + (targetMorph > morph ? waveBias : -waveBias)));
        }

        function getLowerX(fracLinear, fracDual) {
          var m = getBoundaryMorph(fracLinear);
          var f = fracLinear + (fracDual - fracLinear) * m;
          return X0 + f * W;
        }

        function mapTimeToLowerX(t) {
          for (var i = 0; i < segs.length; i++) {
            var s = segs[i];
            if (t >= s.t0 && (t <= s.t1 || i === segs.length - 1)) {
              var local = s.t1 > s.t0 ? (t - s.t0) / (s.t1 - s.t0) : 0;
              var x0 = getLowerX(s.t0 / TOTAL_T, s.dual0);
              var x1 = getLowerX(s.t1 / TOTAL_T, s.dual1);
              return { x: x0 + local * (x1 - x0), idx: i };
            }
          }
          return { x: X0, idx: 0 };
        }

        function drawSpecimenDOM() {
          var mapped = mapTimeToLowerX(curTime);
          var activeSegIdx = mapped.idx;
          var hasPlayFocus = playing || isScrubbing || curTime > 0.001;

          for (var wi = 0; wi < wordNodes.length; wi++) {
            var wn = wordNodes[wi];
            var w = wn.word;
            var wx0 = getLowerX(w.t0 / TOTAL_T, w.dual0);
            var wx1 = getLowerX(w.t1 / TOTAL_T, w.dual1);
            var ww = Math.max(1, wx1 - wx0);
            var wHovered = hoveredRange && w.t0 >= hoveredRange.t0 - 0.001 && w.t1 <= hoveredRange.t1 + 0.001;
            var wHit = !w.folded && (wHovered || (hasPlayFocus && curTime >= w.t0 && curTime < w.t1));
            wn.rect.setAttribute('x', wx0.toFixed(1));
            wn.rect.setAttribute('width', ww.toFixed(1));
            wn.rect.setAttribute('fill', wHit ? '#EEF3FF' : (w.folded ? 'url(#silenceHatch)' : '#FFFFFF'));
            wn.rect.setAttribute('stroke', wHit ? '#1D4ED8' : '#D3CFC5');
            wn.text.setAttribute('x', (wx0 + ww / 2).toFixed(1));
            wn.text.setAttribute('fill', wHit ? '#1D4ED8' : (w.folded ? '#9E9B92' : '#141413'));
            wn.text.setAttribute('opacity', w.folded && morph < 0.25 ? '0.5' : '1');
          }

          for (var i = 0; i < cellNodes.length; i++) {
            var n = cellNodes[i];
            var s = n.seg;
            var ux0 = X0 + (s.t0 / TOTAL_T) * W;
            var ux1 = X0 + (s.t1 / TOTAL_T) * W;
            var lx0 = getLowerX(s.t0 / TOTAL_T, s.dual0);
            var lx1 = getLowerX(s.t1 / TOTAL_T, s.dual1);
            var cw = Math.max(1, lx1 - lx0);
            var cx = lx0 + cw / 2;
            var segHovered = hoveredRange && s.t0 >= hoveredRange.t0 - 0.001 && s.t1 <= hoveredRange.t1 + 0.001;
            var stopGlow = s.shortStop && caliperPulse > 0.05;
            var isHit = !s.folded && (segHovered || stopGlow || (hasPlayFocus && i === activeSegIdx));

            n.ipaRect.setAttribute('x', lx0.toFixed(1));
            n.ipaRect.setAttribute('width', cw.toFixed(1));
            n.ipaRect.setAttribute('fill', isHit ? '#EEF3FF' : (s.folded ? 'url(#silenceHatch)' : '#FFFFFF'));
            n.ipaRect.setAttribute('stroke', isHit ? '#1D4ED8' : '#D3CFC5');
            n.ipaText.setAttribute('x', cx.toFixed(1));
            n.ipaText.setAttribute('fill', isHit ? '#1D4ED8' : (s.folded ? '#9E9B92' : '#5C5951'));
            var ipaScale = cw < 38 ? Math.max(0.6, cw / 40) : 1;
            n.ipaText.setAttribute('font-size', (12.2 * ipaScale).toFixed(1));

            if (n.neckLine) {
              n.neckLine.setAttribute('d',
                'M ' + ux0.toFixed(1) + ' 158 C ' + ux0.toFixed(1) + ' 179 ' + lx0.toFixed(1) + ' 179 ' + lx0.toFixed(1) + ' 200'
              );
              var prevHovered = hoveredRange && i > 0 && segs[i - 1].t0 >= hoveredRange.t0 - 0.001 && segs[i - 1].t1 <= hoveredRange.t1 + 0.001;
              var edgeActive = segHovered || prevHovered || (hasPlayFocus && !segs[activeSegIdx].folded && (i === activeSegIdx || i === activeSegIdx + 1));
              n.neckLine.setAttribute('stroke', edgeActive ? '#1D4ED8' : '#C5C0B5');
              n.neckLine.setAttribute('stroke-width', edgeActive ? '1.25' : '1');
            }
            if (n.bandFill) {
              n.bandFill.setAttribute('d',
                'M ' + ux0.toFixed(1) + ' 158 L ' + ux1.toFixed(1) + ' 158 ' +
                'C ' + ux1.toFixed(1) + ' 179 ' + lx1.toFixed(1) + ' 179 ' + lx1.toFixed(1) + ' 200 ' +
                'L ' + lx0.toFixed(1) + ' 200 ' +
                'C ' + lx0.toFixed(1) + ' 179 ' + ux0.toFixed(1) + ' 179 ' + ux0.toFixed(1) + ' 158 Z'
              );
              var bandOp = segHovered ? 0.22 : (stopGlow ? 0.22 * caliperPulse : (hasPlayFocus && i === activeSegIdx ? 0.14 : 0));
              n.bandFill.setAttribute('opacity', bandOp.toFixed(2));
            }
          }

          for (var pi = 0; pi < pointNodes.length; pi++) {
            var pn = pointNodes[pi];
            var px = mapTimeToLowerX(pn.pt.t).x;
            var boxW = pn.pt.label.length * 10 + 10;
            var bx = Math.min(X1 - boxW, Math.max(X0, px - boxW / 2));
            var near = Math.abs(curTime - pn.pt.t) < 0.09 && hasPlayFocus;
            pn.stem.setAttribute('x1', px.toFixed(1));
            pn.stem.setAttribute('x2', px.toFixed(1));
            pn.diamond.setAttribute('points',
              px.toFixed(1) + ',312 ' + (px + 4).toFixed(1) + ',317 ' + px.toFixed(1) + ',322 ' + (px - 4).toFixed(1) + ',317'
            );
            pn.box.setAttribute('x', bx.toFixed(1));
            pn.box.setAttribute('width', boxW.toFixed(1));
            pn.box.setAttribute('fill', near ? pn.pt.color : '#FFFFFF');
            pn.label.setAttribute('x', (bx + boxW / 2).toFixed(1));
            pn.label.setAttribute('fill', near ? '#FFFFFF' : pn.pt.color);
          }

          // Diff-guarded spectrogram highlight: touches only ~8 rects near playhead/hover instead of 500+
          for (var r = 0; r < specRects.length; r++) {
            var sr = specRects[r];
            var inHoverBand = hoveredRange && sr.t >= hoveredRange.t0 && sr.t <= hoveredRange.t1;
            var dist = Math.abs(sr.t - curTime);
            var nearHead = hasPlayFocus && dist < 0.065;
            if (inHoverBand || nearHead) {
              var boost = inHoverBand ? 0.22 : (1 - dist / 0.065) * 0.28;
              sr.el.setAttribute('fill', '#1D4ED8');
              sr.el.setAttribute('opacity', Math.min(0.92, sr.base + boost).toFixed(2));
              sr.boosted = true;
            } else if (sr.boosted) {
              sr.el.setAttribute('fill', '#141413');
              sr.el.setAttribute('opacity', sr.baseStr);
              sr.boosted = false;
            }
          }

          var ux = X0 + (curTime / TOTAL_T) * W;
          var lx = mapped.x;
          var capHalf = isScrubbing ? 5.5 : 4;
          headUpper.setAttribute('x1', ux.toFixed(1));
          headUpper.setAttribute('x2', ux.toFixed(1));
          headNeck.setAttribute('d', 'M ' + ux.toFixed(1) + ' 158 C ' + ux0Control(ux, lx) + ' ' + lx.toFixed(1) + ' 200');
          headLower.setAttribute('x1', lx.toFixed(1));
          headLower.setAttribute('x2', lx.toFixed(1));
          headCap.setAttribute('points', (ux - capHalf).toFixed(1) + ',17.5 ' + (ux + capHalf).toFixed(1) + ',17.5 ' + ux.toFixed(1) + ',24.5');
          clockEl.textContent = curTime.toFixed(3) + ' s';
        }

        function ux0Control(ux, lx) {
          return ux.toFixed(1) + ' 179 ' + lx.toFixed(1) + ' 179';
        }

        function renderSingleSnapshot() {
          drawSpecimenDOM();
        }

        function wakeHeroLoop() {
          if (!rafId && heroInView) {
            lastTs = performance.now();
            rafId = requestAnimationFrame(renderHeroFrame);
          }
        }

        function renderHeroFrame(now) {
          rafId = 0;
          var dt = Math.min(0.05, (now - lastTs) / 1000);
          lastTs = now;

          var morphDiff = targetMorph - morph;
          if (Math.abs(morphDiff) > 0.0008) {
            morph += morphDiff * Math.min(1, dt * 12.5);
          } else {
            morph = targetMorph;
          }

          if (caliperPulse > 0.005) {
            caliperPulse *= Math.max(0, 1 - dt * 3.8);
          } else {
            caliperPulse = 0;
          }

          if (seekTargetTime !== null && !isScrubbing) {
            var tDiff = seekTargetTime - curTime;
            if (Math.abs(tDiff) > 0.003) {
              curTime += tDiff * Math.min(1, dt * 22);
            } else {
              curTime = seekTargetTime;
              seekTargetTime = null;
            }
          } else if (playing && !isScrubbing) {
            curTime += dt * 0.48;
            if (curTime >= TOTAL_T) {
              completedLoops++;
              curTime = 0.0;
              if (completedLoops >= maxLoops) {
                playing = false;
              }
              syncPlayIcon();
            }
          }

          drawSpecimenDOM();

          var stillAnimating = playing || isScrubbing || Math.abs(targetMorph - morph) > 0.0008 || seekTargetTime !== null || caliperPulse > 0.005;
          if (stillAnimating && heroInView) {
            rafId = requestAnimationFrame(renderHeroFrame);
          }
        }

        // Observe Hero visibility to hibernate rAF completely when scrolled away
        var heroSec = document.getElementById('hero');
        if ('IntersectionObserver' in window && heroSec) {
          var heroVisObserver = new IntersectionObserver(function (entries) {
            entries.forEach(function (entry) {
              heroInView = entry.isIntersecting;
              if (heroInView) {
                wakeHeroLoop();
              } else if (rafId) {
                cancelAnimationFrame(rafId);
                rafId = 0;
              }
            });
          }, { threshold: 0.02 });
          heroVisObserver.observe(heroSec);
        }

        // Initial draw + Beat 2/3 stroke trace & auto-play handoff
        drawSpecimenDOM();
        syncPlayIcon();

        if (!prefersReduced) {
          var waveEl = document.getElementById('heroWavePath');
          [waveEl, f0El].forEach(function (pathEl, idx) {
            if (!pathEl || typeof pathEl.getTotalLength !== 'function') return;
            var len = pathEl.getTotalLength();
            pathEl.style.strokeDasharray = len + ' ' + len;
            pathEl.style.strokeDashoffset = String(len);
            pathEl.style.transition = 'stroke-dashoffset 0.78s cubic-bezier(0.16, 1, 0.3, 1) ' + (idx === 0 ? '0.18s' : '0.3s');
            requestAnimationFrame(function () {
              requestAnimationFrame(function () {
                pathEl.style.strokeDashoffset = '0';
              });
            });
          });
          setTimeout(function () {
            if (completedLoops === 0 && !playing && !isScrubbing) {
              playing = true;
              syncPlayIcon();
              wakeHeroLoop();
            }
          }, 680);
        }

        // Mode switcher with short-stop caliper highlight pulse
        initSegmented('heroModeSeg', function (btn) {
          var isDual = btn.getAttribute('data-mode') === 'dual';
          targetMorph = isDual ? 1 : 0;
          if (isDual && !prefersReduced) caliperPulse = 1;
          if (!hoveredRange && captionEl) {
            captionEl.textContent = getModeDefaultCaption();
          }
          wakeHeroLoop();
        });

        function togglePlay() {
          if (!playing && completedLoops >= maxLoops) {
            completedLoops = 0;
            curTime = 0;
          }
          seekTargetTime = null;
          playing = !playing;
          syncPlayIcon();
          wakeHeroLoop();
        }

        playBtn.addEventListener('click', togglePlay);
        heroTogglePlayFromKey = function () {
          if (!heroInView) return false;
          togglePlay();
          return true;
        };

        // Acoustics toggle with F0 oscilloscope trace lock-in
        var acToggle = document.getElementById('heroAcousticsToggle');
        var acOverlay = document.getElementById('heroAcousticsOverlay');
        acToggle.addEventListener('click', function () {
          var next = acToggle.getAttribute('aria-pressed') !== 'true';
          acToggle.setAttribute('aria-pressed', next ? 'true' : 'false');
          acOverlay.style.opacity = next ? '1' : '0';
          if (next && !prefersReduced && f0El && typeof f0El.getTotalLength === 'function') {
            var len = f0El.getTotalLength();
            f0El.style.transition = 'none';
            f0El.style.strokeDasharray = len + ' ' + len;
            f0El.style.strokeDashoffset = String(len);
            void f0El.getBoundingClientRect();
            f0El.style.transition = 'stroke-dashoffset 0.52s cubic-bezier(0.16, 1, 0.3, 1)';
            f0El.style.strokeDashoffset = '0';
          }
        });

        // Direct Pointer Scrubbing + Magnetic Click Seek on Specimen Stage
        var stageEl = document.getElementById('heroSpecimenStage');
        var svgNode = document.getElementById('heroSvg');
        var scrubStartX = 0;
        var movedDuringScrub = false;

        function clientXToTime(clientX, clientY) {
          var rect = svgNode.getBoundingClientRect();
          var relX = ((clientX - rect.left) / Math.max(1, rect.width)) * 580;
          var relY = ((clientY - rect.top) / Math.max(1, rect.height)) * 344;
          var clampedX = Math.min(X1, Math.max(X0, relX));
          // If dragging in lower dual-scale tiers (y >= 200), inverse-map back to physical time!
          if (relY >= 200 && morph > 0.05) {
            for (var i = 0; i < segs.length; i++) {
              var s = segs[i];
              var sx0 = getLowerX(s.t0 / TOTAL_T, s.dual0);
              var sx1 = getLowerX(s.t1 / TOTAL_T, s.dual1);
              if (clampedX >= sx0 && (clampedX <= sx1 || i === segs.length - 1)) {
                var local = sx1 > sx0 ? (clampedX - sx0) / (sx1 - sx0) : 0;
                return s.t0 + local * (s.t1 - s.t0);
              }
            }
          }
          return ((clampedX - X0) / W) * TOTAL_T;
        }

        stageEl.addEventListener('pointerdown', function (e) {
          if (e.button !== undefined && e.button !== 0) return;
          isScrubbing = true;
          movedDuringScrub = false;
          scrubStartX = e.clientX;
          wasPlayingBeforeScrub = playing;
          if (!playing && completedLoops >= maxLoops) {
            completedLoops = 0;
          }
          stageEl.classList.add('is-scrubbing');
          if (stageEl.setPointerCapture) {
            try { stageEl.setPointerCapture(e.pointerId); } catch (err) {}
          }
          var nextT = clientXToTime(e.clientX, e.clientY);
          seekTargetTime = nextT;
          if (prefersReduced) curTime = nextT;
          syncPlayIcon();
          wakeHeroLoop();
        });

        stageEl.addEventListener('pointermove', function (e) {
          if (!isScrubbing) return;
          if (Math.abs(e.clientX - scrubStartX) > 3) {
            movedDuringScrub = true;
          }
          if (movedDuringScrub) {
            seekTargetTime = null;
            curTime = clientXToTime(e.clientX, e.clientY);
            syncPlayIcon();
            drawSpecimenDOM();
          }
        });

        function finishScrub(e) {
          if (!isScrubbing) return;
          isScrubbing = false;
          stageEl.classList.remove('is-scrubbing');
          if (stageEl.releasePointerCapture && e && e.pointerId !== undefined) {
            try { stageEl.releasePointerCapture(e.pointerId); } catch (err) {}
          }
          if (!movedDuringScrub && e) {
            // Smooth magnetic seek on single click
            var targetT = clientXToTime(e.clientX, e.clientY);
            if (prefersReduced) {
              curTime = targetT;
              seekTargetTime = null;
            } else {
              seekTargetTime = targetT;
            }
            if (wasPlayingBeforeScrub) playing = true;
          } else if (wasPlayingBeforeScrub) {
            playing = true;
          }
          syncPlayIcon();
          wakeHeroLoop();
        }

        stageEl.addEventListener('pointerup', finishScrub);
        stageEl.addEventListener('pointercancel', finishScrub);
      })();

      /* ============================================================
         4. CARD 01: DUAL-SCALE ±40ms MICRO-LOUPE & ZERO-CROSS DEMO
            - Direct dragging on both upper fine-vernier & lower context SVG
            - Real Z key hold linkage + keycap depression
            - Smooth magnetic potential well (zero hard-snap stutter) + lock pulse
      ============================================================ */
      var loupeHoldZHandler = null;

      (function initLoupeDemo() {
        var NS = 'http://www.w3.org/2000/svg';
        var loupeSvg = document.getElementById('loupeSvg');
        var zoomWave = document.getElementById('loupeZoomWave');
        var zoomFill = document.getElementById('loupeZoomFill');
        var zoomZerosG = document.getElementById('loupeZoomZeros');
        var snapTarget = document.getElementById('loupeSnapTarget');
        var snapPulse = document.getElementById('loupeSnapPulse');
        var snapBadge = document.getElementById('loupeSnapBadge');
        var bridgeFill = document.getElementById('loupeBridgeFill');
        var bridgeL = document.getElementById('loupeBridgeL');
        var bridgeR = document.getElementById('loupeBridgeR');
        var ctxSpecG = document.getElementById('loupeCtxSpec');
        var ctxWave = document.getElementById('loupeCtxWave');
        var ctxBox = document.getElementById('loupeCtxBox');
        var ctxLine = document.getElementById('loupeCtxLine');
        var ctxRulerG = document.getElementById('loupeCtxRuler');
        var range = document.getElementById('loupeRange');
        var readout = document.getElementById('loupeReadout');
        var snapToggle = document.getElementById('loupeSnapToggle');
        if (!zoomWave || !range || !loupeSvg) return;

        var X_MIN = 8;
        var X_MAX = 432;
        var X_W = X_MAX - X_MIN;
        var SLIDER_MIN = Number(range.min) || 70;
        var SLIDER_MAX = Number(range.max) || 370;
        var T_START = 0.490;
        var T_SPAN = 0.300;
        var HALF_WIN = 0.040;

        function svgEl(tag, attrs) {
          var el = document.createElementNS(NS, tag);
          if (attrs) {
            Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
          }
          return el;
        }

        function sampleWave(t) {
          var dt = t - 0.615;
          var env = 0.09 + 0.88 / (1 + Math.exp(-dt * 42));
          env *= (0.85 + 0.15 * Math.cos((t - 0.68) * 26));
          var f0 = 135 + 18 * Math.sin((t - 0.50) * 14);
          var ph = (t - 0.49) * f0 * Math.PI * 2;
          var burst = Math.exp(-Math.pow((t - 0.612) / 0.008, 2)) * 0.45 * Math.sin(t * 2100);
          var tone = Math.sin(ph) * 0.62 + Math.sin(ph * 2.0 + 0.6) * 0.28 + Math.sin(ph * 3.0 - 0.4) * 0.14;
          return Math.max(-1, Math.min(1, env * tone + burst));
        }

        var zeroTimes = [];
        var stepT = 0.0005;
        var prevV = sampleWave(T_START);
        for (var tt = T_START + stepT; tt <= T_START + T_SPAN; tt += stepT) {
          var curV = sampleWave(tt);
          if ((prevV <= 0 && curV > 0) || (prevV >= 0 && curV < 0)) {
            var frac = Math.abs(prevV) / (Math.abs(prevV) + Math.abs(curV) + 1e-9);
            zeroTimes.push(tt - stepT + frac * stepT);
          }
          prevV = curV;
        }

        var specCols = 64;
        var cw = X_W / specCols;
        for (var c = 0; c < specCols; c++) {
          var ct = T_START + ((c + 0.5) / specCols) * T_SPAN;
          var env = 0.08 + 0.82 / (1 + Math.exp(-(ct - 0.615) * 42));
          for (var r = 0; r < 5; r++) {
            var bw = Math.exp(-Math.pow((r - 2.4 - Math.sin(c * 0.25) * 0.6) / 1.4, 2));
            var op = Math.min(0.32, env * bw * 0.34);
            if (op > 0.025) {
              ctxSpecG.appendChild(svgEl('rect', {
                x: (X_MIN + c * cw).toFixed(1),
                y: (100 + r * 10.4).toFixed(1),
                width: Math.max(1, cw - 0.5).toFixed(1),
                height: '9.8',
                fill: '#141413',
                opacity: op.toFixed(2)
              }));
            }
          }
        }

        var ovPts = [];
        for (var oi = 0; oi <= 260; oi++) {
          var ot = T_START + (oi / 260) * T_SPAN;
          var ox = X_MIN + (oi / 260) * X_W;
          var oy = 126 - sampleWave(ot) * 20;
          ovPts.push((oi === 0 ? 'M' : 'L') + ox.toFixed(1) + ' ' + oy.toFixed(1));
        }
        ctxWave.setAttribute('d', ovPts.join(' '));

        for (var ri = 0; ri <= 6; ri++) {
          var rt = T_START + ri * 0.05;
          var rx = X_MIN + (ri / 6) * X_W;
          ctxRulerG.appendChild(svgEl('line', {
            x1: rx.toFixed(1), y1: '154', x2: rx.toFixed(1), y2: '159',
            stroke: '#8F8C83', 'stroke-width': '1'
          }));
          var rlbl = svgEl('text', {
            x: (ri === 0 ? rx + 1 : (ri === 6 ? rx - 1 : rx)).toFixed(1),
            y: '169',
            'text-anchor': ri === 0 ? 'start' : (ri === 6 ? 'end' : 'middle'),
            'font-family': 'JetBrains Mono, Consolas, monospace',
            'font-size': '8.5', fill: '#6A675F'
          });
          rlbl.textContent = rt.toFixed(2) + 's';
          ctxRulerG.appendChild(rlbl);
        }

        var rawSliderX = Number(range.value);
        var zKeyHeld = false;
        var displayT = T_START + ((rawSliderX - X_MIN) / X_W) * T_SPAN;
        var targetT = displayT;
        var isSnapped = false;
        var lastSnappedZero = -1;
        var loupeRaf = 0;
        var lastLoupeTs = 0;

        function triggerSnapPulse() {
          if (!snapPulse || prefersReduced) return;
          snapPulse.classList.remove('is-pulsing');
          void snapPulse.getBoundingClientRect();
          snapPulse.classList.add('is-pulsing');
        }

        function computeTargetFromRawX(rawX) {
          var snapOn = (snapToggle.getAttribute('aria-pressed') === 'true') || zKeyHeld;
          var freeT = T_START + ((rawX - X_MIN) / X_W) * T_SPAN;
          var locked = false;
          var lockedIdx = -1;
          var resolvedT = freeT;

          if (snapOn) {
            var nearestT = freeT;
            var bestDt = 999;
            var bestIdx = -1;
            for (var i = 0; i < zeroTimes.length; i++) {
              var d = Math.abs(zeroTimes[i] - freeT);
              if (d < bestDt) {
                bestDt = d;
                nearestT = zeroTimes[i];
                bestIdx = i;
              }
            }
            // Magnetic potential well: smooth attraction inside 6.5ms, firm lock inside 4.8ms
            if (bestDt <= 0.0048) {
              resolvedT = nearestT;
              locked = true;
              lockedIdx = bestIdx;
            } else if (bestDt <= 0.0072) {
              var pull = 1 - (bestDt - 0.0048) / 0.0024;
              resolvedT = freeT + (nearestT - freeT) * (pull * 0.72);
            }
          }

          if (locked && lockedIdx !== lastSnappedZero) {
            lastSnappedZero = lockedIdx;
            triggerSnapPulse();
          } else if (!locked) {
            lastSnappedZero = -1;
          }

          isSnapped = locked;
          targetT = resolvedT;
        }

        function renderLoupeAt(tCenter) {
          var snapOn = (snapToggle.getAttribute('aria-pressed') === 'true') || zKeyHeld;
          var t0 = tCenter - HALF_WIN;
          var t1 = tCenter + HALF_WIN;
          var zPts = [];
          for (var zi = 0; zi <= 220; zi++) {
            var zt = t0 + (zi / 220) * (t1 - t0);
            var zx = X_MIN + (zi / 220) * X_W;
            var zy = 51 - sampleWave(zt) * 24;
            zPts.push((zi === 0 ? 'M' : 'L') + zx.toFixed(1) + ' ' + zy.toFixed(1));
          }
          var waveD = zPts.join(' ');
          zoomWave.setAttribute('d', waveD);
          zoomFill.setAttribute('d', waveD + ' L 432 51 L 8 51 Z');

          while (zoomZerosG.firstChild) zoomZerosG.removeChild(zoomZerosG.firstChild);
          for (var j = 0; j < zeroTimes.length; j++) {
            var zct = zeroTimes[j];
            if (zct >= t0 && zct <= t1) {
              var zcx = X_MIN + ((zct - t0) / (t1 - t0)) * X_W;
              var isLockedDot = isSnapped && Math.abs(zct - targetT) < 0.00025;
              zoomZerosG.appendChild(svgEl('circle', {
                cx: zcx.toFixed(1), cy: '51',
                r: isLockedDot ? '3.4' : '2.3',
                fill: isLockedDot ? '#1D4ED8' : '#FFFFFF',
                stroke: isLockedDot ? '#1D4ED8' : '#B45309',
                'stroke-width': '1.25'
              }));
            }
          }

          var cx = X_MIN + ((tCenter - T_START) / T_SPAN) * X_W;
          var boxW = ((HALF_WIN * 2) / T_SPAN) * X_W;
          var boxL = Math.max(X_MIN, cx - boxW / 2);
          var boxR = Math.min(X_MAX, cx + boxW / 2);
          ctxBox.setAttribute('x', boxL.toFixed(1));
          ctxBox.setAttribute('width', (boxR - boxL).toFixed(1));
          ctxLine.setAttribute('x1', cx.toFixed(1));
          ctxLine.setAttribute('x2', cx.toFixed(1));

          bridgeFill.setAttribute('points',
            X_MIN + ',80 ' + X_MAX + ',80 ' + boxR.toFixed(1) + ',98 ' + boxL.toFixed(1) + ',98'
          );
          bridgeL.setAttribute('x2', boxL.toFixed(1));
          bridgeR.setAttribute('x2', boxR.toFixed(1));

          snapTarget.setAttribute('opacity', isSnapped ? '1' : '0');
          snapBadge.textContent = isSnapped
            ? (zKeyHeld ? 'Z 键磁吸锁定' : '已锁过零点')
            : (snapOn ? '搜寻过零点' : '自由微距定位');
          snapBadge.setAttribute('fill', isSnapped ? '#1D4ED8' : '#8F8C83');
          readout.textContent = tCenter.toFixed(3) + ' s';
        }

        function stepLoupe(now) {
          var dt = Math.min(0.04, (now - lastLoupeTs) / 1000);
          lastLoupeTs = now;
          var diff = targetT - displayT;
          if (Math.abs(diff) < 0.00004 || prefersReduced) {
            displayT = targetT;
            renderLoupeAt(displayT);
            loupeRaf = 0;
            return;
          }
          displayT += diff * Math.min(1, dt * 28);
          renderLoupeAt(displayT);
          loupeRaf = requestAnimationFrame(stepLoupe);
        }

        function setRawX(nextX, immediate) {
          rawSliderX = Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, nextX));
          range.value = String(Math.round(rawSliderX));
          computeTargetFromRawX(rawSliderX);
          if (immediate || prefersReduced) {
            if (loupeRaf) { cancelAnimationFrame(loupeRaf); loupeRaf = 0; }
            displayT = targetT;
            renderLoupeAt(displayT);
          } else {
            renderLoupeAt(displayT);
            if (!loupeRaf) {
              lastLoupeTs = performance.now();
              loupeRaf = requestAnimationFrame(stepLoupe);
            }
          }
        }

        range.addEventListener('input', function () {
          setRawX(Number(range.value), false);
        });

        snapToggle.addEventListener('click', function () {
          var next = snapToggle.getAttribute('aria-pressed') !== 'true';
          snapToggle.setAttribute('aria-pressed', next ? 'true' : 'false');
          setRawX(rawSliderX, false);
        });

        // Direct Pointer Dragging on SVG (Upper = fine vernier gear, Lower = 1:1 context window)
        var draggingSvg = false;
        var dragMode = 'context';
        var dragStartClientX = 0;
        var dragStartRawX = 0;

        loupeSvg.addEventListener('pointerdown', function (e) {
          if (e.button !== undefined && e.button !== 0) return;
          draggingSvg = true;
          loupeSvg.classList.add('is-dragging');
          if (loupeSvg.setPointerCapture) {
            try { loupeSvg.setPointerCapture(e.pointerId); } catch (err) {}
          }
          var rect = loupeSvg.getBoundingClientRect();
          var svgX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 440;
          var svgY = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 174;
          dragStartClientX = e.clientX;
          dragStartRawX = rawSliderX;

          if (svgY < 84) {
            dragMode = 'fine';
          } else {
            dragMode = 'context';
            setRawX(svgX, false);
            dragStartRawX = rawSliderX;
          }
        });

        loupeSvg.addEventListener('pointermove', function (e) {
          if (!draggingSvg) return;
          var rect = loupeSvg.getBoundingClientRect();
          var scale = 440 / Math.max(1, rect.width);
          if (dragMode === 'fine') {
            // Grabbing magnified waveform pulls waveform under reticle with 0.32x fine vernier precision
            var deltaSvgX = (e.clientX - dragStartClientX) * scale;
            setRawX(dragStartRawX - deltaSvgX * 0.32, false);
          } else {
            var svgX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 440;
            setRawX(svgX, false);
          }
        });

        function endLoupeDrag(e) {
          if (!draggingSvg) return;
          draggingSvg = false;
          loupeSvg.classList.remove('is-dragging');
          if (loupeSvg.releasePointerCapture && e && e.pointerId !== undefined) {
            try { loupeSvg.releasePointerCapture(e.pointerId); } catch (err) {}
          }
        }

        loupeSvg.addEventListener('pointerup', endLoupeDrag);
        loupeSvg.addEventListener('pointercancel', endLoupeDrag);

        // Real Z key hold linkage
        loupeHoldZHandler = function (held) {
          if (zKeyHeld === held) return;
          zKeyHeld = held;
          snapToggle.classList.toggle('is-hold-z', held);
          if (held) triggerSnapPulse();
          setRawX(rawSliderX, false);
        };

        setRawX(rawSliderX, true);
      })();

      /* ============================================================
         5. CARD 02: IPA KEYPAD & SCHEME SWITCHER DEMO
            - Click key: ASCII code pill collapses into Unicode IPA glyph
            - Switch scheme: staggered key-code flip without false glyph pop
      ============================================================ */
      (function initIpaDemo() {
        var scheme = 'praat';
        var bigChar = document.getElementById('ipaBigChar');
        var bigNote = document.getElementById('ipaBigNote');
        var bufferPill = document.getElementById('ipaBufferPill');
        var keys = Array.prototype.slice.call(document.querySelectorAll('#ipaKeyGrid .ipa-key'));
        if (!bigChar || !keys.length) return;

        var popTimer = 0;

        function selectGlyph(btn, animateGlyph) {
          keys.forEach(function (k) { k.classList.toggle('is-selected', k === btn); });
          var sym = btn.getAttribute('data-sym');
          var code = btn.getAttribute('data-' + scheme);
          var note = btn.getAttribute('data-note');

          bigNote.textContent = note + ' · ' + code;

          if (!animateGlyph || prefersReduced) {
            bigChar.textContent = sym;
            return;
          }

          if (bufferPill) {
            bufferPill.textContent = code;
            bufferPill.classList.remove('is-collapsing');
            void bufferPill.offsetWidth;
            bufferPill.classList.add('is-collapsing');
          }

          clearTimeout(popTimer);
          bigChar.textContent = sym;
          bigChar.classList.remove('is-pop');
          void bigChar.offsetWidth;
          bigChar.classList.add('is-pop');
          popTimer = setTimeout(function () {
            bigChar.classList.remove('is-pop');
          }, 240);
        }

        function flipSchemeCodes() {
          keys.forEach(function (k, idx) {
            var codeEl = k.querySelector('.ipa-key-code');
            if (!codeEl) return;
            var nextCode = k.getAttribute('data-' + scheme);
            if (prefersReduced) {
              codeEl.textContent = nextCode;
              return;
            }
            codeEl.classList.remove('is-flip');
            codeEl.style.animationDelay = (idx * 28) + 'ms';
            codeEl.textContent = nextCode;
            void codeEl.offsetWidth;
            codeEl.classList.add('is-flip');
          });
          var cur = document.querySelector('#ipaKeyGrid .ipa-key.is-selected') || keys[0];
          selectGlyph(cur, false);
        }

        keys.forEach(function (k) {
          k.addEventListener('click', function () { selectGlyph(k, true); });
        });

        initSegmented('ipaModeSeg', function (btn) {
          scheme = btn.getAttribute('data-scheme') || 'praat';
          flipSchemeCodes();
        });
      })();

      /* ============================================================
         6. CARD 03: EXPORT & VOICEPRINT POSTER PRESET DEMO
            - 5 bespoke preset animations: F0 trace, laser print wipe,
              isometric layer split, spinning vinyl + tonearm drop, fan unfurl
            - Synchronized staggered metadata transition
      ============================================================ */
      (function initExportDemo() {
        var artBox = document.getElementById('exportArtBox');
        var titleEl = document.getElementById('exportMetaTitle');
        var textEl = document.getElementById('exportMetaText');
        var tagsEl = document.getElementById('exportMetaTags');
        if (!artBox) return;

        var presets = {
          journal: {
            bg: '#FAF9F6',
            title: '学术论文单栏排版（85 mm）',
            text: '自动匹配期刊单栏宽度，保留纯矢量等值轮廓语谱、基频共振峰线条与中英双语图例。',
            tags: ['纯矢量 SVG', '图文分离 ZIP', '高清 PNG'],
            svg: '<svg viewBox="0 0 180 132" xmlns="http://www.w3.org/2000/svg">' +
              '<rect x="0" y="0" width="180" height="132" fill="#FAF9F6"/>' +
              '<rect x="10" y="8" width="160" height="116" fill="#FFFFFF" stroke="#141413" stroke-width="0.9"/>' +
              '<line x1="26" y1="19" x2="164" y2="19" stroke="#C5C0B5" stroke-width="0.7"/>' +
              '<path d="M26 15V19 M60 16V19 M95 15V19 M130 16V19 M164 15V19" stroke="#6A675F" stroke-width="0.7"/>' +
              '<text x="27" y="14" font-family="JetBrains Mono, monospace" font-size="5.5" fill="#6A675F">0.0s</text>' +
              '<text x="95" y="14" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="5.5" fill="#6A675F">0.9s</text>' +
              '<text x="163" y="14" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="5.5" fill="#6A675F">1.8s</text>' +
              '<line x1="26" y1="19" x2="26" y2="108" stroke="#D3CFC5" stroke-width="0.7"/>' +
              '<text x="23" y="29" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="5" fill="#8F8C83">5k</text>' +
              '<text x="23" y="61" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="5" fill="#8F8C83">0</text>' +
              '<rect x="26" y="20" width="138" height="44" fill="#FCFBF8"/>' +
              '<path d="M34 56 C44 40,58 38,66 56 Z M76 58 C84 32,102 28,116 44 C122 50,124 58,116 60 Z M130 56 C138 38,150 40,158 56 Z" fill="#E6E3DB"/>' +
              '<path d="M40 54 C46 44,56 44,62 54 Z M82 54 C90 38,104 36,112 49 Z M135 53 C140 43,148 44,153 53 Z" fill="#C4BFB3"/>' +
              '<path d="M45 52 C49 47,54 47,57 52 Z M89 50 C94 42,102 42,106 49 Z" fill="#8C877C"/>' +
              '<path class="exp-journal-f0" d="M36 45 C46 42,56 40,64 44 M80 41 C92 34,104 36,116 43 M132 48 C142 42,150 37,158 35" fill="none" stroke="#1D4ED8" stroke-width="1.35"/>' +
              '<path d="M36 53 C48 51,58 52,64 54 M80 51 C94 48,106 50,116 53 M132 54 C144 52,152 51,158 52" fill="none" stroke="#B91C1C" stroke-width="0.9" stroke-dasharray="2 1.8"/>' +
              '<path d="M36 33 C48 30,58 32,64 35 M80 28 C94 25,106 27,116 32 M132 34 C144 30,152 29,158 30" fill="none" stroke="#B45309" stroke-width="0.85" stroke-dasharray="2 1.8"/>' +
              '<line x1="26" y1="64" x2="164" y2="64" stroke="#D3CFC5" stroke-width="0.7"/>' +
              '<path d="M64 64 C64 70,58 70,58 76 M78 64 C78 70,84 70,84 76 M118 64 C118 70,126 70,126 76" fill="none" stroke="#B6B1A4" stroke-width="0.7"/>' +
              '<rect x="26" y="76" width="32" height="15" fill="#FFFFFF" stroke="#141413" stroke-width="0.7"/>' +
              '<rect x="58" y="76" width="68" height="15" fill="#EEF3FF" stroke="#1D4ED8" stroke-width="0.8"/>' +
              '<rect x="126" y="76" width="38" height="15" fill="#FFFFFF" stroke="#141413" stroke-width="0.7"/>' +
              '<text x="42" y="86" text-anchor="middle" font-family="Inter, sans-serif" font-size="6.5" fill="#141413">我说</text>' +
              '<text x="92" y="86" text-anchor="middle" font-family="Inter, sans-serif" font-size="6.5" font-weight="700" fill="#1D4ED8">TextGrid</text>' +
              '<text x="145" y="86" text-anchor="middle" font-family="Inter, sans-serif" font-size="6.5" fill="#141413">这个词</text>' +
              '<rect x="26" y="91" width="32" height="14" fill="#FAF9F6" stroke="#D3CFC5" stroke-width="0.7"/>' +
              '<rect x="58" y="91" width="22" height="14" fill="#FFFFFF" stroke="#D3CFC5" stroke-width="0.7"/>' +
              '<rect x="80" y="91" width="20" height="14" fill="#FFFFFF" stroke="#D3CFC5" stroke-width="0.7"/>' +
              '<rect x="100" y="91" width="26" height="14" fill="#FFFFFF" stroke="#D3CFC5" stroke-width="0.7"/>' +
              '<rect x="126" y="91" width="38" height="14" fill="#FAF9F6" stroke="#D3CFC5" stroke-width="0.7"/>' +
              '<text x="69" y="100.5" text-anchor="middle" font-family="var(--font-ipa)" font-size="6" fill="#5C5951">tʰɛks</text>' +
              '<text x="90" y="100.5" text-anchor="middle" font-family="var(--font-ipa)" font-size="6" fill="#1D4ED8">t</text>' +
              '<text x="113" y="100.5" text-anchor="middle" font-family="var(--font-ipa)" font-size="6" fill="#5C5951">ɡɹɪd</text>' +
              '<line x1="26" y1="115" x2="35" y2="115" stroke="#1D4ED8" stroke-width="1.3"/>' +
              '<text x="38" y="117" font-family="Inter, sans-serif" font-size="5.2" fill="#5C5951">F0 基频</text>' +
              '<line x1="68" y1="115" x2="77" y2="115" stroke="#B91C1C" stroke-width="1" stroke-dasharray="2 1.5"/>' +
              '<text x="80" y="117" font-family="Inter, sans-serif" font-size="5.2" fill="#5C5951">F1–F2 共振峰</text>' +
              '<text x="164" y="117" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="5" fill="#8F8C83">85 mm · SVG</text></svg>'
          },
          mono: {
            bg: '#FFFFFF',
            title: '纯黑白印刷出版配色',
            text: '灰度等值轮廓语谱配实线与点划线区分基频与共振峰，黑白影印与学位论文装订同样层次分明。',
            tags: ['黑白期刊', '高对比刻度', '零彩印衰减'],
            svg: '<svg viewBox="0 0 180 132" xmlns="http://www.w3.org/2000/svg">' +
              '<rect x="0" y="0" width="180" height="132" fill="#F2F2F2"/>' +
              '<g class="exp-mono-sheet">' +
              '<rect x="10" y="8" width="160" height="116" fill="#FFFFFF" stroke="#111111" stroke-width="1"/>' +
              '<line x1="24" y1="19" x2="164" y2="19" stroke="#111111" stroke-width="0.7"/>' +
              '<path d="M24 15V19 M59 16.5V19 M94 15V19 M129 16.5V19 M164 15V19" stroke="#111111" stroke-width="0.7"/>' +
              '<text x="25" y="14" font-family="JetBrains Mono, monospace" font-size="5.5" fill="#111111">0.00</text>' +
              '<text x="94" y="14" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="5.5" fill="#111111">0.90</text>' +
              '<text x="163" y="14" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="5.5" fill="#111111">1.80 s</text>' +
              '<rect x="24" y="20" width="140" height="44" fill="#FAFAFA" stroke="#D4D4D4" stroke-width="0.5"/>' +
              '<path d="M32 57 C42 36,60 36,68 57 Z M78 58 C88 28,108 26,120 48 C124 55,122 59,114 59 Z M132 57 C140 36,154 38,160 57 Z" fill="#D9D9D9"/>' +
              '<path d="M40 54 C46 42,56 42,62 54 Z M86 54 C94 36,108 35,114 50 Z M138 54 C144 42,150 43,155 54 Z" fill="#9A9A9A"/>' +
              '<path d="M46 51 C49 46,54 46,56 51 Z M92 50 C96 42,104 42,108 49 Z" fill="#4A4A4A"/>' +
              '<path d="M34 45 C46 41,56 40,66 44 M80 40 C94 33,106 35,118 42 M134 48 C144 41,152 36,160 34" fill="none" stroke="#000000" stroke-width="1.5"/>' +
              '<path d="M34 54 C46 52,58 53,66 55 M80 52 C94 49,106 51,118 54 M134 55 C144 53,152 52,160 53" fill="none" stroke="#111111" stroke-width="0.9" stroke-dasharray="3 2"/>' +
              '<path d="M34 32 C46 29,58 31,66 34 M80 27 C94 24,106 26,118 31 M134 33 C144 29,152 28,160 29" fill="none" stroke="#111111" stroke-width="0.8" stroke-dasharray="1.2 1.8"/>' +
              '<path d="M68 64 L58 75 M82 64 L88 75 M120 64 L128 75" stroke="#555555" stroke-width="0.65"/>' +
              '<rect x="24" y="75" width="34" height="15" fill="#FFFFFF" stroke="#111111" stroke-width="0.8"/>' +
              '<rect x="58" y="75" width="70" height="15" fill="#EBEBEB" stroke="#111111" stroke-width="0.8"/>' +
              '<rect x="128" y="75" width="36" height="15" fill="#FFFFFF" stroke="#111111" stroke-width="0.8"/>' +
              '<text x="41" y="85" text-anchor="middle" font-family="Inter, sans-serif" font-size="6.5" fill="#111111">我说</text>' +
              '<text x="93" y="85" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="6.5" font-weight="700" fill="#000000">TextGrid</text>' +
              '<text x="146" y="85" text-anchor="middle" font-family="Inter, sans-serif" font-size="6.5" fill="#111111">这个词</text>' +
              '<rect x="24" y="90" width="140" height="13" fill="#FFFFFF" stroke="#111111" stroke-width="0.7"/>' +
              '<line x1="58" y1="90" x2="58" y2="103" stroke="#111111" stroke-width="0.7"/>' +
              '<line x1="88" y1="90" x2="88" y2="103" stroke="#111111" stroke-width="0.7"/>' +
              '<line x1="128" y1="90" x2="128" y2="103" stroke="#111111" stroke-width="0.7"/>' +
              '<text x="94" y="116.5" text-anchor="middle" font-family="Source Han Serif SC, Noto Serif SC, Times New Roman, serif" font-style="italic" font-size="5.6" fill="#222222">Fig. 1. Dual-scale acoustic profile (grayscale print)</text>' +
              '</g></svg>'
          },
          vinyl: {
            bg: '#161618',
            title: '声纹海报 · 黑胶唱片模板',
            text: '将真实极坐标语谱刻入黑胶纹路，叠加选定句段文字与音标，支持直接导出高分辨矢量海报与 PDF。',
            tags: ['极坐标声纹', '黑胶纹路', 'SVG / PNG / PDF'],
            svg: '<svg viewBox="0 0 180 132" xmlns="http://www.w3.org/2000/svg">' +
              '<rect x="0" y="0" width="180" height="132" fill="#18181B"/>' +
              '<rect x="8" y="7" width="164" height="118" fill="#1F1F23" stroke="#3F3F46" stroke-width="0.8"/>' +
              '<text x="16" y="19" font-family="JetBrains Mono, monospace" font-size="6" font-weight="700" letter-spacing="1" fill="#FAF9F6">T·GRID PRESSING</text>' +
              '<text x="16" y="26" font-family="JetBrains Mono, monospace" font-size="4.8" fill="#A1A1AA">SIDE A · 00:01.80 · 44.1 kHz</text>' +
              '<g class="exp-vinyl-disc">' +
              '<circle cx="86" cy="70" r="44" fill="#111113" stroke="#52525B" stroke-width="0.9"/>' +
              '<circle cx="86" cy="70" r="39" fill="none" stroke="#3F3F46" stroke-width="0.8"/>' +
              '<circle cx="86" cy="70" r="34" fill="none" stroke="#A1A1AA" stroke-width="2.1" stroke-dasharray="22 4 12 3 34 6" opacity="0.78"/>' +
              '<circle cx="86" cy="70" r="28" fill="none" stroke="#E4E4E7" stroke-width="1.6" stroke-dasharray="14 3 8 4 20 5" opacity="0.88"/>' +
              '<circle cx="86" cy="70" r="22" fill="none" stroke="#71717A" stroke-width="2.4" stroke-dasharray="10 3 18 4"/>' +
              '<circle cx="86" cy="70" r="17" fill="none" stroke="#FAF9F6" stroke-width="1" opacity="0.45"/>' +
              '<circle cx="86" cy="70" r="13" fill="#D64028"/>' +
              '<circle cx="86" cy="70" r="9.5" fill="none" stroke="#FAF9F6" stroke-width="0.5" stroke-dasharray="8 4" opacity="0.65"/>' +
              '<circle cx="86" cy="70" r="2.6" fill="#FAF9F6"/>' +
              '</g>' +
              '<path d="M52 46 A42 42 0 0 1 78 29" fill="none" stroke="#FFFFFF" stroke-width="1.2" opacity="0.2" pointer-events="none"/>' +
              '<g class="exp-vinyl-arm">' +
              '<circle cx="144" cy="24" r="6" fill="#27272A" stroke="#71717A" stroke-width="1"/>' +
              '<circle cx="144" cy="24" r="2.2" fill="#E4E4E7"/>' +
              '<path d="M144 24 L132 62 L117 77" fill="none" stroke="#E4E4E7" stroke-width="1.7"/>' +
              '<rect x="112" y="75" width="7" height="4" transform="rotate(-42 115 77)" fill="#FAF9F6"/>' +
              '</g>' +
              '<text x="16" y="118" font-family="var(--font-ipa)" font-size="6" fill="#D4D4D8">[wɔ²¹ ʂwɔ⁵⁵ tʰɛkst̚ ɡɹɪd]</text></svg>'
          },
          bundle: {
            bg: '#F4F1EA',
            title: '图文分离 ZIP 分层包（AI / Inkscape）',
            text: '将高分辨率语谱底图与纯矢量标注文字/刻度分层打包，导入 Illustrator 后可自由调字号、加箭头且不损底图。',
            tags: ['SVG 文字与刻度层', '高分 PNG 语谱底图', '分层精修'],
            svg: '<svg viewBox="0 0 180 132" xmlns="http://www.w3.org/2000/svg">' +
              '<rect x="0" y="0" width="180" height="132" fill="#F4F1EA"/>' +
              '<g class="exp-bundle-lower" transform="translate(26, 46)">' +
                '<rect x="0" y="0" width="136" height="72" fill="#FFFFFF" stroke="#8F8C83" stroke-width="0.9"/>' +
                '<rect x="10" y="10" width="116" height="44" fill="#ECE9E1"/>' +
                '<path d="M16 48 C28 28,44 26,54 48 Z M64 50 C74 22,94 20,108 42 L104 50 Z" fill="#B6B1A4"/>' +
                '<path d="M24 46 C32 34,42 34,48 46 Z M72 46 C80 30,94 30,100 44 Z" fill="#6A675F"/>' +
                '<text x="10" y="65" font-family="JetBrains Mono, monospace" font-size="5.5" fill="#6A675F">LAYER 01 · spectrogram.png (600 DPI)</text>' +
              '</g>' +
              '<path class="exp-bundle-guides" d="M26 46 L16 14 M162 46 L152 14 M26 118 L16 86" stroke="#1D4ED8" stroke-width="0.7" stroke-dasharray="2.5 2" opacity="0.55"/>' +
              '<g class="exp-bundle-upper" transform="translate(16, 14)">' +
                '<rect x="0" y="0" width="136" height="72" fill="rgba(255,255,255,0.9)" stroke="#1D4ED8" stroke-width="1.1"/>' +
                '<line x1="10" y1="12" x2="126" y2="12" stroke="#141413" stroke-width="0.7"/>' +
                '<path d="M10 9V12 M48 10V12 M88 9V12 M126 10V12" stroke="#141413" stroke-width="0.7"/>' +
                '<path d="M16 32 C34 24,50 26,64 31 M74 26 C92 19,108 24,120 30" fill="none" stroke="#1D4ED8" stroke-width="1.3"/>' +
                '<rect x="10" y="42" width="38" height="14" fill="#FFFFFF" stroke="#141413" stroke-width="0.75"/>' +
                '<rect x="48" y="42" width="52" height="14" fill="#EEF3FF" stroke="#1D4ED8" stroke-width="0.85"/>' +
                '<rect x="100" y="42" width="26" height="14" fill="#FFFFFF" stroke="#141413" stroke-width="0.75"/>' +
                '<text x="29" y="51.5" text-anchor="middle" font-family="Inter, sans-serif" font-size="6" fill="#141413">我说</text>' +
                '<text x="74" y="51.5" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="6" font-weight="700" fill="#1D4ED8">TextGrid</text>' +
                '<text x="113" y="51.5" text-anchor="middle" font-family="Inter, sans-serif" font-size="6" fill="#141413">词</text>' +
                '<rect x="10" y="60" width="96" height="8" fill="#1D4ED8"/>' +
                '<text x="14" y="66" font-family="JetBrains Mono, monospace" font-size="5" fill="#FFFFFF">LAYER 02 · annotations.svg (纯矢量可编辑)</text>' +
              '</g></svg>'
          },
          fan: {
            bg: '#F3EDE0',
            title: '声纹海报 · 青绿折扇与孔版套印',
            text: '内置宣纸青绿折扇、博朗条带与三色孔版套印，共 5 套主题，可自由修改文案、配色与印章。',
            tags: ['青绿折扇', '博朗 / 孔版', '五套模板'],
            svg: '<svg viewBox="0 0 180 132" xmlns="http://www.w3.org/2000/svg">' +
              '<rect x="0" y="0" width="180" height="132" fill="#F3EDE0"/>' +
              '<rect x="10" y="7" width="160" height="118" fill="#F9F5EB" stroke="#B6A88F" stroke-width="0.9"/>' +
              '<text x="20" y="24" font-family="Source Han Serif SC, Noto Serif SC, Songti SC, STZhongsong, STSong, SimSun, serif" font-size="8" font-weight="700" fill="#1F2421">声 纹 折 扇</text>' +
              '<g class="exp-fan-seal">' +
              '<rect x="20" y="30" width="9" height="13" fill="#B63B2A"/>' +
              '<text x="24.5" y="39" text-anchor="middle" font-family="serif" font-size="6" fill="#F9F5EB">音</text>' +
              '</g>' +
              '<g class="exp-fan-leaf">' +
              '<path d="M36 68 A68 68 0 0 1 154 88 L128 96 A40 40 0 0 0 60 85 Z" fill="#2D666B" opacity="0.14"/>' +
              '<path d="M38 70 A66 66 0 0 1 152 88" fill="none" stroke="#2D666B" stroke-width="4.5" stroke-dasharray="14 2 8 2 18 3" opacity="0.88"/>' +
              '<path d="M47 76 A54 54 0 0 1 142 91" fill="none" stroke="#1F4E52" stroke-width="2.6" stroke-dasharray="9 3 16 2" opacity="0.72"/>' +
              '<path d="M56 82 A42 42 0 0 1 132 94" fill="none" stroke="#2D666B" stroke-width="2" opacity="0.5"/>' +
              '<g stroke="#8C7353" stroke-width="0.9" opacity="0.82">' +
                '<line x1="88" y1="114" x2="36" y2="68"/>' +
                '<line x1="88" y1="114" x2="58" y2="51"/>' +
                '<line x1="88" y1="114" x2="84" y2="43"/>' +
                '<line x1="88" y1="114" x2="112" y2="46"/>' +
                '<line x1="88" y1="114" x2="136" y2="62"/>' +
                '<line x1="88" y1="114" x2="154" y2="88"/>' +
              '</g>' +
              '</g>' +
              '<circle cx="88" cy="114" r="3.2" fill="#7B6242"/>' +
              '<circle cx="88" cy="114" r="1.1" fill="#F9F5EB"/>' +
              '<circle cx="114" cy="36" r="2.2" fill="#B63B2A"/>' +
              '<text x="160" y="117" text-anchor="end" font-family="var(--font-ipa)" font-size="5.5" fill="#6A675F">tʰɛkst ɡɹɪd</text></svg>'
          }
        };

        function replayMetaStagger() {
          if (prefersReduced) return;
          [titleEl, textEl, tagsEl].forEach(function (el, idx) {
            if (!el) return;
            el.classList.remove('export-meta-anim');
            el.style.animationDelay = (idx * 38) + 'ms';
            void el.offsetWidth;
            el.classList.add('export-meta-anim');
          });
        }

        initSegmented('exportModeSeg', function (btn) {
          var key = btn.getAttribute('data-preset');
          var p = presets[key];
          if (!p) return;
          artBox.style.background = p.bg;
          artBox.innerHTML = p.svg;
          titleEl.textContent = p.title;
          textEl.textContent = p.text;
          tagsEl.innerHTML = p.tags.map(function (t) { return '<span class="mono-tag">' + t + '</span>'; }).join('');
          replayMetaStagger();
        });
      })();

      /* ============================================================
         7. CARD 04: QA DIAGNOSTICS (LINTER SCAN + SINGLE-ROW CLICK + DEBOUNCE)
      ============================================================ */
      (function initQaDemo() {
        var btn = document.getElementById('qaFixBtn');
        var statusEl = document.getElementById('qaStatusText');
        var qaList = document.getElementById('qaList');
        var rows = Array.prototype.slice.call(document.querySelectorAll('#qaList .qa-row'));
        if (!btn || !rows.length || !qaList) return;

        var rowStates = rows.map(function () { return false; });
        var batchBusy = false;

        function applyRowState(idx, isFixed, withSnap) {
          rowStates[idx] = isFixed;
          var row = rows[idx];
          var badge = row.querySelector('.qa-badge');
          var timeEl = row.querySelector('.qa-time');
          row.classList.toggle('is-fixed', isFixed);
          if (badge) {
            badge.textContent = isFixed ? badge.getAttribute('data-fixed') : badge.getAttribute('data-orig');
          }
          if (timeEl) {
            var nextTime = isFixed ? timeEl.getAttribute('data-fixed-time') : timeEl.getAttribute('data-orig-time');
            if (nextTime) timeEl.textContent = nextTime;
          }
          if (withSnap && !prefersReduced) {
            row.classList.add('is-snapping');
            setTimeout(function () { row.classList.remove('is-snapping'); }, 180);
          }
          syncQaSummary();
        }

        function syncQaSummary() {
          var remaining = 0;
          for (var i = 0; i < rowStates.length; i++) {
            if (!rowStates[i]) remaining++;
          }
          if (remaining === 0) {
            statusEl.textContent = '全部 3 处隐患已整理完成';
            btn.textContent = '重置演示';
          } else if (remaining === rows.length) {
            statusEl.textContent = '检测到 3 处常见边界隐患';
            btn.textContent = '一键整理演示';
          } else {
            statusEl.textContent = '剩余 ' + remaining + ' 处边界隐患待整理（可单条点选）';
            btn.textContent = '一键整理剩余项';
          }
        }

        rows.forEach(function (row, idx) {
          row.addEventListener('click', function () {
            if (batchBusy) return;
            applyRowState(idx, !rowStates[idx], true);
          });
          row.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (!batchBusy) applyRowState(idx, !rowStates[idx], true);
            }
          });
        });

        btn.addEventListener('click', function () {
          if (batchBusy) return;
          var anyUnfixed = rowStates.some(function (s) { return !s; });
          var targetFixed = anyUnfixed;

          if (!targetFixed) {
            // Instant crisp reset
            rows.forEach(function (_, idx) { applyRowState(idx, false, false); });
            return;
          }

          batchBusy = true;
          qaList.classList.remove('is-scanning');
          void qaList.offsetWidth;
          if (!prefersReduced) qaList.classList.add('is-scanning');

          rows.forEach(function (_, idx) {
            setTimeout(function () {
              applyRowState(idx, true, true);
              if (idx === rows.length - 1) {
                batchBusy = false;
              }
            }, prefersReduced ? 0 : idx * 95);
          });
        });
      })();

      /* ============================================================
         8. SHORTCUTS TABS (HEIGHT LOCK + DIRECTIONAL SLIDE) & OS KEYCAPS
      ============================================================ */
      (function initShortcuts() {
        var stage = document.getElementById('shortcutStage');
        var panels = Array.prototype.slice.call(document.querySelectorAll('.shortcut-panel'));

        function syncStageMinHeight() {
          if (!stage || !panels.length) return;
          if (window.innerWidth <= 720) {
            stage.style.minHeight = '';
            return;
          }
          var maxH = 0;
          panels.forEach(function (p) {
            var wasActive = p.classList.contains('is-active');
            if (!wasActive) {
              p.style.display = 'grid';
              p.style.gridTemplateColumns = 'repeat(2, minmax(0, 1fr))';
              p.style.visibility = 'hidden';
              p.style.position = 'absolute';
              p.style.width = '100%';
            }
            maxH = Math.max(maxH, p.offsetHeight);
            if (!wasActive) {
              p.style.display = '';
              p.style.gridTemplateColumns = '';
              p.style.visibility = '';
              p.style.position = '';
              p.style.width = '';
            }
          });
          if (maxH > 0) {
            stage.style.minHeight = maxH + 'px';
          }
        }

        initSegmented('scTabs', function (btn, nextIdx, prevIdx) {
          var target = btn.getAttribute('data-tab');
          var fromLeft = nextIdx < prevIdx;
          panels.forEach(function (p) {
            var match = p.getAttribute('data-panel') === target;
            p.classList.toggle('slide-from-left', match && fromLeft);
            p.classList.toggle('is-active', match);
          });
        });

        var modKeys = Array.prototype.slice.call(document.querySelectorAll('.mod-key'));
        function setOsLabels(os, withFlash) {
          modKeys.forEach(function (k, idx) {
            if (!k.dataset.win) k.dataset.win = k.textContent;
            k.textContent = os === 'mac' ? k.dataset.win.replace(/^Ctrl/, '⌘') : k.dataset.win;
            if (withFlash && !prefersReduced) {
              k.classList.remove('is-os-flash');
              k.style.animationDelay = ((idx % 6) * 22) + 'ms';
              void k.offsetWidth;
              k.classList.add('is-os-flash');
            }
          });
        }

        var osBooted = false;
        var osSeg = initSegmented('osKeySeg', function (btn) {
          setOsLabels(btn.getAttribute('data-os'), osBooted);
        });
        if (/Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '')) {
          var macBtn = document.querySelector('#osKeySeg [data-os="mac"]');
          if (osSeg && macBtn) osSeg.activate(macBtn, true, true);
        }
        osBooted = true;

        syncStageMinHeight();
        window.addEventListener('resize', syncStageMinHeight, { passive: true });
        if (document.fonts && document.fonts.ready) {
          document.fonts.ready.then(syncStageMinHeight);
        }
      })();

      /* ============================================================
         9. FAQ ACCORDION
      ============================================================ */
      document.querySelectorAll('.faq-trigger').forEach(function (trigger) {
        trigger.addEventListener('click', function () {
          var item = trigger.closest('.faq-item');
          var willOpen = !item.classList.contains('is-open');
          item.classList.toggle('is-open', willOpen);
          trigger.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        });
      });

      /* ============================================================
         10. GLOBAL KEYBOARD LINKAGE (Z MAGNETIC HOLD / SPACE PLAY / KEYCAPS)
      ============================================================ */
      window.addEventListener('keydown', function (e) {
        if (isTypingContext(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.code === 'KeyZ') {
          setKeycapPressed('z', true);
          if (loupeHoldZHandler) loupeHoldZHandler(true);
        } else if (e.code === 'Space') {
          var activeTag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
          if (activeTag !== 'button' && activeTag !== 'a') {
            if (heroTogglePlayFromKey && heroTogglePlayFromKey()) {
              e.preventDefault();
              setKeycapPressed('space', true);
            }
          }
        } else if (e.key === '?' || e.code === 'F1') {
          setKeycapPressed(e.code === 'F1' ? 'f1' : '?', true);
        }
      });

      window.addEventListener('keyup', function (e) {
        if (e.code === 'KeyZ') {
          setKeycapPressed('z', false);
          if (loupeHoldZHandler) loupeHoldZHandler(false);
        } else if (e.code === 'Space') {
          setKeycapPressed('space', false);
        } else if (e.key === '?' || e.code === 'F1') {
          setKeycapPressed(e.code === 'F1' ? 'f1' : '?', false);
        }
      });

      window.addEventListener('blur', function () {
        setKeycapPressed('z', false);
        setKeycapPressed('space', false);
        if (loupeHoldZHandler) loupeHoldZHandler(false);
      });
    })();
